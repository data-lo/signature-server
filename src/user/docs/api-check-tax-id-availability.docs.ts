import { applyDecorators } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse } from '@nestjs/swagger';

const DESCRIPTION =
  'Público (sin JWT) — usado desde /join y /signup en signature-app para bifurcar el flujo de invitación a organización: identificador existente → unirse con la cuenta actual; nuevo → registrarse. Sólo responde { exists }.';

/** `GET /api/v1/users/check-tax-id` — si un identificador fiscal ya pertenece a un usuario. */
export function ApiCheckTaxIdAvailability() {
  return applyDecorators(
    ApiOperation({
      summary:
        'Consultar si un identificador fiscal (en México, el RFC) ya pertenece a un usuario registrado',
      description: DESCRIPTION,
    }),
    ApiQuery({
      name: 'taxId',
      required: true,
      type: String,
      example: 'XAXX010101000',
    }),
    ApiResponse({
      status: 200,
      description: 'Disponibilidad consultada correctamente',
    }),
  );
}

/** `GET /api/v1/users/check-rfc` — alias obsoleto de `check-tax-id`, durante la transición. */
export function ApiCheckRfcAvailabilityDeprecated() {
  return applyDecorators(
    ApiOperation({
      summary: 'Obsoleto: usar GET /users/check-tax-id?taxId=',
      description: `${DESCRIPTION} Se conserva para clientes anteriores y se retirará.`,
      deprecated: true,
    }),
    ApiQuery({ name: 'rfc', required: true, type: String }),
    ApiResponse({
      status: 200,
      description: 'Disponibilidad consultada correctamente',
    }),
  );
}
