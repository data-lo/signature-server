import {
  registerDecorator,
  ValidationArguments,
  ValidationOptions,
} from 'class-validator';

/**
 * País de los identificadores cuando no se indica: todas las fichas anteriores a la columna
 * `personal_information.country` son mexicanas.
 */
export const DEFAULT_IDENTIFIERS_COUNTRY = 'MX';

/** Qué identificador personal se valida. */
export type PersonalIdentifierKind = 'nationalId' | 'taxId';

/** Longitudes vigentes en México, las mismas que exigían los DTO antes del renombre. */
const MEXICO_RULES: Record<
  PersonalIdentifierKind,
  { min: number; max: number; message: string }
> = {
  nationalId: {
    min: 18,
    max: 18,
    message: 'La CURP (nationalId) debe tener 18 caracteres',
  },
  taxId: {
    min: 12,
    max: 13,
    message: 'El RFC (taxId) debe tener 12 o 13 caracteres',
  },
};

/**
 * Forma genérica para los demás países: de 3 a 30 caracteres, empieza con letra o número y admite
 * espacios, puntos, guiones, diagonales y `&`. Lo bastante amplia para DNI, NIF, CPF, SSN, RUT o
 * pasaportes sin rechazar identificadores válidos de otras jurisdicciones.
 */
const GENERIC_IDENTIFIER_FORMAT = /^[\p{L}\p{N}][\p{L}\p{N} .\-/&]{2,29}$/u;

const GENERIC_MESSAGES: Record<PersonalIdentifierKind, string> = {
  nationalId:
    'El identificador nacional (nationalId) debe tener de 3 a 30 letras, números, espacios, puntos, guiones o diagonales',
  taxId:
    'El identificador fiscal (taxId) debe tener de 3 a 30 letras, números, espacios, puntos, guiones o diagonales',
};

/**
 * Deja un código de país en su forma canónica (dos letras mayúsculas), o el país por omisión.
 *
 * @param country - Código capturado, o nada.
 * @returns El código en mayúsculas sin espacios; `MX` si viene vacío.
 *
 * @example
 * ```ts
 * normalizeCountry(' co '); // 'CO'
 * normalizeCountry(undefined); // 'MX'
 * ```
 */
export function normalizeCountry(country?: string | null): string {
  const normalized = country?.trim().toUpperCase();
  return normalized || DEFAULT_IDENTIFIERS_COUNTRY;
}

/**
 * Deja un identificador personal en su forma canónica: sin espacios en los extremos y en
 * mayúsculas, que es como se guarda y se consulta (la unicidad del RFC se compara así).
 *
 * @param value - Identificador capturado.
 * @returns El identificador normalizado.
 *
 * @example
 * ```ts
 * normalizePersonalIdentifier(' pelj850101abc '); // 'PELJ850101ABC'
 * ```
 */
export function normalizePersonalIdentifier(value: string): string {
  return value.trim().toUpperCase();
}

/**
 * Valida un identificador personal según el país que lo emitió.
 *
 * - **México (`MX`):** las reglas que ya aplicaban: CURP de 18 caracteres y RFC de 12 o 13.
 * - **Otros países:** la forma genérica `GENERIC_IDENTIFIER_FORMAT`; no se impone el formato de
 *   ninguna jurisdicción en particular.
 *
 * @param kind - `nationalId` o `taxId`.
 * @param value - Identificador capturado (se normaliza antes de medirlo).
 * @param country - País emisor; sin él se asume México.
 * @returns El mensaje de error, o `null` si es válido.
 *
 * @example
 * ```ts
 * validatePersonalIdentifier('taxId', 'PELJ850101ABC', 'MX'); // null
 * validatePersonalIdentifier('nationalId', '12345678-9', 'CL'); // null
 * validatePersonalIdentifier('nationalId', '12345678-9', 'MX'); // 'La CURP (nationalId) debe tener 18 caracteres'
 * ```
 */
export function validatePersonalIdentifier(
  kind: PersonalIdentifierKind,
  value: unknown,
  country?: string | null,
): string | null {
  if (typeof value !== 'string') {
    return `${kind} debe ser texto`;
  }

  const normalized = normalizePersonalIdentifier(value);

  if (normalizeCountry(country) === DEFAULT_IDENTIFIERS_COUNTRY) {
    const rule = MEXICO_RULES[kind];
    return normalized.length >= rule.min && normalized.length <= rule.max
      ? null
      : rule.message;
  }

  return GENERIC_IDENTIFIER_FORMAT.test(normalized)
    ? null
    : GENERIC_MESSAGES[kind];
}

/**
 * Decorador de `class-validator` que valida un identificador personal con las reglas del país que
 * indica otra propiedad del mismo DTO (`country` por omisión; ausente = México).
 *
 * @param kind - `nationalId` o `taxId`.
 * @param countryProperty - Propiedad del DTO con el país.
 * @param validationOptions - Opciones estándar de `class-validator`.
 * @returns El decorador de propiedad.
 *
 * @example
 * ```ts
 * class RegisterDto {
 *   @IsPersonalIdentifierForCountry('taxId')
 *   taxId: string;
 *   country?: string;
 * }
 * ```
 */
export function IsPersonalIdentifierForCountry(
  kind: PersonalIdentifierKind,
  countryProperty = 'country',
  validationOptions?: ValidationOptions,
) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'IsPersonalIdentifierForCountry',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      constraints: [kind, countryProperty],
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          const [ruleKind, countryKey] = args.constraints as [
            PersonalIdentifierKind,
            string,
          ];
          const country = (args.object as Record<string, unknown>)[countryKey];
          return (
            validatePersonalIdentifier(
              ruleKind,
              value,
              typeof country === 'string' ? country : null,
            ) === null
          );
        },
        defaultMessage(args: ValidationArguments) {
          const [ruleKind, countryKey] = args.constraints as [
            PersonalIdentifierKind,
            string,
          ];
          const country = (args.object as Record<string, unknown>)[countryKey];
          return (
            validatePersonalIdentifier(
              ruleKind,
              args.value,
              typeof country === 'string' ? country : null,
            ) ?? `${args.property} no es válido`
          );
        },
      },
    });
  };
}

/**
 * Identificador fiscal de una petición durante la transición de `rfc` a `taxId`: gana `taxId` y,
 * si no viene, se usa el campo obsoleto `rfc` que todavía mandan los clientes anteriores.
 *
 * @param input - DTO con `taxId` y, opcionalmente, el obsoleto `rfc`.
 * @returns El valor recibido, sin normalizar, o `undefined` si no vino ninguno.
 *
 * @example
 * ```ts
 * resolveTaxIdInput({ rfc: 'PELJ850101ABC' }); // 'PELJ850101ABC'
 * resolveTaxIdInput({ taxId: 'A', rfc: 'B' }); // 'A'
 * ```
 */
export function resolveTaxIdInput(input: {
  taxId?: string | null;
  rfc?: string | null;
}): string | undefined {
  return input.taxId ?? input.rfc ?? undefined;
}
