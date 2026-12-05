import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { USER_LIFECYCLE_STATUS_ENUM } from 'src/user/enums/user-lifecycle-status.enum';

import {
  SIGNING_SETUP_REMINDER_INTERVAL_HOURS,
  SIGNING_SETUP_REMINDER_MAX_SENDS,
  SIGNING_SETUP_REMINDER_STATUSES,
} from './signing-setup-reminder.policy';

/** Duración del reclamo de un recordatorio: de sobra para un envío por SendGrid. */
export const SIGNING_SETUP_REMINDER_LEASE_SECONDS = 300;

/** Espera mínima antes de reintentar un envío fallido. */
export const SIGNING_SETUP_REMINDER_RETRY_DELAY_SECONDS = 60 * 60;

/** Un recordatorio reclamado por esta instancia. */
export interface ClaimedSigningSetupReminder {
  userId: string;
  /** Token del reclamo: sólo con él se registra el resultado. */
  leaseToken: string;
}

/** Fila que devuelve el `UPDATE … RETURNING` del reclamo. */
interface ClaimedRow {
  user_id: string;
  lease_token: string;
}

/**
 * `isSigningSetupReminderEligible` en SQL, sobre el alias `u` de `users`. `$1` son los estados de
 * la credencial que se recuerdan (`text[]`) y `$2` el ciclo de vida `ACTIVE`.
 */
const ELIGIBLE_USER_SQL = `
      u.is_active = true
  AND u.is_deleted = false
  AND u.is_email_verified = true
  AND u.lifecycle_status::text = $2
  AND u.signing_credential_status::text = ANY($1::text[])`;

/**
 * Acceso concurrente a `signing_setup_reminders`: alta de filas, reclamo y registro del resultado.
 *
 * El reclamo es lo que evita el doble envío con varias instancias: una fila se toma con
 * `FOR UPDATE SKIP LOCKED` y se marca con un `lease_token` nuevo y `lease_expires_at`; otra
 * instancia la salta mientras está bloqueada y, tras el commit, la descarta por el lease vigente.
 * El resultado (`markSent`, `markFailed`, `release`) sólo se escribe si el token sigue siendo el
 * del reclamo: si el lease venció y otra instancia la tomó, no se pisa su trabajo.
 *
 * **Tope de tres recordatorios por persona** (`SIGNING_SETUP_REMINDER_MAX_SENDS`). `sent_count`
 * cuenta sólo los envíos exitosos, incluido el primero. Se aplica dos veces: `claimNext` no reclama
 * filas que ya llegaron al tope, y `markSent` no suma si la fila ya está en él. Como sólo quien
 * tiene el reclamo vigente puede sumar, y el reclamo es de una sola instancia a la vez, el
 * contador no pasa de tres aunque el proceso corra en varias instancias.
 *
 * Si la instancia muere —o tarda más que el lease— entre el envío y `markSent`, el lease vence y
 * el recordatorio se reenvía: la garantía es "al menos una vez", con un duplicado posible sólo en
 * ese caso. El contador sigue sin pasar de tres (el `markSent` tardío no escribe), pero ese envío
 * duplicado no queda contado.
 */
@Injectable()
export class SigningSetupReminderClaimsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * Crea la fila de los usuarios elegibles que ya cumplieron 48 horas desde el alta y todavía no
   * tienen una. Idempotente (`ON CONFLICT DO NOTHING`): dos instancias a la vez no chocan.
   *
   * @returns Cuántas filas se crearon.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await claims.createMissingReminders(); // 3
   * ```
   */
  async createMissingReminders(): Promise<number> {
    const result: unknown = await this.dataSource.query(
      `INSERT INTO signing_setup_reminders (user_id)
       SELECT u.id
         FROM users u
        WHERE ${ELIGIBLE_USER_SQL}
          AND u.created_at <= now() - make_interval(hours => $3)
          AND NOT EXISTS (
                SELECT 1 FROM signing_setup_reminders r WHERE r.user_id = u.id
              )
       ON CONFLICT (user_id) DO NOTHING
       RETURNING user_id`,
      [...this.eligibilityParameters(), SIGNING_SETUP_REMINDER_INTERVAL_HOURS],
    );
    return rowsOf<{ user_id: string }>(result).length;
  }

  /**
   * Reclama el siguiente recordatorio que toca enviar: usuario todavía elegible, con menos de tres
   * recordatorios exitosos, al menos 48 horas desde el último envío exitoso (o desde el alta, si no
   * hubo ninguno), sin espera de reintento pendiente y sin reclamo vigente. Primero los que llevan
   * más tiempo esperando.
   *
   * @returns El recordatorio reclamado, o `null` si no queda ninguno.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * const claimed = await claims.claimNext(); // { userId: 'user-1', leaseToken: '…' }
   * ```
   */
  async claimNext(): Promise<ClaimedSigningSetupReminder | null> {
    const result: unknown = await this.dataSource.query(
      `WITH due AS (
         SELECT r.user_id
           FROM signing_setup_reminders r
           JOIN users u ON u.id = r.user_id
          WHERE ${ELIGIBLE_USER_SQL}
            AND r.sent_count < $5
            AND COALESCE(r.last_sent_at, u.created_at) <= now() - make_interval(hours => $3)
            AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= now())
            AND (r.lease_expires_at IS NULL OR r.lease_expires_at < now())
          ORDER BY COALESCE(r.last_sent_at, u.created_at), r.user_id
          LIMIT 1
          FOR UPDATE OF r SKIP LOCKED
       )
       UPDATE signing_setup_reminders AS reminder
          SET lease_token = gen_random_uuid(),
              lease_expires_at = now() + make_interval(secs => $4),
              updated_at = now()
         FROM due
        WHERE reminder.user_id = due.user_id
       RETURNING reminder.user_id, reminder.lease_token`,
      [
        ...this.eligibilityParameters(),
        SIGNING_SETUP_REMINDER_INTERVAL_HOURS,
        SIGNING_SETUP_REMINDER_LEASE_SECONDS,
        SIGNING_SETUP_REMINDER_MAX_SENDS,
      ],
    );

    const [row] = rowsOf<ClaimedRow>(result);
    return row ? { userId: row.user_id, leaseToken: row.lease_token } : null;
  }

  /**
   * Registra un envío exitoso: guarda su fecha y hora, suma uno a `sent_count`, borra los fallos
   * acumulados y libera el reclamo.
   *
   * Sólo escribe si la fila no llegó ya al tope de tres: `claimNext` no la habría reclamado, pero
   * la condición queda aquí también para que el contador no pueda pasarse por ningún camino.
   *
   * @param claimed - Recordatorio reclamado.
   * @returns `false` si el reclamo ya no era de esta instancia o la fila ya estaba en el tope (no
   *   se escribió nada).
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await claims.markSent(claimed);
   * ```
   */
  async markSent(claimed: ClaimedSigningSetupReminder): Promise<boolean> {
    return this.updateClaimed(
      claimed,
      `last_sent_at = now(),
       sent_count = sent_count + 1,
       failure_count = 0,
       next_attempt_at = NULL`,
      `sent_count < ${SIGNING_SETUP_REMINDER_MAX_SENDS}`,
    );
  }

  /**
   * Registra un envío fallido SIN tocar `last_sent_at` ni `sent_count`: suma el fallo y programa el
   * reintento para dentro de una hora. Un fallo no consume ninguno de los tres recordatorios.
   * Libera el reclamo.
   *
   * @param claimed - Recordatorio reclamado.
   * @returns `false` si el reclamo ya no era de esta instancia (no se escribió nada).
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await claims.markFailed(claimed);
   * ```
   */
  async markFailed(claimed: ClaimedSigningSetupReminder): Promise<boolean> {
    return this.updateClaimed(
      claimed,
      `failure_count = failure_count + 1,
       last_failed_at = now(),
       next_attempt_at = now() + make_interval(secs => ${SIGNING_SETUP_REMINDER_RETRY_DELAY_SECONDS})`,
    );
  }

  /**
   * Libera el reclamo sin registrar envío ni fallo: el usuario dejó de ser elegible entre el
   * reclamo y el envío.
   *
   * @param claimed - Recordatorio reclamado.
   * @returns `false` si el reclamo ya no era de esta instancia.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await claims.release(claimed);
   * ```
   */
  async release(claimed: ClaimedSigningSetupReminder): Promise<boolean> {
    return this.updateClaimed(claimed, '');
  }

  /**
   * Aplica `assignments` y libera el reclamo, sólo si el token sigue siendo el del reclamo.
   *
   * @param claimed - Recordatorio reclamado.
   * @param assignments - Asignaciones SQL adicionales (constantes, sin datos del usuario).
   * @param condition - Condición SQL adicional del `WHERE` (constante, sin datos del usuario).
   * @returns `true` si se actualizó la fila.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await this.updateClaimed(claimed, 'sent_count = sent_count + 1');
   * ```
   */
  private async updateClaimed(
    claimed: ClaimedSigningSetupReminder,
    assignments: string,
    condition?: string,
  ): Promise<boolean> {
    const result: unknown = await this.dataSource.query(
      `UPDATE signing_setup_reminders
          SET ${assignments ? `${assignments},` : ''}
              lease_token = NULL,
              lease_expires_at = NULL,
              updated_at = now()
        WHERE user_id = $1
          AND lease_token = $2
          ${condition ? `AND ${condition}` : ''}
       RETURNING user_id`,
      [claimed.userId, claimed.leaseToken],
    );
    return rowsOf(result).length > 0;
  }

  /**
   * Parámetros de `ELIGIBLE_USER_SQL`.
   *
   * @returns Los estados que se recuerdan y el ciclo de vida `ACTIVE`.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * this.eligibilityParameters(); // [['IDENTITY_VERIFICATION_REQUIRED', …], 'ACTIVE']
   * ```
   */
  private eligibilityParameters(): [string[], string] {
    return [
      [...SIGNING_SETUP_REMINDER_STATUSES],
      USER_LIFECYCLE_STATUS_ENUM.ACTIVE,
    ];
  }
}

/**
 * Filas de un `query()` de TypeORM en Postgres: un `UPDATE`/`INSERT … RETURNING` devuelve
 * `[filas, conteo]`; un `SELECT`, las filas.
 *
 * @param result - Lo que devolvió `query()`.
 * @returns Las filas.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * rowsOf<{ user_id: string }>([[{ user_id: 'u-1' }], 1]); // [{ user_id: 'u-1' }]
 * ```
 */
function rowsOf<T = unknown>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray(result[0]))
    return result[0] as T[];
  return Array.isArray(result) ? (result as T[]) : [];
}
