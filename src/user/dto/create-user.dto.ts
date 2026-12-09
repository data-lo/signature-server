import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsEmail,
  IsEnum,
  IsISO31661Alpha2,
  IsNotEmpty,
  IsOptional,
  IsString,
  ValidateIf,
} from 'class-validator';
import { UserRoles } from '../enums/user-roles';
import { IsPersonalIdentifierForCountry } from '../utils/personal-identifiers.util';

export class CreateUserDto {
  @ApiProperty({ example: 'Juan', description: 'Nombre(s) del usuario' })
  @IsString()
  @IsNotEmpty()
  firstName: string;

  @ApiProperty({ example: 'Pérez López', description: 'Apellidos del usuario' })
  @IsString()
  @IsNotEmpty()
  lastName: string;

  @ApiProperty({
    example: 'juan.perez@empresa.com',
    description: 'Correo electrónico único del usuario',
  })
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @ApiProperty({
    example: ['signer'],
    description: 'Lista de roles asignados al usuario',
    type: [String],
    enum: UserRoles,
  })
  @IsArray()
  @IsString({ each: true })
  @IsEnum(UserRoles, { each: true })
  roles: string[];

  @ApiProperty({
    example: 'PELJ850101HDFRNN08',
    description:
      'Identificador nacional del usuario en su país (country). En México, la CURP (18 caracteres).',
  })
  @IsString()
  @IsNotEmpty()
  @IsPersonalIdentifierForCountry('nationalId')
  nationalId: string;

  @ApiPropertyOptional({
    example: 'PELJ850101ABC',
    description:
      'Identificador fiscal del usuario en su país (country). En México, el RFC (12 o 13 caracteres).',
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
    (dto: CreateUserDto) => dto.taxId === undefined && dto.rfc !== undefined,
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
