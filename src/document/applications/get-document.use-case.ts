import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsRelations, Repository } from 'typeorm';

import { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { MinioService } from 'src/common/minio/minio.service';

import { DocumentReadAccessService } from '../services/document-read-access.service';

import { DocumentEntity } from '../entities/document.entity';
import {
  DOCUMENT_STATUS_ENUM,
  isFullySignedDocumentStatus,
} from '../enum/document-status.enum';
import { COLLABORATOR_STATUS_ENUM } from '../enum/collaborator-status.enum';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import { VERIFICATION_EVENT_ENUM } from '../enum/verification-event.enum';
import {
  collaboratorDisplayName,
  collaboratorEmail,
} from '../utils/collaborator-display.util';
import { isSignerTurn } from '../utils/next-signer.util';
import { DocumentTransactionService } from '../document-transaction.service';
import { VerificationCodeService } from '../verification-code.service';
import { DocumentService } from '../document.service';

/**
 * `GET /signing-workflows/:workflowId`: el detalle que alimenta la pantalla de firma.
 *
 * Además del documento, resuelve qué es el usuario dentro de él —creador, firmante en turno,
 * firmante que ya respondió, testigo—, porque de eso depende todo lo que la pantalla le
 * ofrece.
 *
 * El acceso se decide en dos tiempos, que es el reparto que sostiene toda la autorización de la
 * plataforma: `PermissionsGuard` ya comprobó que el rol de la membresía activa puede leer
 * documentos y dejó los alcances concedidos en el contexto; aquí, con el documento ya cargado,
 * `DocumentAuthorizationPolicy` confronta esos alcances con ESTE documento. Si no alcanzan y el
 * documento es de otra organización del usuario, `DocumentReadAccessService` vuelve a preguntar
 * con sus alcances en ESA organización.
 */
@Injectable()
export class GetDocumentUseCase {
  constructor(
    @InjectRepository(DocumentEntity)
    private readonly documentRepository: Repository<DocumentEntity>,
    private readonly minioService: MinioService,
    private readonly documentTransactionService: DocumentTransactionService,
    private readonly verificationCodeService: VerificationCodeService,
    private readonly documentService: DocumentService,
    private readonly readAccess: DocumentReadAccessService,
  ) {}

  /**
   * Arma el detalle del documento para el usuario autorizado.
   *
   * @param params.documentId - Documento pedido en la ruta.
   * @param params.authorization - Contexto que dejó `PermissionsGuard` (usuario, organización
   *   activa y alcances concedidos para `DOCUMENT + READ`).
   * @returns El detalle del documento con lo que este usuario puede hacer en él.
   *
   * @throws {NotFoundException} (404) Si el documento no existe.
   * @throws {ForbiddenException} (403) Si ningún alcance concedido cubre a este documento.
   *
   * @example
   * ```ts
   * await getDocumentUseCase.execute({ documentId: 'doc-1', authorization });
   * ```
   */
  async execute(params: {
    documentId: string;
    authorization: AuthorizationContext;
  }) {
    const { documentId, authorization } = params;
    const currentUserId = authorization.userId;

    const documentDetailRelations: FindOptionsRelations<DocumentEntity> = {
      requestedBy: true,
      collaborators: { account: { user: true } },
      createdViaApiKey: true,
    };

    const document = await this.documentRepository.findOne({
      where: { id: documentId },
      relations: documentDetailRelations,
    });

    if (!document) {
      throw new NotFoundException(
        `El documento con id ${documentId} no se encuentra`,
      );
    }

    const isCreator = document.createdBy === currentUserId;
    /**
     * Se resuelve ANTES de autorizar y se le pasa a la Policy: enlazar a un colaborador invitado
     * sólo por correo necesita ir a la base, y esa consulta es del caso de uso, no de la Policy
     * —que sigue siendo una función pura sobre el documento y el contexto.
     */
    const myParticipant = await this.documentService.resolveMyCollaborator(
      document.collaborators,
      currentUserId,
    );

    await this.readAccess.assertCanRead({
      document,
      authorization,
      participant: myParticipant ?? null,
    });

    const isMyTurn = Boolean(
      myParticipant &&
      myParticipant.colaboratorType === COLABORATOR_TYPE_ENUM.SIGNER &&
      isSignerTurn(
        myParticipant,
        document.collaborators,
        document.isSequential,
      ),
    );

    const bucket = this.documentService.resolveDocumentBucket(document);
    const { secureUrl, expiresIn } = await this.minioService.getFile(
      document.objectKey,
      bucket,
    );

    const canAct =
      document.status === DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE &&
      isMyTurn &&
      myParticipant?.status === COLLABORATOR_STATUS_ENUM.PENDING;

    const canRequestCancellation =
      isCreator && isFullySignedDocumentStatus(document.status);

    const canConfirmCancellation =
      document.status === DOCUMENT_STATUS_ENUM.CANCELLATION_PENDING &&
      myParticipant?.colaboratorType === COLABORATOR_TYPE_ENUM.SIGNER;

    // Registro de Transacciones (Document Transaction): además del registro inicial de creación
    // (collaboratorId null), hay un registro por cada firma SIMPLE; las firmas avanzadas no
    // encadenan uno propio y el documento se cierra con un registro final, también sin
    // collaboratorId — ver DocumentTransactionService. Por eso un firmante FIEL expone
    // actualHash/chainHash en null: su evidencia vive en CollaboratorEntity.advancedSignature.
    const transactions =
      await this.documentTransactionService.findAllForDocument(documentId);
    const transactionByCollaboratorId = new Map(
      transactions
        .filter((t) => t.collaboratorId)
        .map((t) => [t.collaboratorId as string, t]),
    );

    // Bug corregido: esta vista no exponía si el documento exige 2FA (requiresVerification) ni si
    // este firmante ya lo pasó — el frontend no tenía forma de saber que debía pedir/validar un
    // código antes de firmar, así que el único botón ("Continuar a firmar") llamaba sign()
    // directo y siempre fallaba con 400 para documentos de Firma Simple (que lo exigen siempre).
    const requiresVerification =
      document.requiresVerification &&
      myParticipant?.colaboratorType === COLABORATOR_TYPE_ENUM.SIGNER;
    const verificationConfirmed = requiresVerification
      ? await this.verificationCodeService.hasConsumedCode(
          documentId,
          myParticipant!.id,
          VERIFICATION_EVENT_ENUM.SIGN_DOCUMENT,
        )
      : false;

    return {
      success: true,
      message: 'Documento obtenido correctamente',
      data: {
        id: document.id,
        fileName: document.fileName,
        fileType: document.fileType,
        totalPages: document.totalPages,
        status: document.status,
        creator: `${document.requestedBy.firstName} ${document.requestedBy.lastName}`,
        secureUrl,
        expiresIn,
        participants: document.collaborators
          .sort((a, b) => (a.signingOrder ?? 0) - (b.signingOrder ?? 0))
          .map((c) => ({
            id: c.id,
            userId: c.account?.userId ?? null,
            email: collaboratorEmail(c),
            name: collaboratorDisplayName(c),
            role: c.colaboratorType,
            status: c.status,
            cancellationReason: c.cancellationReason,
            // Dato personal: sólo para quien creó el documento y para el propio firmante.
            taxId:
              c.colaboratorType === COLABORATOR_TYPE_ENUM.SIGNER &&
              (isCreator || c.id === myParticipant?.id)
                ? (c.taxId ?? null)
                : null,
          })),
        myRole:
          myParticipant?.colaboratorType ?? (isCreator ? 'creator' : null),
        myStatus: myParticipant?.status ?? null,
        mySignatureType: myParticipant?.signatureType ?? null,
        canSign: canAct,
        canReject: canAct,
        canRequestCancellation,
        canConfirmCancellation,
        requiresVerification: Boolean(requiresVerification),
        verificationConfirmed,
        /**
         * Si el documento participa en Búsqueda Inteligente. Se expone porque es una decisión que
         * el autor tomó al crearlo y que después no puede consultar en ninguna otra parte: sin
         * este campo, la única forma de saber si un documento quedó indexado sería buscarlo.
         */
        isIndexable: document.isIndexable,
        /**
         * La integración por la que llegó el documento, o `null` si lo creó una persona desde la
         * plataforma. Con `creator` arma "Creado por Juan Pérez vía Integración ERP". Sólo el id y
         * el nombre de la llave: nunca su prefijo, su secreto ni su hash.
         */
        createdViaIntegration: document.createdViaApiKey
          ? {
              apiKeyId: document.createdViaApiKey.id,
              name: document.createdViaApiKey.name,
            }
          : null,
        // Avance de firmas en tiempo real (ver Registro de Transacciones / Document
        // Transaction): completedSignersCount se compara contra totalSigners para saber si al
        // documento le falta algún firmante. completedSignedAt es la fecha en la que se
        // completó la última firma (document.signedAt solo se fija cuando firma el último, ver
        // finalizeSignedDocument()).
        totalSigners: document.totalSigners,
        completedSignersCount: document.completedSignersCount,
        completedSignedAt: document.signedAt ?? null,
        signatures: document.collaborators
          .filter((c) => c.colaboratorType === COLABORATOR_TYPE_ENUM.SIGNER)
          .sort((a, b) => (a.signingOrder ?? 0) - (b.signingOrder ?? 0))
          .map((c) => {
            const transaction = transactionByCollaboratorId.get(c.id);
            return {
              collaboratorId: c.id,
              name: collaboratorDisplayName(c),
              email: collaboratorEmail(c),
              status: c.status,
              resolvedAt: c.resolvedAt,
              actualHash: transaction?.actualHash ?? null,
              chainHash: transaction?.chainHash ?? null,
              transactionTimeStamp: transaction?.timeStamp ?? null,
            };
          }),
      },
    };
  }
}
