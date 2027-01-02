import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { BaseResponse } from 'src/interfaces/api-response.dto';
import { AuditService } from 'src/audit/audit.service';
import { AuditAction } from 'src/audit/schema/audit-document';
import { DocumentEventsProducer } from 'src/kafka/document-events.producer';
import { EmailService } from 'src/common/email/email.service';
import { MinioService } from 'src/common/minio/minio.service';
import { BUCKET_TYPES_ENUM } from 'src/common/minio/enums/bucket-types.enum';
import { PdfSignatureService } from 'src/common/document-signing/document-signing.service';
import { UserService } from 'src/user/user.service';

import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DocumentEntity } from '../entities/document.entity';
import { DOCUMENT_STATUS_ENUM } from '../enum/document-status.enum';
import { COLLABORATOR_STATUS_ENUM } from '../enum/collaborator-status.enum';
import { collaboratorDisplayName } from '../utils/collaborator-display.util';
import { isSignerTurn } from '../utils/next-signer.util';
import { DocumentService } from '../document.service';
import { WitnessNotificationService } from '../services/witness-notification.service';
import { GuestSigningAccessService } from '../services/guest-signing-access.service';
import { FinalizeBiometricSignatureCreditsUseCase } from 'src/billing/credits/finalize-biometric-signature-credits.use-case';
import { DOCUMENT_CLOSURE_REASON_ENUM } from 'src/billing/enums/document-closure-reason.enum';

/**
 * `POST /signing-workflows/:workflowId/decline`: el firmante autenticado se niega a firmar, si es su turno.
 *
 * Rechazar cierra el documento para todos y no sólo para quien rechazó: un documento que
 * necesita todas las firmas ya no puede completarse, y dejarlo abierto haría que los demás
 * siguieran recibiendo recordatorios de algo que nunca va a cerrarse.
 *
 * Al creador se le avisa con el motivo, que es lo único que le permite decidir qué hacer
 * después: rehacer el documento, hablar con quien rechazó, o dejarlo así.
 */
@Injectable()
export class RejectDocumentUseCase {
  private readonly logger = new Logger(RejectDocumentUseCase.name);

  constructor(
    @InjectRepository(DocumentEntity)
    private readonly documentRepository: Repository<DocumentEntity>,
    @InjectRepository(CollaboratorEntity)
    private readonly collaboratorRepository: Repository<CollaboratorEntity>,
    private readonly minioService: MinioService,
    private readonly userService: UserService,
    private readonly documentSigningSerivice: PdfSignatureService,
    private readonly emailService: EmailService,
    private readonly auditService: AuditService,
    private readonly documentEventsProducer: DocumentEventsProducer,
    private readonly documentService: DocumentService,
    private readonly witnessNotificationService: WitnessNotificationService,
    private readonly guestSigningAccessService: GuestSigningAccessService,
    private readonly finalizeBiometricCredits: FinalizeBiometricSignatureCreditsUseCase,
  ) {}

  async execute(
    documentId: string,
    currentUserId: string,
    reason: string,
  ): Promise<BaseResponse<{ id: string }>> {
    const document = await this.documentService.findOne(documentId);

    if (document.status !== DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE) {
      throw new BadRequestException(
        `El documento no puede rechazarse. Solo se permiten documentos con estatus '${DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE}', el estatus actual es '${document.status}'`,
      );
    }

    const { signerCollaborators, myParticipant } =
      await this.documentService.findOrLinkMySignerCollaborator(
        documentId,
        currentUserId,
        {
          account: { user: true },
        },
      );

    if (!myParticipant) {
      throw new ForbiddenException('No eres firmante de este documento');
    }

    if (myParticipant.status !== COLLABORATOR_STATUS_ENUM.PENDING) {
      throw new BadRequestException('Ya respondiste a esta solicitud de firma');
    }

    if (
      !isSignerTurn(myParticipant, signerCollaborators, document.isSequential)
    ) {
      throw new ForbiddenException(
        'Aún no es tu turno para revisar este documento',
      );
    }

    /**
     * Rechazar no exige tener la credencial de firma configurada, a diferencia de firmar.
     *
     * Antes sí la exigía, y era una trampa: un firmante sin identidad validada no podía firmar
     * —correcto— pero tampoco declinar, así que el documento se quedaba esperando para siempre
     * una respuesta que esa persona no tenía forma de dar. Rechazar no produce ninguna firma;
     * lo único que hace falta es ser el firmante en turno, que ya se comprobó arriba.
     */

    // Claim atómico (mismo criterio que sign(), ver su comentario): cierra la ventana de
    // carrera de un doble clic/doble pestaña rechazando antes de tocar MinIO/estampado.
    const claim = await this.collaboratorRepository.update(
      { id: myParticipant.id, status: COLLABORATOR_STATUS_ENUM.PENDING },
      { status: COLLABORATOR_STATUS_ENUM.REJECTED, cancellationReason: reason },
    );
    if (claim.affected !== 1) {
      throw new BadRequestException('Ya respondiste a esta solicitud de firma');
    }
    myParticipant.status = COLLABORATOR_STATUS_ENUM.REJECTED;
    myParticipant.cancellationReason = reason;

    // Estampo y muevo el documento a rechazados ANTES de marcar al colaborador como
    // rechazado: si el estampado o la subida a MinIO fallan, ni el colaborador ni el
    // documento quedan marcados, y el rechazo puede reintentarse sin quedar atascado.
    const documentBuffer = await this.minioService.getFileInBytesFormat(
      document.objectKey,
      BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
    );
    const rejectedDocument =
      await this.documentSigningSerivice.stampRejectedWatermark(documentBuffer);

    if (!rejectedDocument) {
      throw new Error('El servicio de rechazo no retornó un documento válido');
    }

    await this.minioService.uploadObject(
      {
        file: rejectedDocument,
        name: document.fileName,
        mimetype: 'application/pdf',
      },
      BUCKET_TYPES_ENUM.REJECTED_DOCUMENTS,
      document.objectKey,
    );

    document.rejectedAt = new Date();
    document.status = DOCUMENT_STATUS_ENUM.REJECTED;

    /**
     * El documento pasa a REJECTED y sus reservas se cierran en UNA transacción: la documental se
     * libera y las biométricas se consumen (no se reembolsan, ver
     * `CloseBiometricReservationsUseCase`). Si el cierre falla, el documento no queda rechazado y
     * se devuelve al firmante a PENDING para que pueda reintentar.
     */
    try {
      await this.documentRepository.manager.transaction(async (manager) => {
        await manager.getRepository(DocumentEntity).save(document);
        await this.finalizeBiometricCredits.onDocumentClosed(
          {
            documentId,
            closureReason: DOCUMENT_CLOSURE_REASON_ENUM.DOCUMENT_REJECTED,
          },
          manager,
        );
      });
    } catch (error) {
      await this.collaboratorRepository.update(
        { id: myParticipant.id, status: COLLABORATOR_STATUS_ENUM.REJECTED },
        { status: COLLABORATOR_STATUS_ENUM.PENDING, cancellationReason: null },
      );
      throw error;
    }

    // Un documento rechazado ya no se firma: los accesos de invitado que quedaran abiertos para él
    // dejan de valer. No bloquea el rechazo si falla: esos accesos tampoco servirían, porque la
    // firma de invitado exige el documento pendiente.
    try {
      await this.guestSigningAccessService.revokeOpenForDocument(documentId);
    } catch (error) {
      this.logger.warn(
        `No se pudieron revocar los accesos de invitado del documento ${documentId}: ${error}`,
      );
    }

    // status/cancellationReason ya se persistieron atómicamente en el claim de arriba.

    void this.auditService.create({
      documentId,
      operation: AuditAction.DOCUMENT_REJECTED,
      ipAddress: document.ipAddress ?? '0.0.0.0',
      users: [{ userId: currentUserId, action: AuditAction.DOCUMENT_REJECTED }],
    });
    this.documentEventsProducer.emitRejected({
      documentId,
      fileName: document.fileName,
      actorUserId: currentUserId,
    });

    const creator = await this.userService.findOne(document.createdBy);
    try {
      await this.emailService.sendDocumentRejectedNotification(
        creator.email,
        `${creator.firstName} ${creator.lastName}`,
        collaboratorDisplayName(myParticipant),
        document.fileName,
        reason,
      );
    } catch (error) {
      this.logger.error(
        `Error notificando el rechazo del documento ${documentId}: ${error}`,
      );
    }

    // Aparte del aviso al creador: si aquél falla, los testigos igual se enteran. El servicio ya
    // registra cada envío fallido; el catch cubre un fallo al consultar a los testigos.
    try {
      await this.witnessNotificationService.notifyWitnessesOfRejection({
        documentId,
        documentName: document.fileName,
        rejecterName: collaboratorDisplayName(myParticipant),
        reason,
      });
    } catch (error) {
      this.logger.error(
        `Error notificando el rechazo del documento ${documentId} a sus testigos: ${error}`,
      );
    }

    return {
      success: true,
      message: 'Documento rechazado correctamente',
      data: { id: documentId },
    };
  }
}
