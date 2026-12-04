/**
 * Para qué sirve un crédito. Cada lote (`credit_lots.credit_type`) es de un solo tipo, y los saldos
 * de un perfil se cuentan por separado: un crédito biométrico no paga un documento ni al revés.
 *
 * Hasta la migración 109 los valores eran `DOCUMENT_SIGNATURE` y `BIOMETRIC_SIGNATURE`. Se
 * renombraron con `ALTER TYPE ... RENAME VALUE`, así que las filas existentes (incluido el ledger
 * inmutable) conservan su tipo sin reescribirse. Los nombres viejos sobreviven sólo en dos lugares:
 * el segmento de las claves `reserve:` del ledger (`RESERVATION_LEDGER_KEY_SEGMENT`) y como alias
 * aceptado en `metadata.creditType` de Stripe (`LEGACY_CREDIT_TYPE_ALIASES`).
 */
export enum CREDIT_TYPE_ENUM {
  /** Crear un documento para firma (SIMPLE, ADVANCED o BIOMETRIC). */
  DOCUMENT = 'DOCUMENT',
  /** Un intento de firma biométrica con Didit. */
  BIOMETRIC = 'BIOMETRIC',
}

/**
 * Nombres anteriores a la migración 109, aceptados al leer configuración externa (la metadata de
 * los productos de Stripe), para que un producto dado de alta con el nombre viejo no deje de
 * sincronizarse mientras se actualiza en el panel.
 */
export const LEGACY_CREDIT_TYPE_ALIASES: Readonly<
  Record<string, CREDIT_TYPE_ENUM>
> = {
  DOCUMENT_SIGNATURE: CREDIT_TYPE_ENUM.DOCUMENT,
  BIOMETRIC_SIGNATURE: CREDIT_TYPE_ENUM.BIOMETRIC,
};

/**
 * Convierte un tipo de crédito escrito a mano (metadata de Stripe) al enum, aceptando los nombres
 * anteriores a la migración 109.
 *
 * @param raw - Valor recibido; se ignoran mayúsculas y espacios alrededor.
 * @returns El tipo de crédito, o `null` si el valor no corresponde a ninguno.
 *
 * @example
 * ```ts
 * parseCreditType('biometric'); // CREDIT_TYPE_ENUM.BIOMETRIC
 * parseCreditType('DOCUMENT_SIGNATURE'); // CREDIT_TYPE_ENUM.DOCUMENT
 * parseCreditType('otro'); // null
 * ```
 */
export function parseCreditType(raw: string): CREDIT_TYPE_ENUM | null {
  const value = raw.trim().toUpperCase();
  if (Object.values<string>(CREDIT_TYPE_ENUM).includes(value)) {
    return value as CREDIT_TYPE_ENUM;
  }
  return LEGACY_CREDIT_TYPE_ALIASES[value] ?? null;
}
