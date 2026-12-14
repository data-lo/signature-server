import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { normalizeTaxId } from 'src/document/utils/tax-id.util';
import { TAX_PERSON_TYPE_ENUM } from '../../enums/tax-person-type.enum';
import { BILLING_LEGAL_NAME_MAX_LENGTH } from '../billing-tax-details.validation';

/**
 * Recorta los espacios de los extremos de un texto y deja cualquier otro valor tal cual, para que
 * el validador de tipo lo rechace con su propio mensaje.
 *
 * @param value - Lo que llegó en el body.
 * @returns El texto recortado, o el valor original si no era texto.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * trimText('  ACME SA DE CV '); // 'ACME SA DE CV'
 * trimText(42); // 42
 * ```
 */
export function trimText(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/**
 * Recorta y pasa a mayúsculas una clave de catálogo (`g03` → `G03`).
 *
 * @param value - Lo que llegó en el body.
 * @returns La clave normalizada, o el valor original si no era texto.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * normalizeCatalogKey(' g03 '); // 'G03'
 * ```
 */
export function normalizeCatalogKey(value: unknown): unknown {
  return typeof value === 'string' ? value.trim().toUpperCase() : value;
}

/**
 * Body de `POST /billing/tax-details` (crear) y `PUT /billing/tax-details` (reemplazar): los seis
 * datos fiscales del receptor, todos obligatorios en las dos operaciones.
 *
 * El `PUT` reemplaza el registro entero porque los campos dependen unos de otros (el RFC del tipo
 * de persona, el uso del régimen), y una edición parcial podría dejar una combinación que nadie
 * validó junta.
 *
 * **No lleva `billingProfileId`, `accountId` ni `organizationId`.** El perfil sale de la cuenta
 * activa ya autorizada; si el cliente manda esos campos, el `ValidationPipe` global
 * (`whitelist: true`) los descarta antes de llegar al caso de uso.
 *
 * El DTO exige presencia y tipo, y normaliza (recorta, mayúsculas, RFC sin espacios). El formato
 * del RFC y del código postal y las combinaciones del catálogo del SAT las valida
 * `assertValidBillingTaxDetails` en el caso de uso, con un único mensaje claro.
 */
export class BillingTaxDetailsDto {
  @ApiProperty({
    example: 'ACME SA DE CV',
    description:
      'Nombre o razón social del receptor, tal como aparece en su constancia de situación fiscal',
    maxLength: BILLING_LEGAL_NAME_MAX_LENGTH,
  })
  @Transform(({ value }) => trimText(value))
  @IsString({ message: 'El nombre o razón social debe ser texto' })
  @IsNotEmpty({ message: 'El nombre o razón social es obligatorio' })
  @MaxLength(BILLING_LEGAL_NAME_MAX_LENGTH, {
    message: `El nombre o razón social admite hasta ${BILLING_LEGAL_NAME_MAX_LENGTH} caracteres`,
  })
  legalName: string;

  @ApiProperty({
    example: 'ACM800101AB1',
    description:
      'RFC del receptor: 13 caracteres para persona física (4 letras, AAMMDD, homoclave) y 12 para persona moral (3 letras, AAMMDD, homoclave). Se guarda sin espacios y en mayúsculas. Sólo se valida el formato: no se confirma su inscripción ni su vigencia ante el SAT. No se aceptan los RFC genéricos XAXX010101000 ni XEXX010101000.',
    minLength: 12,
    maxLength: 13,
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeTaxId(value) : value,
  )
  @IsString({ message: 'El RFC debe ser texto' })
  @IsNotEmpty({ message: 'El RFC es obligatorio' })
  taxId: string;

  @ApiProperty({
    enum: TAX_PERSON_TYPE_ENUM,
    example: TAX_PERSON_TYPE_ENUM.LEGAL_PERSON,
    description:
      'NATURAL_PERSON (persona física) o LEGAL_PERSON (persona moral); debe corresponder al RFC',
  })
  @IsEnum(TAX_PERSON_TYPE_ENUM, {
    message: 'El tipo de persona debe ser NATURAL_PERSON o LEGAL_PERSON',
  })
  personType: TAX_PERSON_TYPE_ENUM;

  @ApiProperty({
    example: 'G03',
    description:
      'Clave de uso de CFDI (c_UsoCFDI, CFDI 4.0). Debe aplicar al tipo de persona y estar permitida para el régimen fiscal. CP01 y CN01 no se aceptan.',
    minLength: 3,
    maxLength: 3,
  })
  @Transform(({ value }) => normalizeCatalogKey(value))
  @IsString({ message: 'El uso de CFDI debe ser texto' })
  @IsNotEmpty({ message: 'El uso de CFDI es obligatorio' })
  invoiceUsageCode: string;

  @ApiProperty({
    example: '601',
    description:
      'Clave del régimen fiscal del receptor (c_RegimenFiscal, CFDI 4.0). Debe aplicar al tipo de persona.',
    minLength: 3,
    maxLength: 3,
  })
  @Transform(({ value }) => trimText(value))
  @IsString({ message: 'El régimen fiscal debe ser texto' })
  @IsNotEmpty({ message: 'El régimen fiscal es obligatorio' })
  taxRegimeCode: string;

  @ApiProperty({
    example: '06600',
    description:
      'Código postal del domicilio fiscal: exactamente cinco dígitos, guardado como texto para conservar el cero inicial',
    pattern: '^\\d{5}$',
  })
  @Transform(({ value }) => trimText(value))
  @IsString({ message: 'El código postal fiscal debe ser texto' })
  @IsNotEmpty({ message: 'El código postal fiscal es obligatorio' })
  taxPostalCode: string;
}
