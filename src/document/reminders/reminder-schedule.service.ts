import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';

import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DocumentEntity } from '../entities/document.entity';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import { ReminderPolicyService } from './reminder-policy.service';
import { ReminderScheduleEntity } from './reminder-schedule.entity';
import { SignatureRemindersConfig } from './signature-reminders.config';

/** Horas entre la invitación aceptada y el primer recordatorio. */
export const FIRST_SIGNATURE_REMINDER_DELAY_HOURS = 24;

/** Lo mismo en milisegundos. */
export const FIRST_SIGNATURE_REMINDER_DELAY_MS =
  FIRST_SIGNATURE_REMINDER_DELAY_HOURS * 60 * 60 * 1000;

/** Invitación que se acaba de enviar con éxito. */
export interface ReminderInvitation {
  /** Documento de la invitación. */
  documentId: string;
  /** Colaborador invitado. */
  collaboratorId: string;
  /** Momento en que se aceptó el envío; por omisión, ahora. */
  invitedAt?: Date;
}

/** Programación sobre la que se registra un resultado: el colaborador y el token de su reserva. */
export interface ReminderLeaseRef {
  collaboratorId: string;
  leaseToken: string;
}

/**
 * Administra en PostgreSQL la programación de los recordatorios de firma
 * (`ReminderScheduleEntity`, una fila por colaborador): el alta al invitar y el registro del
 * resultado de cada intento.
 *
 * | Campo              | Enviado    | Fallo confirmado | Finalizado  | Aplazado     |
 * | ------------------ | ---------- | ---------------- | ----------- | ------------ |
 * | `next_attempt_at`  | +INTERVAL  | +RETRY           | `NULL`      | +demora      |
 * | `last_sent_at`     | `now()`    | sin cambios      | sin cambios | sin cambios  |
 * | `sent_count`       | +1         | sin cambios      | sin cambios | sin cambios  |
 * | `failure_count`    | 0          | +1               | sin cambios | sin cambios  |
 * | `lease_*`          | `NULL`     | `NULL`           | `NULL`      | `NULL`       |
 *
 * Todo resultado se escribe sólo si la fila sigue con el token de quien lo registra: un consumidor
 * con un token antiguo (su reserva venció y se recuperó, o se reemplazó) no sobrescribe nada.
 */
@Injectable()
export class ReminderScheduleService {
  private readonly logger = new Logger(ReminderScheduleService.name);

  constructor(
    @InjectRepository(ReminderScheduleEntity)
    private readonly reminderScheduleRepository: Repository<ReminderScheduleEntity>,
    @InjectRepository(DocumentEntity)
    private readonly documentRepository: Repository<DocumentEntity>,
    @InjectRepository(CollaboratorEntity)
    private readonly collaboratorRepository: Repository<CollaboratorEntity>,
    private readonly policy: ReminderPolicyService,
    private readonly config: SignatureRemindersConfig,
  ) {}

  /**
   * Inicia la programación después de una invitación exitosa.
   *
   * Lee el documento, el colaborador y los firmantes del documento, evalúa
   * `ReminderPolicyService.canRemind` y, si aplica, crea la fila con el primer recordatorio a 24 h
   * de `invitedAt`. Llamarla otra vez para el mismo colaborador no hace nada (ver
   * `createScheduleIfMissing`).
   *
   * **No lanza.** La invitación ya salió: un fallo al programar se registra en el log y no debe
   * deshacer ni marcar como fallido el envío que la precedió.
   *
   * @param invitation - Documento, colaborador y momento del envío aceptado.
   * @returns `true` si se creó la programación; `false` si no aplica, ya existía o falló.
   *
   * @throws Nada: los errores se registran y se devuelve `false`.
   *
   * @example
   * ```ts
   * await emailService.sendDocumentPendingNotification(...);
   * await reminderSchedules.scheduleAfterInvitation({
   *   documentId: document.id,
   *   collaboratorId: signer.id,
   * });
   * ```
   */
  async scheduleAfterInvitation(
    invitation: ReminderInvitation,
  ): Promise<boolean> {
    const { documentId, collaboratorId } = invitation;
    const invitedAt = invitation.invitedAt ?? new Date();

    try {
      const document = await this.documentRepository.findOne({
        where: { id: documentId },
      });
      if (!document || !this.policy.isDocumentEligible(document)) {
        return false;
      }

      const signers = await this.collaboratorRepository.find({
        where: { documentId, colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER },
        relations: { account: { user: true } },
      });
      const collaborator = signers.find(({ id }) => id === collaboratorId);
      if (
        !collaborator ||
        !this.policy.canRemind(document, collaborator, signers)
      ) {
        return false;
      }

      return await this.createScheduleIfMissing(collaboratorId, invitedAt);
    } catch (error: any) {
      this.logger.error(
        `No se pudo programar el recordatorio del colaborador ${collaboratorId} (documento ${documentId}): ${error?.message || error}`,
        error?.stack,
      );
      return false;
    }
  }

  /**
   * Inserta la programación del colaborador si todavía no tiene una.
   *
   * `INSERT ... ON CONFLICT DO NOTHING` sobre la llave primaria `collaborator_id`: dos invitaciones
   * simultáneas (Kafka reentregando el evento, o la aprobación y el consumidor a la vez) dejan una
   * sola fila, y la existente conserva su `invited_at` original.
   *
   * @param collaboratorId - Colaborador dueño de la programación.
   * @param invitedAt - Momento de la invitación aceptada.
   * @returns `true` si insertó la fila; `false` si ya existía.
   *
   * @throws {QueryFailedError} Si la inserción falla por otro motivo (p. ej. el colaborador no
   *   existe y la llave foránea lo rechaza).
   *
   * @example
   * ```ts
   * const created = await service.createScheduleIfMissing('collab-1', new Date());
   * ```
   */
  async createScheduleIfMissing(
    collaboratorId: string,
    invitedAt: Date,
  ): Promise<boolean> {
    const result = await this.reminderScheduleRepository
      .createQueryBuilder()
      .insert()
      .into(ReminderScheduleEntity)
      .values({
        collaboratorId,
        invitedAt,
        nextAttemptAt: this.calculateNextAttempt(invitedAt),
      })
      .orIgnore()
      .returning(['collaboratorId'])
      .execute();

    const created = Array.isArray(result.raw) && result.raw.length > 0;
    if (created) {
      this.logger.log(
        `Recordatorio de firma programado para el colaborador ${collaboratorId}`,
      );
    }
    return created;
  }

  /**
   * Calcula la siguiente fecha de ejecución: 24 h después de la referencia.
   *
   * @param from - Momento de referencia (la invitación aceptada).
   * @returns `from` + `FIRST_SIGNATURE_REMINDER_DELAY_MS`, como una fecha nueva.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * service.calculateNextAttempt(new Date('2026-12-19T10:00:00Z'));
   * // 2026-12-20T10:00:00.000Z
   * ```
   */
  calculateNextAttempt(from: Date): Date {
    return new Date(from.getTime() + FIRST_SIGNATURE_REMINDER_DELAY_MS);
  }

  /**
   * Registra un envío exitoso: `last_sent_at = now()`, `sent_count + 1`, `failure_count = 0`, el
   * siguiente a `DOCUMENT_SIGNATURE_REMINDERS_INTERVAL_HOURS` (24 h por omisión) y sin reserva.
   *
   * @param target - Programación y token de quien la tiene reservada.
   * @param manager - Transacción en curso; por omisión, la conexión del repositorio.
   * @returns `false` si la fila ya no tenía ese token (no se escribió nada).
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await schedules.markAsSent({ collaboratorId: 'c-1', leaseToken: claimed.leaseToken });
   * ```
   */
  async markAsSent(
    target: ReminderLeaseRef,
    manager?: EntityManager,
  ): Promise<boolean> {
    return this.updateLeased(
      target,
      `last_sent_at = now(),
       sent_count = sent_count + 1,
       failure_count = 0,
       next_attempt_at = now() + make_interval(mins => $3)`,
      this.config.getSettings().intervalHours * 60,
      manager,
    );
  }

  /**
   * Registra un fallo confirmado (SendGrid rechazó el envío): `failure_count + 1`, reintento a
   * `DOCUMENT_SIGNATURE_REMINDERS_RETRY_MINUTES` (1 h por omisión) y sin reserva. No toca
   * `last_sent_at` ni `sent_count`.
   *
   * @param target - Programación y token de quien la tiene reservada.
   * @param manager - Transacción en curso; por omisión, la conexión del repositorio.
   * @returns `false` si la fila ya no tenía ese token (no se escribió nada).
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await schedules.markAsFailed({ collaboratorId: 'c-1', leaseToken: claimed.leaseToken });
   * ```
   */
  async markAsFailed(
    target: ReminderLeaseRef,
    manager?: EntityManager,
  ): Promise<boolean> {
    return this.updateLeased(
      target,
      `failure_count = failure_count + 1,
       next_attempt_at = now() + make_interval(mins => $3)`,
      this.config.getSettings().retryMinutes,
      manager,
    );
  }

  /**
   * Finaliza la programación (`next_attempt_at = NULL`) y quita la reserva; los contadores no
   * cambian. La participación terminó y deja de generar recordatorios.
   *
   * @param target - Programación y token de quien la tiene reservada.
   * @param manager - Transacción en curso; por omisión, la conexión del repositorio.
   * @returns `false` si la fila ya no tenía ese token (no se escribió nada).
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await schedules.finishReminder({ collaboratorId: 'c-1', leaseToken: claimed.leaseToken });
   * ```
   */
  async finishReminder(
    target: ReminderLeaseRef,
    manager?: EntityManager,
  ): Promise<boolean> {
    return this.updateLeased(
      target,
      'next_attempt_at = NULL',
      undefined,
      manager,
    );
  }

  /**
   * Aplaza la programación sin contarla como envío ni como fallo: `next_attempt_at` a
   * `now() + delayMinutes` y sin reserva.
   *
   * Para lo que puede volver a aplicar (el firmante espera su turno) y para un resultado incierto
   * de SendGrid, donde reenviar de inmediato podría duplicar el correo.
   *
   * @param target - Programación y token de quien la tiene reservada.
   * @param delayMinutes - Demora; por omisión, `DOCUMENT_SIGNATURE_REMINDERS_INTERVAL_HOURS`.
   * @param manager - Transacción en curso; por omisión, la conexión del repositorio.
   * @returns `false` si la fila ya no tenía ese token (no se escribió nada).
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await schedules.deferReminder({ collaboratorId: 'c-1', leaseToken: claimed.leaseToken });
   * ```
   */
  async deferReminder(
    target: ReminderLeaseRef,
    delayMinutes: number = this.config.getSettings().intervalHours * 60,
    manager?: EntityManager,
  ): Promise<boolean> {
    return this.updateLeased(
      target,
      'next_attempt_at = now() + make_interval(mins => $3)',
      delayMinutes,
      manager,
    );
  }

  /**
   * Aplica `assignments`, quita la reserva y sólo escribe si la fila sigue con el token de
   * `target`. Nunca toca una programación ya finalizada.
   *
   * @param target - Programación y token esperado.
   * @param assignments - Asignaciones SQL constantes; `$3` es `value`, si se pasa.
   * @param value - Valor de `$3`.
   * @param manager - Transacción en curso; por omisión, la conexión del repositorio.
   * @returns `true` si se actualizó la fila.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await this.updateLeased(target, 'next_attempt_at = NULL');
   * ```
   */
  private async updateLeased(
    target: ReminderLeaseRef,
    assignments: string,
    value?: number,
    manager: EntityManager = this.reminderScheduleRepository.manager,
  ): Promise<boolean> {
    const params: unknown[] = [target.collaboratorId, target.leaseToken];
    if (value !== undefined) params.push(value);

    const result: unknown = await manager.query(
      `UPDATE reminder_schedules
          SET ${assignments},
              lease_token = NULL,
              lease_expires_at = NULL,
              updated_at = now()
        WHERE collaborator_id = $1
          AND next_attempt_at IS NOT NULL
          AND lease_token = $2
       RETURNING collaborator_id`,
      params,
    );
    return rowsOf(result).length > 0;
  }
}

/**
 * Filas de un `query()` de TypeORM en Postgres: un `UPDATE … RETURNING` devuelve
 * `[filas, conteo]`; un `SELECT`, las filas.
 *
 * @param result - Lo que devolvió `query()`.
 * @returns Las filas.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * rowsOf([[{ collaborator_id: 'c-1' }], 1]); // [{ collaborator_id: 'c-1' }]
 * ```
 */
function rowsOf<T = unknown>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray(result[0])) {
    return result[0] as T[];
  }
  return Array.isArray(result) ? (result as T[]) : [];
}
