import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsISO31661Alpha2,
  IsNotEmpty,
  IsOptional,
  IsString,
  ValidateIf,
} from 'class-validator';
import { IsPersonalIdentifierForCountry } from 'src/user/utils/personal-identifiers.util';

/**
 * Corrección de los datos de un registro que todavía no verifica su correo.
 *
 * El pre-registro se identifica con `currentEmail` (el correo tal como se tecleó, aunque tenga
 * el error) y se autoriza con `password`: es el único secreto que existe antes de verificar el
 * correo. Sin ese requisito, conocer el CURP —que no es un dato secreto— bastaría para redirigir
 * el registro de otra persona a un correo propio, que es justo lo que evita el "Caso A" de
 * `UserService.createFromSignup`.
 *
 * Todos los datos nuevos son opcionales: se manda solo lo que se quiere corregir. La contraseña
 * no se puede cambiar aquí (es la credencial que autoriza la operación); para eso está el flujo
 * de recuperación.
 */
export class UpdatePreRegistrationDto {
  @ApiProperty({
    example: 'juan.perez@empresa.con',
    description:
      'Correo con el que se hizo el registro pendiente, incluso si es el que tiene el error',
  })
  @IsEmail()
  @IsNotEmpty()
  currentEmail: string;

  @ApiProperty({
    example: 'supersecret123',
    description:
      'Contraseña elegida durante el registro; autoriza la corrección',
  })
  @IsString()
  @IsNotEmpty()
  password: string;

  @ApiPropertyOptional({
    example: 'juan.perez@empresa.com',
    description:
      'Correo corregido. Si cambia, se envía un código nuevo a esta dirección',
  })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ example: 'Juan' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  firstName?: string;

  @ApiPropertyOptional({ example: 'Pérez López' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  lastName?: string;

  @ApiPropertyOptional({
    example: 'PELJ850101HDFRNN08',
    description:
      'Identificador nacional corregido. Se valida con las reglas de country (si no se envía, las de México: CURP de 18 caracteres).',
  })
  @IsOptional()
  @IsString()
  @IsPersonalIdentifierForCountry('nationalId')
  nationalId?: string;

  @ApiPropertyOptional({
    example: 'PELJ850101ABC',
    description:
      'Identificador fiscal corregido. Se valida con las reglas de country (si no se envía, las de México: RFC de 12 o 13 caracteres).',
  })
  @IsOptional()
  @IsString()
  @IsPersonalIdentifierForCountry('taxId')
  taxId?: string;

  @ApiPropertyOptional({
    example: 'PELJ850101ABC',
    deprecated: true,
    description:
      'Obsoleto: usar taxId. Se acepta durante la transición para clientes anteriores; si llegan ambos, gana taxId.',
  })
  @ValidateIf(
    (dto: UpdatePreRegistrationDto) =>
      dto.taxId === undefined && dto.rfc !== undefined,
  )
  @IsString()
  @IsPersonalIdentifierForCountry('taxId')
  rfc?: string;

  @ApiPropertyOptional({
    example: 'MX',
    description:
      'País (ISO 3166-1 alfa-2) que emitió nationalId y taxId; decide cómo se validan. Por omisión, MX: CURP de 18 caracteres y RFC de 12 o 13. Para otros países se acepta cualquier identificador de 3 a 30 letras, números, espacios, puntos, guiones o diagonales.',
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsISO31661Alpha2({ message: 'country debe ser un código ISO 3166-1 alfa-2' })
  country?: string;
}
