import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

import { EVENT_TYPE_ENUM } from 'src/event/enums/event-type.enum';

/** Un recordatorio vencido y disponible, bloqueado por la transacción que lo leyó. */
export interface DueReminder {
  collaboratorId: string;
  nextAttemptAt: Date;
}

/** Reserva vigente de un recordatorio: sólo quien tiene el token registra su resultado. */
export interface ReminderReservation {
  collaboratorId: string;
  leaseToken: string;
  leaseExpiresAt: Date;
}

/** Fila de `reminder_schedules` tal como la devuelve el SQL crudo. */
interface ReminderRow {
  collaborator_id: string;
  next_attempt_at?: Date;
  lease_token?: string;
  lease_expires_at?: Date;
}

/**
 * Condición de "disponible": sin reserva o con la reserva vencida. Va en la consulta y en la
 * reserva, sobre la tabla sin alias.
 */
const AVAILABLE_SQL = `(lease_expires_at IS NULL OR lease_expires_at < now())`;

/**
 * Concurrencia de `reminder_schedules` entre instancias: lectura con bloqueo, reserva y
 * liberación.
 *
 * Una pasada lee los vencidos con `FOR UPDATE SKIP LOCKED` dentro de una transacción: otra
 * instancia que corre a la vez salta esas filas en lugar de esperarlas. Antes del commit, cada fila
 * elegida recibe un `lease_token` nuevo y su `lease_expires_at`; tras el commit el bloqueo se
 * suelta, pero la reserva vigente la saca de `findDueReminders` para todas las instancias hasta que
 * venza o se libere. Así dos instancias nunca reservan el mismo registro.
 *
 * Los métodos que forman parte de la pasada reciben el `EntityManager` de su transacción: sin
 * transacción, el `FOR UPDATE` se soltaría en cuanto termina la consulta.
 */
@Injectable()
export class ReminderClaimsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * Consulta los recordatorios vencidos (`next_attempt_at <= now()`) y disponibles (sin reserva
   * vigente), los más atrasados primero, y los bloquea con `FOR UPDATE SKIP LOCKED`.
   *
   * Las programaciones terminadas (`next_attempt_at IS NULL`) no entran: la consulta usa el índice
   * parcial `IDX_reminder_schedules_next_attempt_at`.
   *
   * @param manager - `EntityManager` de la transacción de la pasada; el bloqueo dura lo que ella.
   * @param limit - Máximo de filas (tamaño del lote).
   * @returns Los recordatorios bloqueados; vacío si no hay ninguno.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await dataSource.transaction(async (manager) => {
   *   const due = await claims.findDueReminders(manager, 100);
   * });
   * ```
   */
  async findDueReminders(
    manager: EntityManager,
    limit: number,
  ): Promise<DueReminder[]> {
    const result: unknown = await manager.query(
      `SELECT collaborator_id, next_attempt_at
         FROM reminder_schedules
        WHERE next_attempt_at IS NOT NULL
          AND next_attempt_at <= now()
          AND ${AVAILABLE_SQL}
        ORDER BY next_attempt_at, collaborator_id
        LIMIT $1
        FOR UPDATE SKIP LOCKED`,
      [limit],
    );
    return rowsOf<ReminderRow>(result).map((row) => ({
      collaboratorId: row.collaborator_id,
      nextAttemptAt: new Date(row.next_attempt_at as Date),
    }));
  }

  /**
   * Asigna un token de reserva nuevo y su vencimiento (`now() + leaseMinutes`).
   *
   * Vuelve a exigir que la fila esté disponible: si alguien la reservó entre la lectura y este
   * `UPDATE` (sólo posible sin el bloqueo de `findDueReminders`), no se pisa su reserva.
   *
   * @param manager - `EntityManager` de la transacción de la pasada.
   * @param collaboratorId - Programación a reservar.
   * @param leaseMinutes - Duración de la reserva.
   * @returns La reserva, o `null` si la fila ya no estaba disponible.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * const reservation = await claims.reserveReminder(manager, 'collab-1', 15);
   * ```
   */
  async reserveReminder(
    manager: EntityManager,
    collaboratorId: string,
    leaseMinutes: number,
  ): Promise<ReminderReservation | null> {
    const result: unknown = await manager.query(
      `UPDATE reminder_schedules
          SET lease_token = gen_random_uuid(),
              lease_expires_at = now() + make_interval(mins => $2),
              updated_at = now()
        WHERE collaborator_id = $1
          AND ${AVAILABLE_SQL}
       RETURNING collaborator_id, lease_token, lease_expires_at`,
      [collaboratorId, leaseMinutes],
    );
    const [row] = rowsOf<ReminderRow>(result);
    return row
      ? {
          collaboratorId: row.collaborator_id,
          leaseToken: row.lease_token as string,
          leaseExpiresAt: new Date(row.lease_expires_at as Date),
        }
      : null;
  }

  /**
   * Libera una reserva comprobando su propietario: sólo si el token sigue siendo el de
   * `reservation`. Si venció y otra instancia la tomó, no se toca su reserva.
   *
   * @param reservation - Reserva a liberar.
   * @param manager - Transacción en curso; por omisión, la conexión del `DataSource`.
   * @returns `true` si se liberó; `false` si la reserva ya no era de quien la pide.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await claims.releaseLease(reservation);
   * ```
   */
  async releaseLease(
    reservation: Pick<ReminderReservation, 'collaboratorId' | 'leaseToken'>,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<boolean> {
    const result: unknown = await manager.query(
      `UPDATE reminder_schedules
          SET lease_token = NULL,
              lease_expires_at = NULL,
              updated_at = now()
        WHERE collaborator_id = $1
          AND lease_token = $2
       RETURNING collaborator_id`,
      [reservation.collaboratorId, reservation.leaseToken],
    );
    return rowsOf(result).length > 0;
  }

  /**
   * Comprueba si el recordatorio tiene un evento `notification.signature-reminder` registrado en
   * la outbox y todavía sin publicar (`published_at IS NULL`).
   *
   * Es la guarda contra eventos duplicados: si Kafka estuvo caído, la reserva puede vencer antes
   * de que se publique su evento y el recordatorio vuelve a aparecer como vencido. Mientras ese
   * evento siga pendiente no se reserva ni se registra otro; la fila conserva el `lease_token` del
   * evento pendiente.
   *
   * @param manager - `EntityManager` de la transacción de la pasada.
   * @param collaboratorId - Programación a comprobar.
   * @returns `true` si hay un evento pendiente de publicación.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * if (await claims.hasPendingEvent(manager, 'collab-1')) continue;
   * ```
   */
  async hasPendingEvent(
    manager: EntityManager,
    collaboratorId: string,
  ): Promise<boolean> {
    const result: unknown = await manager.query(
      `SELECT 1
         FROM events
        WHERE published_at IS NULL
          AND event_type = $1
          AND metadata ->> 'collaboratorId' = $2
        LIMIT 1`,
      [EVENT_TYPE_ENUM.SIGNATURE_REMINDER, collaboratorId],
    );
    return rowsOf(result).length > 0;
  }

  /**
   * Adquiere el envío de un recordatorio para el consumidor: sustituye, en una sola actualización
   * atómica, el token recibido en el evento por un token nuevo y exclusivo, y renueva la reserva.
   *
   * Sólo una entrega gana: si Kafka entrega el mismo evento dos veces a la vez, la segunda ya no
   * encuentra el token del evento y recibe `null`. Tampoco gana un evento viejo cuya reserva se
   * reemplazó (el proceso programado volvió a reservar con otro token) ni el de una programación
   * terminada (`next_attempt_at IS NULL`). No se exige que la reserva siga vigente: mientras nadie
   * la haya reemplazado, el token del evento sigue siendo la prueba de propiedad.
   *
   * @param collaboratorId - Programación del recordatorio.
   * @param leaseToken - Token recibido en el evento (`SignatureReminderPayload.leaseToken`).
   * @param leaseMinutes - Duración de la reserva del consumidor.
   * @returns La reserva con el token exclusivo del consumidor, o `null` si no la adquirió.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * const claimed = await claims.claimReminder('collab-1', payload.leaseToken, 15);
   * if (!claimed) return; // otra entrega ya lo tomó
   * ```
   */
  async claimReminder(
    collaboratorId: string,
    leaseToken: string,
    leaseMinutes: number,
  ): Promise<ReminderReservation | null> {
    const result: unknown = await this.dataSource.query(
      `UPDATE reminder_schedules
          SET lease_token = gen_random_uuid(),
              lease_expires_at = now() + make_interval(mins => $3),
              updated_at = now()
        WHERE collaborator_id = $1
          AND lease_token = $2
          AND next_attempt_at IS NOT NULL
       RETURNING collaborator_id, lease_token, lease_expires_at`,
      [collaboratorId, leaseToken, leaseMinutes],
    );
    const [row] = rowsOf<ReminderRow>(result);
    return row
      ? {
          collaboratorId: row.collaborator_id,
          leaseToken: row.lease_token as string,
          leaseExpiresAt: new Date(row.lease_expires_at as Date),
        }
      : null;
  }

  /**
   * Registra un recordatorio enviado: fecha del envío, `sent_count + 1`, fallos en cero, el
   * siguiente en `intervalHours` y la reserva liberada. Sólo si el token sigue siendo el del
   * consumidor.
   *
   * @param reservation - Reserva del consumidor (de `claimReminder`).
   * @param intervalHours - Horas hasta el siguiente recordatorio.
   * @returns `false` si la reserva ya no era del consumidor (no se escribió nada).
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await claims.markSent(claimed, 24);
   * ```
   */
  async markSent(
    reservation: Pick<ReminderReservation, 'collaboratorId' | 'leaseToken'>,
    intervalHours: number,
  ): Promise<boolean> {
    return this.updateReserved(
      reservation,
      `last_sent_at = now(),
       sent_count = sent_count + 1,
       failure_count = 0,
       next_attempt_at = now() + make_interval(hours => $3)`,
      intervalHours,
    );
  }

  /**
   * Registra un envío fallido SIN tocar `last_sent_at` ni `sent_count`: suma el fallo, programa el
   * reintento en `retryMinutes` y libera la reserva. Sólo si el token sigue siendo el del
   * consumidor.
   *
   * @param reservation - Reserva del consumidor (de `claimReminder`).
   * @param retryMinutes - Minutos hasta el reintento.
   * @returns `false` si la reserva ya no era del consumidor (no se escribió nada).
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await claims.markFailed(claimed, 60);
   * ```
   */
  async markFailed(
    reservation: Pick<ReminderReservation, 'collaboratorId' | 'leaseToken'>,
    retryMinutes: number,
  ): Promise<boolean> {
    return this.updateReserved(
      reservation,
      `failure_count = failure_count + 1,
       next_attempt_at = now() + make_interval(mins => $3)`,
      retryMinutes,
    );
  }

  /**
   * Termina la programación (`next_attempt_at = NULL`) y libera la reserva, sólo si el token sigue
   * siendo el del consumidor: el firmante ya no admite recordatorios (firmó, rechazó, el documento
   * salió de firma).
   *
   * @param reservation - Reserva del consumidor (de `claimReminder`).
   * @returns `false` si la reserva ya no era del consumidor (no se escribió nada).
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await claims.finishReserved(claimed); // ya firmó
   * ```
   */
  async finishReserved(
    reservation: Pick<ReminderReservation, 'collaboratorId' | 'leaseToken'>,
  ): Promise<boolean> {
    return this.updateReserved(reservation, 'next_attempt_at = NULL');
  }

  /**
   * Aplica `assignments` y libera la reserva, sólo si el token sigue siendo el de `reservation`.
   *
   * @param reservation - Reserva vigente.
   * @param assignments - Asignaciones SQL (constantes; `$3` es `value`, si se pasa).
   * @param value - Valor de `$3`; sin él, la consulta sólo lleva `$1` y `$2`.
   * @returns `true` si se actualizó la fila.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await this.updateReserved(reservation, 'failure_count = failure_count + 1', 60);
   * ```
   */
  private async updateReserved(
    reservation: Pick<ReminderReservation, 'collaboratorId' | 'leaseToken'>,
    assignments: string,
    value?: number,
  ): Promise<boolean> {
    const result: unknown = await this.dataSource.query(
      `UPDATE reminder_schedules
          SET ${assignments},
              lease_token = NULL,
              lease_expires_at = NULL,
              updated_at = now()
        WHERE collaborator_id = $1
          AND lease_token = $2
       RETURNING collaborator_id`,
      value === undefined
        ? [reservation.collaboratorId, reservation.leaseToken]
        : [reservation.collaboratorId, reservation.leaseToken, value],
    );
    return rowsOf(result).length > 0;
  }

  /**
   * Termina una programación que ya no admite recordatorios: `next_attempt_at = NULL` (sale del
   * índice de pendientes y de `findDueReminders`) y sin reserva.
   *
   * @param manager - `EntityManager` de la transacción de la pasada.
   * @param collaboratorId - Programación a terminar.
   * @returns `true` si se actualizó la fila.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await claims.finishSchedule(manager, 'collab-1'); // el firmante ya firmó
   * ```
   */
  async finishSchedule(
    manager: EntityManager,
    collaboratorId: string,
  ): Promise<boolean> {
    const result: unknown = await manager.query(
      `UPDATE reminder_schedules
          SET next_attempt_at = NULL,
              lease_token = NULL,
              lease_expires_at = NULL,
              updated_at = now()
        WHERE collaborator_id = $1
       RETURNING collaborator_id`,
      [collaboratorId],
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
 * rowsOf<{ collaborator_id: string }>([[{ collaborator_id: 'c-1' }], 1]); // [{ collaborator_id: 'c-1' }]
 * ```
 */
function rowsOf<T = unknown>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray(result[0])) {
    return result[0] as T[];
  }
  return Array.isArray(result) ? (result as T[]) : [];
}
