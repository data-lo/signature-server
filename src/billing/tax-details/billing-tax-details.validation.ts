import { TAX_PERSON_TYPE_ENUM } from '../enums/tax-person-type.enum';
import { InvalidBillingTaxDetailsException } from '../exceptions/billing.exceptions';
import { findSatInvoiceUsage, findSatTaxRegime } from './sat-tax-catalogs';

/** Largo máximo del nombre o razón social: el del atributo `Nombre` del receptor en CFDI 4.0. */
export const BILLING_LEGAL_NAME_MAX_LENGTH = 254;

/** RFC de persona física: cuatro letras, fecha AAMMDD y homoclave de tres. */
export const NATURAL_PERSON_TAX_ID_PATTERN = /^[A-ZÑ&]{4}\d{6}[A-Z\d]{3}$/;

/** RFC de persona moral: tres letras, fecha AAMMDD y homoclave de tres. */
export const LEGAL_PERSON_TAX_ID_PATTERN = /^[A-ZÑ&]{3}\d{6}[A-Z\d]{3}$/;

/** Código postal mexicano: cinco dígitos. Ninguno empieza por `00`. */
export const TAX_POSTAL_CODE_PATTERN = /^(?!00)\d{5}$/;

/**
 * RFC genéricos del SAT: público en general (`XAXX…`) y residente en el extranjero (`XEXX…`).
 *
 * **Se rechazan aquí y no se aceptan como un RFC más.** Una factura a RFC genérico no lleva los
 * datos del cliente —el SAT exige nombre, régimen `616`, uso `S01` y el código postal del
 * emisor—, así que guardarlos en este registro no tiene uso: un cliente que no quiere factura
 * nominativa simplemente no captura datos fiscales. Si algún día se factura a extranjeros, su
 * caso requiere además el país y el registro de identidad tributaria, que esta tabla no tiene.
 */
export const GENERIC_TAX_IDS: readonly string[] = [
  'XAXX010101000',
  'XEXX010101000',
];

/** Los datos fiscales tal como se guardan, ya recortados y en mayúsculas donde corresponde. */
export interface BillingTaxDetailsInput {
  legalName: string;
  taxId: string;
  personType: TAX_PERSON_TYPE_ENUM;
  invoiceUsageCode: string;
  taxRegimeCode: string;
  taxPostalCode: string;
}

/**
 * Copia sólo los seis campos fiscales, para que nada más del objeto recibido (un `id`, un
 * `billingProfileId`) llegue a la fila.
 *
 * @param details - Datos recibidos.
 * @returns Los campos fiscales y nada más.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * pickBillingTaxDetails({ ...dto, billingProfileId: 'ajeno' } as BillingTaxDetailsInput); // sin billingProfileId
 * ```
 */
export function pickBillingTaxDetails(
  details: BillingTaxDetailsInput,
): BillingTaxDetailsInput {
  return {
    legalName: details.legalName,
    taxId: details.taxId,
    personType: details.personType,
    invoiceUsageCode: details.invoiceUsageCode,
    taxRegimeCode: details.taxRegimeCode,
    taxPostalCode: details.taxPostalCode,
  };
}

/**
 * Indica si los seis dígitos de un RFC (AAMMDD) forman una fecha que existe.
 *
 * El RFC no dice el siglo, así que el 29 de febrero se acepta si existe en 19AA o en 20AA.
 *
 * @param yymmdd - Los seis dígitos de la fecha del RFC.
 * @returns `true` si la fecha existe en alguno de los dos siglos.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * isValidTaxIdDate('800101'); // true
 * isValidTaxIdDate('801332'); // false
 * ```
 */
export function isValidTaxIdDate(yymmdd: string): boolean {
  const year = Number(yymmdd.slice(0, 2));
  const month = Number(yymmdd.slice(2, 4));
  const day = Number(yymmdd.slice(4, 6));

  return [1900, 2000].some((century) => {
    const date = new Date(Date.UTC(century + year, month - 1, day));
    return (
      date.getUTCFullYear() === century + year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    );
  });
}

/**
 * Busca el problema de formato de un RFC para el tipo de persona declarado.
 *
 * Sólo comprueba la forma: letras, largo, fecha existente y homoclave. **No confirma que el RFC
 * esté inscrito ante el SAT** ni verifica el dígito de la homoclave; eso lo detecta el PAC al
 * timbrar.
 *
 * @param taxId - RFC ya normalizado (sin espacios, en mayúsculas).
 * @param personType - Tipo de persona declarado.
 * @returns El mensaje del problema, o `null` si el RFC tiene el formato correcto.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * findTaxIdViolation('ABC800101AB1', TAX_PERSON_TYPE_ENUM.LEGAL_PERSON); // null
 * findTaxIdViolation('ABC800101AB1', TAX_PERSON_TYPE_ENUM.NATURAL_PERSON);
 * // 'El RFC de una persona física debe tener 13 caracteres: 4 letras, la fecha AAMMDD y la homoclave.'
 * ```
 */
export function findTaxIdViolation(
  taxId: string,
  personType: TAX_PERSON_TYPE_ENUM,
): string | null {
  if (GENERIC_TAX_IDS.includes(taxId)) {
    return 'No se aceptan RFC genéricos; captura el RFC del receptor de la factura.';
  }

  const isNatural = personType === TAX_PERSON_TYPE_ENUM.NATURAL_PERSON;
  const pattern = isNatural
    ? NATURAL_PERSON_TAX_ID_PATTERN
    : LEGAL_PERSON_TAX_ID_PATTERN;

  if (!pattern.test(taxId)) {
    return isNatural
      ? 'El RFC de una persona física debe tener 13 caracteres: 4 letras, la fecha AAMMDD y la homoclave.'
      : 'El RFC de una persona moral debe tener 12 caracteres: 3 letras, la fecha AAMMDD y la homoclave.';
  }

  const dateStart = isNatural ? 4 : 3;
  if (!isValidTaxIdDate(taxId.slice(dateStart, dateStart + 6))) {
    return 'La fecha contenida en el RFC no es válida.';
  }

  return null;
}

/**
 * Busca el PRIMER problema de un juego de datos fiscales, en el orden en que conviene contarlo:
 * nombre, RFC, código postal, régimen y, al final, la combinación con el uso de CFDI.
 *
 * Una sola causa por respuesta: un régimen inexistente haría fallar también la combinación con
 * el uso, y reportar las dos confunde sobre cuál hay que corregir.
 *
 * @param input - Datos fiscales ya normalizados.
 * @returns El mensaje del problema, o `null` si los datos son válidos.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * findBillingTaxDetailsViolation({
 *   legalName: 'ACME SA DE CV',
 *   taxId: 'ACM800101AB1',
 *   personType: TAX_PERSON_TYPE_ENUM.LEGAL_PERSON,
 *   invoiceUsageCode: 'D01',
 *   taxRegimeCode: '601',
 *   taxPostalCode: '06600',
 * });
 * // 'El uso de CFDI D01 no aplica a personas morales.'
 * ```
 */
export function findBillingTaxDetailsViolation(
  input: BillingTaxDetailsInput,
): string | null {
  if (!input.legalName) {
    return 'El nombre o razón social es obligatorio.';
  }
  if (input.legalName.length > BILLING_LEGAL_NAME_MAX_LENGTH) {
    return `El nombre o razón social admite como máximo ${BILLING_LEGAL_NAME_MAX_LENGTH} caracteres.`;
  }

  const taxIdViolation = findTaxIdViolation(input.taxId, input.personType);
  if (taxIdViolation) {
    return taxIdViolation;
  }

  if (!TAX_POSTAL_CODE_PATTERN.test(input.taxPostalCode)) {
    return 'El código postal fiscal debe tener cinco dígitos.';
  }

  const personLabel =
    input.personType === TAX_PERSON_TYPE_ENUM.NATURAL_PERSON
      ? 'personas físicas'
      : 'personas morales';

  const regime = findSatTaxRegime(input.taxRegimeCode);
  if (!regime) {
    return `El régimen fiscal ${input.taxRegimeCode} no existe en el catálogo del SAT.`;
  }
  if (!regime.personTypes.includes(input.personType)) {
    return `El régimen fiscal ${regime.code} no aplica a ${personLabel}.`;
  }

  const usage = findSatInvoiceUsage(input.invoiceUsageCode);
  if (!usage) {
    return `El uso de CFDI ${input.invoiceUsageCode} no existe en el catálogo aplicable.`;
  }
  if (!usage.personTypes.includes(input.personType)) {
    return `El uso de CFDI ${usage.code} no aplica a ${personLabel}.`;
  }
  if (!usage.taxRegimeCodes.includes(regime.code)) {
    return `El uso de CFDI ${usage.code} no está permitido para el régimen fiscal ${regime.code}.`;
  }

  return null;
}

/**
 * Exige que los datos fiscales sean válidos antes de guardarlos.
 *
 * Es la puerta del dominio y no sólo del DTO: cualquier camino que escriba en
 * `billing_tax_details` pasa por aquí, venga o no de HTTP.
 *
 * @param input - Datos fiscales ya normalizados.
 * @returns Nada.
 * @throws {InvalidBillingTaxDetailsException} (400) Con el primer problema encontrado.
 *
 * @example
 * ```ts
 * assertValidBillingTaxDetails(input); // lanza si el RFC no corresponde al tipo de persona
 * ```
 */
export function assertValidBillingTaxDetails(
  input: BillingTaxDetailsInput,
): void {
  const violation = findBillingTaxDetailsViolation(input);
  if (violation) {
    throw new InvalidBillingTaxDetailsException(violation);
  }
}
