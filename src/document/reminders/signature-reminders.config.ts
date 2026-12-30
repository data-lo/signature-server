import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Valores efectivos del proceso de recordatorios de firma de documentos. */
export interface SignatureRemindersSettings {
  /** `DOCUMENT_SIGNATURE_REMINDERS_ENABLED`: si el proceso programado procesa recordatorios. */
  enabled: boolean;
  /** `DOCUMENT_SIGNATURE_REMINDERS_BATCH_SIZE`: recordatorios como máximo por pasada e instancia. */
  batchSize: number;
  /** `DOCUMENT_SIGNATURE_REMINDERS_INTERVAL_HOURS`: horas entre dos recordatorios enviados. */
  intervalHours: number;
  /** `DOCUMENT_SIGNATURE_REMINDERS_LEASE_MINUTES`: duración de la reserva de un recordatorio. */
  leaseMinutes: number;
  /** `DOCUMENT_SIGNATURE_REMINDERS_RETRY_MINUTES`: espera antes de reintentar un envío fallido. */
  retryMinutes: number;
}

/** Valores por omisión, los mismos que `.env.example`. */
export const DEFAULT_SIGNATURE_REMINDERS_SETTINGS: Readonly<SignatureRemindersSettings> =
  Object.freeze({
    enabled: false,
    batchSize: 100,
    intervalHours: 24,
    leaseMinutes: 15,
    retryMinutes: 60,
  });

/**
 * Lee y valida la configuración de los recordatorios de firma.
 *
 * Desactivado por omisión. Un valor inválido detiene el arranque en vez de caer a un valor por
 * omisión: un `BATCH_SIZE=abc` no debe convertirse en silencio en 100.
 *
 * @param read - Lector de variables (normalmente `ConfigService.get`).
 * @returns La configuración validada.
 *
 * @throws {Error} Si `DOCUMENT_SIGNATURE_REMINDERS_ENABLED` no es `true`/`false` o alguna de las
 *   numéricas no es un entero positivo.
 *
 * @example
 * ```ts
 * parseSignatureRemindersSettings((key) => process.env[key]);
 * // { enabled: false, batchSize: 100, intervalHours: 24, leaseMinutes: 15, retryMinutes: 60 }
 * ```
 */
export function parseSignatureRemindersSettings(
  read: (key: string) => string | undefined,
): SignatureRemindersSettings {
  const defaults = DEFAULT_SIGNATURE_REMINDERS_SETTINGS;
  const integer = (suffix: string, fallback: number) => {
    const name = `DOCUMENT_SIGNATURE_REMINDERS_${suffix}`;
    return parsePositiveInteger(name, read(name), fallback);
  };

  return {
    enabled: parseBoolean(
      'DOCUMENT_SIGNATURE_REMINDERS_ENABLED',
      read('DOCUMENT_SIGNATURE_REMINDERS_ENABLED'),
      defaults.enabled,
    ),
    batchSize: integer('BATCH_SIZE', defaults.batchSize),
    intervalHours: integer('INTERVAL_HOURS', defaults.intervalHours),
    leaseMinutes: integer('LEASE_MINUTES', defaults.leaseMinutes),
    retryMinutes: integer('RETRY_MINUTES', defaults.retryMinutes),
  };
}

/**
 * Configuración de los recordatorios de firma como provider de Nest, validada al construirse (al
 * arrancar).
 */
@Injectable()
export class SignatureRemindersConfig {
  private readonly settings: Readonly<SignatureRemindersSettings>;

  constructor(configService: ConfigService) {
    this.settings = Object.freeze(
      parseSignatureRemindersSettings((key) => configService.get<string>(key)),
    );
  }

  /**
   * Obtiene la configuración validada de los recordatorios.
   *
   * @returns La configuración, inmutable.
   *
   * @throws Nada: la validación ya ocurrió en el constructor.
   *
   * @example
   * ```ts
   * const { batchSize, leaseMinutes } = config.getSettings();
   * ```
   */
  getSettings(): Readonly<SignatureRemindersSettings> {
    return this.settings;
  }

  /**
   * Determina si el procesamiento automático está habilitado.
   *
   * @returns `true` si `DOCUMENT_SIGNATURE_REMINDERS_ENABLED=true`.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * if (!config.isEnabled()) return;
   * ```
   */
  isEnabled(): boolean {
    return this.settings.enabled;
  }
}

/**
 * Entero positivo de una variable de entorno.
 *
 * @param name - Nombre de la variable, para el mensaje.
 * @param raw - Valor crudo.
 * @param fallback - Valor si no está definida o está vacía.
 * @returns El entero.
 *
 * @throws {Error} Si no es un entero mayor que cero.
 *
 * @example
 * ```ts
 * parsePositiveInteger('DOCUMENT_SIGNATURE_REMINDERS_BATCH_SIZE', '20', 100); // 20
 * ```
 */
function parsePositiveInteger(
  name: string,
  raw: string | undefined,
  fallback: number,
): number {
  const value = raw?.trim();
  if (!value) return fallback;
  if (!/^\d+$/.test(value) || Number(value) <= 0) {
    throw new Error(`${name} debe ser un entero positivo (recibido «${raw}»).`);
  }
  return Number(value);
}

/**
 * Booleano de una variable de entorno.
 *
 * @param name - Nombre de la variable, para el mensaje.
 * @param raw - Valor crudo.
 * @param fallback - Valor si no está definida o está vacía.
 * @returns El booleano.
 *
 * @throws {Error} Si no es `true` ni `false`.
 *
 * @example
 * ```ts
 * parseBoolean('DOCUMENT_SIGNATURE_REMINDERS_ENABLED', 'TRUE', false); // true
 * ```
 */
function parseBoolean(
  name: string,
  raw: string | undefined,
  fallback: boolean,
): boolean {
  const value = raw?.trim().toLowerCase();
  if (!value) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${name} debe ser true o false (recibido «${raw}»).`);
}
