// Framework & third-party libraries
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

// Entities & Enums
import { CollaboratorEntity } from 'src/document/entities/collaborator.entity';
import { DocumentEntity } from 'src/document/entities/document.entity';
import { COLABORATOR_TYPE_ENUM } from 'src/document/enum/colaborator-type.enum';
import { UserEntity } from 'src/user/entities/user.entity';

// Services
import { EmailService } from 'src/common/email/email.service';
import {
  ReminderClaimsService,
  ReminderReservation,
} from 'src/document/reminders/reminder-claims.service';
import { ReminderPolicyService } from 'src/document/reminders/reminder-policy.service';
import { SignatureRemindersConfig } from 'src/document/reminders/signature-reminders.config';
import { SigningLinkService } from 'src/signing-invitation/signing-link.service';

// Utilities
import {
  collaboratorDisplayName,
  collaboratorEmail,
} from 'src/document/utils/collaborator-display.util';

import { SignatureReminderPayload } from '../notification-events.topics';

/** Forma de un UUID: un token con otro formato ni siquiera se consulta. */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Qué pasó con un evento de recordatorio. */
export type SignatureReminderOutcome =
  /** Correo aceptado por SendGrid y envío registrado. */
  | 'SENT'
  /** El firmante ya no admite recordatorios: sin correo y programación terminada. */
  | 'SKIPPED_NOT_ELIGIBLE'
  /** El token no era válido o ya lo había tomado otra entrega: no se hizo nada. */
  | 'SKIPPED_NOT_CLAIMED'
  /** Payload incompleto: no se hizo nada. */
  | 'INVALID_PAYLOAD'
  /** Falló el envío (o la lectura posterior al reclamo): reintento programado. */
  | 'FAILED';

/** Todo lo que hace falta para decidir y enviar un recordatorio. */
export interface SignatureReminderContext {
  document: DocumentEntity | null;
  collaborator: CollaboratorEntity | null;
  /** Todos los firmantes del documento: definen el turno. */
  signers: CollaboratorEntity[];
  /** Quien creó el documento; su correo va como `replyTo`. */
  requester: UserEntity | null;
}

/**
 * `notification.signature-reminder`: envía un recordatorio de firma individual.
 *
 * 1. **Reclamo** (`ReminderClaimsService.claimReminder`): cambia el token del evento por uno
 *    exclusivo del consumidor en una sola actualización. Sólo una entrega lo consigue, así que dos
 *    entregas simultáneas del mismo evento producen un único correo; un evento viejo, cuya reserva
 *    ya se reemplazó, no envía nada.
 * 2. **Validación**: vuelve a leer documento, colaborador y firmantes y aplica
 *    `ReminderPolicyService.canRemind` (estado del documento, firmante pendiente con correo, turno
 *    en firma secuencial o cualquiera pendiente en paralela). Si ya no aplica —por ejemplo, ya
 *    firmó— no hay correo y la programación termina.
 * 3. **Envío**: enlace individual (`SigningLinkService.signerLink`) y la plantilla de recordatorio
 *    (`EmailService.sendDocumentSignatureReminderNotification`).
 * 4. **Resultado**: envío aceptado → `markSent` (siguiente a `INTERVAL_HOURS`); fallo →
 *    `markFailed` (reintento a `RETRY_MINUTES`), sin tocar `sent_count`.
 *
 * Nunca lanza: Kafka no reintenta el mensaje. Los reintentos los da la propia programación.
 * Los logs llevan sólo identificadores, nunca el correo.
 */
@Injectable()
export class SendSignatureReminderUseCase {
  private readonly logger = new Logger(SendSignatureReminderUseCase.name);

  constructor(
    @InjectRepository(DocumentEntity)
    private readonly documentRepository: Repository<DocumentEntity>,
    @InjectRepository(CollaboratorEntity)
    private readonly collaboratorRepository: Repository<CollaboratorEntity>,
    @InjectRepository(UserEntity)
    private readonly userRepository: Repository<UserEntity>,
    private readonly claims: ReminderClaimsService,
    private readonly policy: ReminderPolicyService,
    private readonly config: SignatureRemindersConfig,
    private readonly signingLinks: SigningLinkService,
    private readonly emailService: EmailService,
  ) {}

  /**
   * Coordina la validación, el envío y el registro del resultado de un recordatorio.
   *
   * @param payload - Mensaje de `notification.signature-reminder`.
   * @returns Qué pasó con el evento (también queda en el log).
   *
   * @throws Nada: cualquier error se registra; si ocurrió tras el reclamo, se programa el reintento.
   *
   * @example
   * ```ts
   * await useCase.execute(payload); // 'SENT'
   * ```
   */
  async execute(
    payload: SignatureReminderPayload,
  ): Promise<SignatureReminderOutcome> {
    const { eventId, documentId, collaboratorId, leaseToken } = payload ?? {};
    if (
      !documentId ||
      !UUID_PATTERN.test(collaboratorId ?? '') ||
      !UUID_PATTERN.test(leaseToken ?? '')
    ) {
      this.logger.warn(
        `Recordatorio ${eventId ?? 'sin eventId'} descartado: payload incompleto o token inválido`,
      );
      return 'INVALID_PAYLOAD';
    }

    const settings = this.config.getSettings();
    let claimed: ReminderReservation | null = null;
    try {
      claimed = await this.claims.claimReminder(
        collaboratorId,
        leaseToken,
        settings.leaseMinutes,
      );
      if (!claimed) {
        this.logger.warn(
          `Recordatorio ${eventId} del colaborador ${collaboratorId} no reclamado: el token ya no es vigente`,
        );
        return 'SKIPPED_NOT_CLAIMED';
      }

      const context = await this.getReminderContext(documentId, collaboratorId);
      const { document, collaborator, signers, requester } = context;
      if (
        !document ||
        !collaborator ||
        !requester ||
        !this.policy.canRemind(document, collaborator, signers)
      ) {
        await this.claims.finishReserved(claimed);
        this.logger.log(
          `Recordatorio ${eventId} omitido: el colaborador ${collaboratorId} ya no admite recordatorios (documento ${documentId})`,
        );
        return 'SKIPPED_NOT_ELIGIBLE';
      }

      await this.sendReminder(context);
      await this.claims.markSent(claimed, settings.intervalHours);
      this.logger.log(
        `Recordatorio ${eventId} enviado (documento ${documentId}, colaborador ${collaboratorId})`,
      );
      return 'SENT';
    } catch (error) {
      this.logger.error(
        `Error procesando el recordatorio ${eventId} (documento ${documentId}, colaborador ${collaboratorId}): ${error instanceof Error ? error.message : error}`,
        error instanceof Error ? error.stack : undefined,
      );
      if (claimed) await this.recordFailure(claimed, settings.retryMinutes);
      return 'FAILED';
    }
  }

  /**
   * Consulta documento, colaborador (con su cuenta, para nombre y correo), firmantes y
   * solicitante.
   *
   * El colaborador se busca dentro del documento del evento: un `collaboratorId` de otro
   * documento no se encuentra y el recordatorio se omite.
   *
   * @param documentId - Documento del evento.
   * @param collaboratorId - Colaborador del evento.
   * @returns El contexto; cada parte en `null` si no existe.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * const context = await this.getReminderContext('doc-1', 'collab-1');
   * ```
   */
  async getReminderContext(
    documentId: string,
    collaboratorId: string,
  ): Promise<SignatureReminderContext> {
    const document = await this.documentRepository.findOne({
      where: { id: documentId },
    });
    if (!document) {
      return {
        document: null,
        collaborator: null,
        signers: [],
        requester: null,
      };
    }

    const [collaborator, signers, requester] = await Promise.all([
      this.collaboratorRepository.findOne({
        where: { id: collaboratorId, documentId },
        relations: { account: { user: true } },
      }),
      this.collaboratorRepository.find({
        where: { documentId, colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER },
      }),
      this.userRepository.findOne({ where: { id: document.createdBy } }),
    ]);

    return { document, collaborator, signers, requester };
  }

  /**
   * Genera el enlace individual del firmante y envía el correo de recordatorio.
   *
   * @param context - Contexto ya validado (documento, colaborador y solicitante presentes).
   * @returns Nada, una vez que SendGrid aceptó el mensaje.
   *
   * @throws {InternalServerErrorException} Si SendGrid rechaza el envío.
   * @throws {QueryFailedError} Si falla la emisión del enlace.
   *
   * @example
   * ```ts
   * await this.sendReminder(context);
   * ```
   */
  async sendReminder(context: SignatureReminderContext): Promise<void> {
    const document = context.document as DocumentEntity;
    const collaborator = context.collaborator as CollaboratorEntity;
    const requester = context.requester as UserEntity;
    const recipientEmail = collaboratorEmail(collaborator);

    const accessUrl = await this.signingLinks.signerLink({
      document,
      collaboratorId: collaborator.id,
      email: recipientEmail,
    });
    const requesterName =
      `${requester.firstName ?? ''} ${requester.lastName ?? ''}`.trim() || null;

    await this.emailService.sendDocumentSignatureReminderNotification(
      recipientEmail,
      collaboratorDisplayName(collaborator),
      document.fileName,
      requester.email,
      accessUrl,
      requesterName,
    );
  }

  /**
   * Registra el fallo y programa el reintento. Si eso también falla, la reserva vence sola y el
   * proceso programado vuelve a tomar el recordatorio.
   *
   * @param claimed - Reserva del consumidor.
   * @param retryMinutes - Minutos hasta el reintento.
   * @returns Nada.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * await this.recordFailure(claimed, 60);
   * ```
   */
  private async recordFailure(
    claimed: ReminderReservation,
    retryMinutes: number,
  ): Promise<void> {
    try {
      await this.claims.markFailed(claimed, retryMinutes);
    } catch (error) {
      this.logger.error(
        `No se pudo registrar el fallo del recordatorio del colaborador ${claimed.collaboratorId}; la reserva vencerá sola: ${error}`,
      );
    }
  }
}
