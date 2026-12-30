import { HttpException, Logger } from '@nestjs/common';

/** Nombre del evento de log con el que se alerta un resultado de envío incierto. */
export const UNCERTAIN_DELIVERY_ALERT =
  'signature_reminders.uncertain_delivery';

/**
 * Qué se sabe de un envío que falló:
 * - `CONFIRMED`: el correo no salió (SendGrid respondió con un error, no hubo conexión, o el
 *   fallo ocurrió antes de llamar a SendGrid). Se puede reintentar sin duplicar.
 * - `UNCERTAIN`: la petición pudo llegar y aceptarse (tiempo agotado, conexión cortada, error
 *   desconocido). Reintentar enseguida podría duplicar el correo.
 */
export type DeliveryCertainty = 'CONFIRMED' | 'UNCERTAIN';

/** Dónde se detectó el resultado incierto. */
export type UncertainDeliverySource = 'consumer' | 'stale_reservation';

/** Datos de la alerta: sólo identificadores, nunca el correo. */
export interface UncertainDeliveryAlert {
  collaboratorId: string;
  documentId?: string;
  eventId?: string;
  source: UncertainDeliverySource;
  /** Causa resumida (código de red, nombre del error). */
  reason: string;
}

/**
 * Códigos de red que garantizan que la petición nunca llegó a SendGrid: no se resolvió el host o
 * la conexión fue rechazada antes de enviar un byte.
 */
const NOT_SENT_NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

/** Profundidad máxima al recorrer la cadena de `cause`. */
const MAX_CAUSE_DEPTH = 5;

/**
 * Error del envío de un recordatorio, con lo que se sabe de su resultado.
 */
export class ReminderDeliveryError extends Error {
  /**
   * @param certainty - Si el correo seguro no salió (`CONFIRMED`) o pudo salir (`UNCERTAIN`).
   * @param reason - Causa resumida para el log, sin datos personales.
   * @param cause - Error original.
   *
   * @example
   * ```ts
   * throw new ReminderDeliveryError('UNCERTAIN', 'ETIMEDOUT', error);
   * ```
   */
  constructor(
    readonly certainty: DeliveryCertainty,
    readonly reason: string,
    cause?: unknown,
  ) {
    super(`Envío de recordatorio fallido (${certainty}): ${reason}`, {
      cause,
    });
    this.name = 'ReminderDeliveryError';
  }
}

/**
 * Clasifica un error de `EmailService.sendEmail` recorriendo su cadena de `cause` hasta el error
 * de SendGrid.
 *
 * - SendGrid respondió (`response` o `code` numérico HTTP): `CONFIRMED`; SendGrid no acepta un
 *   correo y luego responde con error.
 * - Error de red previo a la conexión (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`): `CONFIRMED`.
 * - Cualquier otra cosa (tiempo agotado, `ECONNRESET`, error sin forma conocida): `UNCERTAIN`.
 *
 * @param error - Lo que lanzó el envío.
 * @returns La certeza del fallo y una causa resumida para el log.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * classifyEmailError(new InternalServerErrorException('x', { cause: { code: 400, response: {} } }));
 * // { certainty: 'CONFIRMED', reason: 'HTTP 400' }
 * ```
 */
export function classifyEmailError(error: unknown): {
  certainty: DeliveryCertainty;
  reason: string;
} {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current; depth++) {
    if (current instanceof HttpException) {
      // El envoltorio de `EmailService` (500 propio, no de SendGrid): se mira su causa.
      current = current.cause;
      continue;
    }
    if (typeof current === 'object') {
      const candidate = current as {
        code?: unknown;
        response?: { status?: unknown; statusCode?: unknown };
        cause?: unknown;
      };
      const status =
        typeof candidate.code === 'number'
          ? candidate.code
          : (candidate.response?.statusCode ?? candidate.response?.status);
      if (typeof status === 'number' && status >= 100 && status < 600) {
        return { certainty: 'CONFIRMED', reason: `HTTP ${status}` };
      }
      if (
        typeof candidate.code === 'string' &&
        NOT_SENT_NETWORK_CODES.has(candidate.code)
      ) {
        return { certainty: 'CONFIRMED', reason: candidate.code };
      }
      if (typeof candidate.code === 'string') {
        return { certainty: 'UNCERTAIN', reason: candidate.code };
      }
      current = candidate.cause;
    } else {
      break;
    }
  }
  const name = error instanceof Error ? error.name : typeof error;
  return { certainty: 'UNCERTAIN', reason: name };
}

/**
 * Registra la alerta de un resultado de envío incierto: un `warn` con un JSON de evento fijo
 * (`UNCERTAIN_DELIVERY_ALERT`) para que el agregador de logs lo filtre y avise.
 *
 * @param logger - Logger de quien detecta el caso.
 * @param alert - Identificadores y causa.
 * @returns Nada.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * alertUncertainDelivery(this.logger, { collaboratorId, source: 'consumer', reason: 'ETIMEDOUT' });
 * ```
 */
export function alertUncertainDelivery(
  logger: Logger,
  alert: UncertainDeliveryAlert,
): void {
  logger.warn(JSON.stringify({ event: UNCERTAIN_DELIVERY_ALERT, ...alert }));
}
