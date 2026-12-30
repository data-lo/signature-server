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
import {
  alertUncertainDelivery,
  classifyEmailError,
  ReminderDeliveryError,
} from 'src/document/reminders/reminder-delivery';
import { ReminderPolicyService } from 'src/document/reminders/reminder-policy.service';
import { ReminderScheduleService } from 'src/document/reminders/reminder-schedule.service';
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
  /** Correo aceptado por SendGrid y envío registrado (`markAsSent`). */
  | 'SENT'
  /** La participación terminó: sin correo y programación finalizada (`finishReminder`). */
  | 'FINISHED'
  /** Todavía no es su turno: sin correo y programación aplazada (`deferReminder`). */
  | 'DEFERRED'
  /** El token no era válido o ya lo había tomado otra entrega: no se hizo nada. */
  | 'SKIPPED_NOT_CLAIMED'
  /** Payload incompleto: no se hizo nada. */
  | 'INVALID_PAYLOAD'
  /** Fallo confirmado, el correo no salió: reintento programado (`markAsFailed`). */
  | 'FAILED'
  /**
   * El correo pudo haber salido (tiempo agotado, conexión cortada, o salió y no se pudo registrar):
   * aplazado un intervalo completo y alerta `signature_reminders.uncertain_delivery`.
   */
  | 'UNCERTAIN';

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
 *    `ReminderPolicyService.evaluate`. Participación finalizada (firmó, rechazó, el documento
 *    salió de firma) → `finishReminder`; esperando turno → `deferReminder`.
 * 3. **Envío**: enlace individual (`SigningLinkService.signerLink`) y la plantilla de recordatorio
 *    (`EmailService.sendDocumentSignatureReminderNotification`).
 * 4. **Resultado** (`ReminderScheduleService`, siempre condicionado al token del consumidor):
 *    - envío aceptado → `markAsSent` (siguiente a `INTERVAL_HOURS`, `failure_count = 0`);
 *    - fallo confirmado (SendGrid respondió con error, o falló algo antes de enviar) →
 *      `markAsFailed` (reintento a `RETRY_MINUTES`, `failure_count + 1`);
 *    - resultado incierto (tiempo agotado, conexión cortada, o el correo salió y falló el registro)
 *      → `deferReminder` un intervalo completo + alerta, para no reenviar de inmediato.
 *
 * Si el consumidor muere sin registrar nada, su reserva vence y la recupera
 * `ReminderClaimsService.recoverStaleReservations` como resultado incierto. Un consumidor con un
 * token viejo no sobrescribe el resultado de otro: todas las escrituras exigen su token.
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
    private readonly schedules: ReminderScheduleService,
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
   * @throws Nada: cualquier error se registra; si ocurrió tras el reclamo, se registra como fallo
   *   confirmado o incierto según dónde ocurrió.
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
    let sent = false;
    const ids = `documento ${documentId}, colaborador ${collaboratorId}`;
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
      const decision =
        document && collaborator && requester
          ? this.policy.evaluate(document, collaborator, signers)
          : 'FINISHED';
      if (decision === 'FINISHED') {
        await this.schedules.finishReminder(claimed);
        this.logger.log(
          `Recordatorio ${eventId} omitido: la participación terminó (${ids})`,
        );
        return 'FINISHED';
      }
      if (decision === 'WAIT_TURN') {
        await this.schedules.deferReminder(claimed);
        this.logger.log(
          `Recordatorio ${eventId} aplazado: el firmante espera su turno (${ids})`,
        );
        return 'DEFERRED';
      }

      await this.sendReminder(context);
      sent = true;
      if (!(await this.schedules.markAsSent(claimed))) {
        this.logger.warn(
          `Recordatorio ${eventId} enviado, pero la reserva ya no era del consumidor (${ids})`,
        );
      } else {
        this.logger.log(`Recordatorio ${eventId} enviado (${ids})`);
      }
      return 'SENT';
    } catch (error) {
      this.logger.error(
        `Error procesando el recordatorio ${eventId} (${ids}): ${error instanceof Error ? error.message : error}`,
        error instanceof Error ? error.stack : undefined,
      );
      if (!claimed) return 'FAILED';

      // Enviado y sin registrar, o SendGrid sin respuesta clara: no se reintenta de inmediato.
      const uncertain =
        sent ||
        (error instanceof ReminderDeliveryError &&
          error.certainty === 'UNCERTAIN');
      if (uncertain) {
        alertUncertainDelivery(this.logger, {
          collaboratorId,
          documentId,
          eventId,
          source: 'consumer',
          reason: sent
            ? 'sent_but_not_recorded'
            : (error as ReminderDeliveryError).reason,
        });
        await this.recordResult(claimed, 'UNCERTAIN');
        return 'UNCERTAIN';
      }
      await this.recordResult(claimed, 'FAILED');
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
   * @throws {ReminderDeliveryError} Si falla el correo: `CONFIRMED` si SendGrid respondió con error
   *   o no hubo conexión, `UNCERTAIN` si pudo haber salido (tiempo agotado, conexión cortada).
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

    try {
      await this.emailService.sendDocumentSignatureReminderNotification(
        recipientEmail,
        collaboratorDisplayName(collaborator),
        document.fileName,
        requester.email,
        accessUrl,
        requesterName,
      );
    } catch (error) {
      const { certainty, reason } = classifyEmailError(error);
      throw new ReminderDeliveryError(certainty, reason, error);
    }
  }

  /**
   * Registra un envío no exitoso sin dejar que un error de la base escape del consumidor: fallo
   * confirmado → `markAsFailed`; incierto → `deferReminder` un intervalo completo. Si tampoco
   * esto se puede escribir, la reserva vence y la recupera `recoverStaleReservations`.
   *
   * @param claimed - Reserva del consumidor.
   * @param result - Qué registrar.
   * @returns Nada.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * await this.recordResult(claimed, 'FAILED');
   * ```
   */
  private async recordResult(
    claimed: ReminderReservation,
    result: 'FAILED' | 'UNCERTAIN',
  ): Promise<void> {
    try {
      if (result === 'FAILED') {
        await this.schedules.markAsFailed(claimed);
      } else {
        await this.schedules.deferReminder(claimed);
      }
    } catch (error) {
      this.logger.error(
        `No se pudo registrar el resultado ${result} del recordatorio del colaborador ${claimed.collaboratorId}; la reserva vencerá y se recuperará: ${error}`,
      );
    }
  }
}
