import { ApiProperty } from '@nestjs/swagger';
import { BaseResponse } from '../../../interfaces/api-response.dto';
import type { PersonalInformationEntity } from '../../entities/personal-information.entity';

export class PersonalInformationData {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID de la información personal',
    format: 'uuid',
  })
  id: string;

  @ApiProperty({ example: 'Juan', description: 'Nombre(s)' })
  name: string;

  @ApiProperty({ example: 'Pérez López', description: 'Apellidos' })
  lastName: string;

  @ApiProperty({
    example: 'PELJ850101HDFRNN08',
    description:
      'Identificador nacional en el país de country (en México, la CURP). Null en usuarios aprovisionados que todavía no lo registran.',
    nullable: true,
  })
  nationalId: string | null;

  @ApiProperty({
    example: 'PELJ850101ABC',
    description:
      'Identificador fiscal en el país de country (en México, el RFC).',
    nullable: true,
  })
  taxId: string | null;

  @ApiProperty({
    example: 'MX',
    description:
      'País (ISO 3166-1 alfa-2) que emitió nationalId y taxId (personal_information.country).',
  })
  country: string;

  /** @deprecated Usar `nationalId`. */
  @ApiProperty({
    example: 'PELJ850101HDFRNN08',
    nullable: true,
    deprecated: true,
    description: 'Obsoleto: alias de nationalId durante la transición.',
  })
  curp: string | null;

  /** @deprecated Usar `taxId`. */
  @ApiProperty({
    example: 'PELJ850101ABC',
    nullable: true,
    deprecated: true,
    description: 'Obsoleto: alias de taxId durante la transición.',
  })
  rfc: string | null;

  @ApiProperty({
    example: '5512345678',
    description: 'Número de teléfono de contacto',
    nullable: true,
  })
  phoneNumber: string | null;

  @ApiProperty({
    example: 'juan.perez@personal.com',
    description: 'Correo electrónico secundario',
    nullable: true,
  })
  secondaryEmail: string | null;
}

export class PersonalInformationResponse extends BaseResponse<PersonalInformationData> {
  @ApiProperty({
    type: PersonalInformationData,
    description: 'Datos de información personal actualizados',
  })
  data: PersonalInformationData;
}

/**
 * Arma la respuesta de información personal desde la fila: los nombres nuevos (`nationalId`,
 * `taxId`, `country`) y, durante la transición, los obsoletos `curp` y `rfc` con los mismos valores.
 *
 * @param entity - Fila de `personal_information` (sin las llaves de imágenes, que son `select: false`).
 * @returns Los datos para la respuesta.
 *
 * @example
 * ```ts
 * toPersonalInformationData(updated); // { ..., nationalId, taxId, country, curp, rfc }
 * ```
 */
export function toPersonalInformationData(
  entity: PersonalInformationEntity,
): PersonalInformationData {
  return {
    id: entity.id,
    name: entity.name,
    lastName: entity.lastName,
    nationalId: entity.nationalId ?? null,
    taxId: entity.taxId ?? null,
    country: entity.country,
    curp: entity.nationalId ?? null,
    rfc: entity.taxId ?? null,
    phoneNumber: entity.phoneNumber ?? null,
    secondaryEmail: entity.secondaryEmail ?? null,
  };
}
