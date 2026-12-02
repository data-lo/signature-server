import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Valores efectivos del proceso de recordatorios de configuración de firma. */
export interface SigningSetupRemindersSettings {
  /** `SIGNING_SETUP_REMINDERS_ENABLED`: si el proceso programado envía recordatorios. */
  enabled: boolean;
  /** `SIGNING_SETUP_REMINDERS_BATCH_SIZE`: recordatorios como máximo por pasada. */
  batchSize: number;
}

/** Valores por omisión, los mismos que `.env.example`. */
export const DEFAULT_SIGNING_SETUP_REMINDERS_SETTINGS: SigningSetupRemindersSettings =
  {
    enabled: false,
    batchSize: 50,
  };

/**
 * Lee y valida la configuración de los recordatorios de configuración de firma.
 *
 * Desactivado por omisión: al activarlo por primera vez, todos los usuarios con la configuración
 * pendiente desde hace 48 horas o más son elegibles a la vez, y `batchSize` es lo que limita
 * cuántos correos salen por pasada. Un valor inválido detiene el arranque en vez de caer a un valor
 * por omisión.
 *
 * @param read - Lector de variables (normalmente `ConfigService.get`).
 * @returns La configuración validada.
 *
 * @throws {Error} Si `SIGNING_SETUP_REMINDERS_ENABLED` no es `true`/`false` o
 *   `SIGNING_SETUP_REMINDERS_BATCH_SIZE` no es un entero positivo.
 *
 * @example
 * ```ts
 * parseSigningSetupRemindersSettings((key) => process.env[key]); // { enabled: false, batchSize: 50 }
 * ```
 */
export function parseSigningSetupRemindersSettings(
  read: (key: string) => string | undefined,
): SigningSetupRemindersSettings {
  return {
    enabled: parseBoolean(
      'SIGNING_SETUP_REMINDERS_ENABLED',
      read('SIGNING_SETUP_REMINDERS_ENABLED'),
      DEFAULT_SIGNING_SETUP_REMINDERS_SETTINGS.enabled,
    ),
    batchSize: parsePositiveInteger(
      'SIGNING_SETUP_REMINDERS_BATCH_SIZE',
      read('SIGNING_SETUP_REMINDERS_BATCH_SIZE'),
      DEFAULT_SIGNING_SETUP_REMINDERS_SETTINGS.batchSize,
    ),
  };
}

/**
 * Configuración de los recordatorios como provider de Nest, validada al construirse (al arrancar).
 */
@Injectable()
export class SigningSetupRemindersConfig {
  readonly settings: SigningSetupRemindersSettings;

  constructor(configService: ConfigService) {
    this.settings = parseSigningSetupRemindersSettings((key) =>
      configService.get<string>(key),
    );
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
 * parsePositiveInteger('SIGNING_SETUP_REMINDERS_BATCH_SIZE', '20', 50); // 20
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
 * parseBoolean('SIGNING_SETUP_REMINDERS_ENABLED', 'TRUE', false); // true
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
