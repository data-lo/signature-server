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
 * Body de `PUT /billing/tax-details`: los datos fiscales completos del receptor.
 *
 * Todo es obligatorio en cada llamada, también al actualizar: el registro se reemplaza entero
 * porque los campos dependen unos de otros (el RFC del tipo de persona, el uso del régimen), y una
 * edición parcial podría dejar una combinación que nadie validó junta.
 *
 * El DTO sólo exige presencia y tipo, y normaliza (recorta, mayúsculas, RFC sin espacios). El
 * formato del RFC y del código postal, y las combinaciones del catálogo del SAT, las valida
 * `assertValidBillingTaxDetails` en el caso de uso, para que respondan con un único mensaje claro.
 */
export class UpsertBillingTaxDetailsDto {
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
      'RFC del receptor: 13 caracteres para persona física, 12 para persona moral. Se guarda sin espacios y en mayúsculas',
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
      'Clave de uso de CFDI (c_UsoCFDI); debe estar permitida para el régimen',
  })
  @Transform(({ value }) => normalizeCatalogKey(value))
  @IsString({ message: 'El uso de CFDI debe ser texto' })
  @IsNotEmpty({ message: 'El uso de CFDI es obligatorio' })
  invoicePurpose: string;

  @ApiProperty({
    example: '601',
    description: 'Clave del régimen fiscal del receptor (c_RegimenFiscal)',
  })
  @Transform(({ value }) => trimText(value))
  @IsString({ message: 'El régimen fiscal debe ser texto' })
  @IsNotEmpty({ message: 'El régimen fiscal es obligatorio' })
  taxRegimeCode: string;

  @ApiProperty({
    example: '06600',
    description: 'Código postal del domicilio fiscal, cinco dígitos',
  })
  @Transform(({ value }) => trimText(value))
  @IsString({ message: 'El código postal fiscal debe ser texto' })
  @IsNotEmpty({ message: 'El código postal fiscal es obligatorio' })
  taxPostalCode: string;
}
