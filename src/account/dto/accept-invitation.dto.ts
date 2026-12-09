import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Length, ValidateIf } from 'class-validator';

/**
 * Cuerpo de `POST /organization-invitations/:token/accept`: la persona se identifica con su
 * identificador fiscal. Es una búsqueda, no una escritura: no se sabe de qué país es quien acepta,
 * así que sólo se pide una longitud razonable y la ficha se busca en mayúsculas.
 */
export class AcceptInvitationDto {
  @ApiPropertyOptional({
    example: 'PELJ850101ABC',
    description:
      'Identificador fiscal del usuario que acepta la invitación (en México, el RFC). Obligatorio, salvo que un cliente anterior envíe el campo obsoleto rfc.',
  })
  @ValidateIf((dto: AcceptInvitationDto) => dto.rfc === undefined)
  @IsString()
  @IsNotEmpty()
  @Length(3, 30)
  taxId?: string;

  @ApiPropertyOptional({
    example: 'PELJ850101ABC',
    deprecated: true,
    description:
      'Obsoleto: usar taxId. Se acepta durante la transición; si llegan ambos, gana taxId.',
  })
  @ValidateIf(
    (dto: AcceptInvitationDto) =>
      dto.taxId === undefined && dto.rfc !== undefined,
  )
  @IsString()
  @Length(3, 30)
  rfc?: string;
}
