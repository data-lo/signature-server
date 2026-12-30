import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

import { EVENT_TYPE_ENUM } from 'src/event/enums/event-type.enum';

import { alertUncertainDelivery } from './reminder-delivery';
import { ReminderScheduleService } from './reminder-schedule.service';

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

/**
 * Estado del evento de outbox que corresponde al token de una reserva vencida:
 * - `PENDING`: el evento existe y no se ha publicado (Kafka caído). Hay que esperarlo.
 * - `PUBLISHED`: se publicó y nadie lo reclamó (el reclamo cambia el token). Ningún correo salió.
 * - `NONE`: no hay evento con ese token, así que es el token propio de un consumidor que reclamó
 *   y no registró el resultado (se cayó durante o después del envío). Resultado incierto.
 */
export type ExpiredReservationEventState = 'PENDING' | 'PUBLISHED' | 'NONE';

/** Reserva vencida, bloqueada por la transacción que la leyó, con el estado de su evento. */
export interface ExpiredReservation extends ReminderReservation {
  eventState: ExpiredReservationEventState;
}

/** Resultado de una recuperación de reservas vencidas. */
export interface StaleReservationRecovery {
  /** Reservas vencidas encontradas (y bloqueadas) en esta pasada. */
  found: number;
  /** Evento publicado sin reclamar: reserva liberada, vuelve a quedar vencida. */
  released: number;
  /** Evento aún sin publicar: se deja, lo reclamará el consumidor cuando llegue. */
  pendingEvent: number;
  /** Consumidor que reclamó sin registrar resultado: aplazada y alertada. */
  uncertain: number;
}

/** Fila de `reminder_schedules` tal como la devuelve el SQL crudo. */
interface ReminderRow {
  collaborator_id: string;
  next_attempt_at?: Date;
  lease_token?: string;
  lease_expires_at?: Date;
  event_state?: ExpiredReservationEventState;
}

/**
 * Condición de "disponible": sin reserva. Una reserva VENCIDA no cuenta como disponible: puede
 * tener un evento sin publicar o un envío de resultado incierto, y re-reservarla a ciegas podría
 * duplicar el correo. Esas las revisa `recoverStaleReservations`, que decide si se liberan.
 */
const AVAILABLE_SQL = `lease_token IS NULL`;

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
 *
 * Las reservas que vencen sin resultado (`lease_expires_at < now()`) no vuelven solas a la cola:
 * `recoverStaleReservations` las revisa al inicio de cada pasada, mirando antes el evento de su
 * token, y sólo libera las que seguro no enviaron nada.
 */
@Injectable()
export class ReminderClaimsService {
  private readonly logger = new Logger(ReminderClaimsService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly schedules: ReminderScheduleService,
  ) {}

  /**
   * Consulta los recordatorios vencidos (`next_attempt_at <= now()`) y disponibles (sin reserva),
   * los más atrasados primero, y los bloquea con `FOR UPDATE SKIP LOCKED`.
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
   * Vuelve a exigir que la fila esté sin reserva: si alguien la reservó entre la lectura y este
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
   * `reservation`. Si otro (un consumidor que la reclamó, otra pasada) ya la cambió, no se toca.
   * La fila queda disponible con su `next_attempt_at`, sin contar envío ni fallo.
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
   * Consulta las reservas vencidas (`lease_expires_at < now()`) de programaciones activas, las más
   * antiguas primero, las bloquea con `FOR UPDATE SKIP LOCKED` y trae el estado del evento de
   * outbox de su token (`PENDING`, `PUBLISHED` o `NONE`; ver `ExpiredReservationEventState`).
   *
   * El evento se busca por `metadata ->> 'leaseToken'` y `'collaboratorId'`, sin índice: la
   * consulta corre sólo para las reservas vencidas del lote, que en operación normal son pocas.
   *
   * @param manager - `EntityManager` de la transacción de la recuperación.
   * @param limit - Máximo de filas.
   * @returns Las reservas vencidas; vacío si no hay ninguna.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * const expired = await claims.findExpiredReservations(manager, 100);
   * ```
   */
  async findExpiredReservations(
    manager: EntityManager,
    limit: number,
  ): Promise<ExpiredReservation[]> {
    const result: unknown = await manager.query(
      `SELECT r.collaborator_id, r.lease_token, r.lease_expires_at, ev.event_state
         FROM reminder_schedules r
         CROSS JOIN LATERAL (
           SELECT CASE
                    WHEN count(*) = 0 THEN 'NONE'
                    WHEN bool_or(e.published_at IS NULL) THEN 'PENDING'
                    ELSE 'PUBLISHED'
                  END AS event_state
             FROM events e
            WHERE e.event_type = $1
              AND e.metadata ->> 'collaboratorId' = r.collaborator_id::text
              AND e.metadata ->> 'leaseToken' = r.lease_token::text
         ) ev
        WHERE r.next_attempt_at IS NOT NULL
          AND r.lease_token IS NOT NULL
          AND r.lease_expires_at < now()
        ORDER BY r.lease_expires_at, r.collaborator_id
        LIMIT $2
        FOR UPDATE OF r SKIP LOCKED`,
      [EVENT_TYPE_ENUM.SIGNATURE_REMINDER, limit],
    );
    return rowsOf<ReminderRow>(result).map((row) => ({
      collaboratorId: row.collaborator_id,
      leaseToken: row.lease_token as string,
      leaseExpiresAt: new Date(row.lease_expires_at as Date),
      eventState: row.event_state as ExpiredReservationEventState,
    }));
  }

  /**
   * Recupera las reservas abandonadas, decidiendo cada una por el evento de su token:
   *
   * | Evento del token | Qué pasó                                   | Acción                        |
   * | ---------------- | ------------------------------------------ | ----------------------------- |
   * | `PENDING`        | Kafka no lo ha publicado                    | Nada: lo reclamará al llegar  |
   * | `PUBLISHED`      | Nadie lo reclamó; ningún correo salió        | `releaseLease`: vuelve a la cola |
   * | `NONE`           | Un consumidor reclamó y no registró resultado | `deferReminder` + alerta      |
   *
   * En el caso `NONE` el correo pudo haber salido (el consumidor se cayó tras el envío, o falló al
   * registrar el éxito): se aplaza un intervalo completo en vez de reenviar ya, y se registra la
   * alerta `signature_reminders.uncertain_delivery` para conciliarlo. Un evento `PUBLISHED` que
   * aún llegue tarde ya no reclama nada: su token dejó de estar en la fila.
   *
   * @param manager - `EntityManager` de la transacción de la recuperación; el bloqueo de las filas
   *   dura lo que ella, así que dos instancias no recuperan la misma reserva.
   * @param limit - Máximo de reservas a revisar.
   * @returns Cuántas se encontraron y qué se hizo con ellas.
   *
   * @throws {QueryFailedError} Si falla la base; la transacción del llamador revierte.
   *
   * @example
   * ```ts
   * const recovery = await dataSource.transaction((manager) =>
   *   claims.recoverStaleReservations(manager, 100),
   * );
   * ```
   */
  async recoverStaleReservations(
    manager: EntityManager,
    limit: number,
  ): Promise<StaleReservationRecovery> {
    const recovery: StaleReservationRecovery = {
      found: 0,
      released: 0,
      pendingEvent: 0,
      uncertain: 0,
    };
    const expired = await this.findExpiredReservations(manager, limit);
    recovery.found = expired.length;

    for (const reservation of expired) {
      if (reservation.eventState === 'PENDING') {
        recovery.pendingEvent++;
      } else if (reservation.eventState === 'PUBLISHED') {
        if (await this.releaseLease(reservation, manager)) recovery.released++;
      } else if (
        await this.schedules.deferReminder(reservation, undefined, manager)
      ) {
        recovery.uncertain++;
        alertUncertainDelivery(this.logger, {
          collaboratorId: reservation.collaboratorId,
          source: 'stale_reservation',
          reason: 'lease_expired_without_result',
        });
      }
    }
    return recovery;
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
