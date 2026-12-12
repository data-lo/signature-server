import { applyDecorators } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiResponse } from '@nestjs/swagger';

const TAX_DETAILS_EXAMPLE = {
  id: '5d1c9a3e-7b2f-4e8a-9c41-2f6b8d0e1a77',
  billingProfileId: '0b8f4c2a-91d3-4f6e-8a57-3c2e1d9b7f10',
  legalName: 'ACME SA DE CV',
  taxId: 'ACM800101AB1',
  personType: 'LEGAL_PERSON',
  invoicePurpose: 'G03',
  taxRegimeCode: '601',
  taxPostalCode: '06600',
  createdAt: '2026-12-11T18:00:00.000Z',
  updatedAt: '2026-12-11T18:00:00.000Z',
};

const ACCOUNT_HEADER = ApiHeader({
  name: 'X-Account-Id',
  required: true,
  description:
    'Cuenta activa. En una cuenta personal se usan los datos de esa cuenta; en una organización, los compartidos por todos sus miembros.',
});

/**
 * Documentación de `GET /api/v1/billing/tax-details`.
 *
 * @returns El decorador compuesto de Swagger.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * @Get()
 * @ApiGetBillingTaxDetails()
 * async find() {}
 * ```
 */
export function ApiGetBillingTaxDetails() {
  return applyDecorators(
    ApiOperation({
      summary: 'Consultar los datos fiscales de la cuenta activa',
      description:
        'Devuelve los datos fiscales con los que se factura a la cuenta activa, o `data: null` si todavía no se han capturado. Requiere `BILLING.READ`.',
    }),
    ACCOUNT_HEADER,
    ApiResponse({
      status: 200,
      description: 'Datos fiscales, o `null` si no se han capturado.',
      schema: {
        example: {
          success: true,
          message: 'Datos fiscales obtenidos correctamente',
          data: TAX_DETAILS_EXAMPLE,
        },
      },
    }),
    ApiResponse({
      status: 400,
      description: 'Falta el header X-Account-Id de la cuenta activa.',
    }),
    ApiResponse({
      status: 403,
      description:
        'El usuario no pertenece a la cuenta activa o su rol no tiene BILLING.READ.',
    }),
  );
}

/**
 * Documentación de `PUT /api/v1/billing/tax-details`.
 *
 * @returns El decorador compuesto de Swagger.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * @Put()
 * @ApiUpsertBillingTaxDetails()
 * async upsert() {}
 * ```
 */
export function ApiUpsertBillingTaxDetails() {
  return applyDecorators(
    ApiOperation({
      summary: 'Capturar o reemplazar los datos fiscales de la cuenta activa',
      description:
        'Crea los datos fiscales del perfil de facturación de la cuenta activa, o los reemplaza completos si ya existían. Todos los campos son obligatorios en cada llamada. Se valida el formato del RFC según el tipo de persona (sin confirmar su inscripción ante el SAT), el código postal de cinco dígitos y que el régimen fiscal y el uso de CFDI existan en el catálogo del SAT y se puedan combinar entre sí y con el tipo de persona. No se aceptan RFC genéricos. Requiere `BILLING.MANAGE`.',
    }),
    ACCOUNT_HEADER,
    ApiResponse({
      status: 200,
      description: 'Datos fiscales guardados.',
      schema: {
        example: {
          success: true,
          message: 'Datos fiscales guardados correctamente',
          data: TAX_DETAILS_EXAMPLE,
        },
      },
    }),
    ApiResponse({
      status: 400,
      description:
        'Falta un campo, el RFC o el código postal tienen formato inválido, o el régimen y el uso de CFDI no se pueden combinar. También sin X-Account-Id.',
    }),
    ApiResponse({
      status: 403,
      description:
        'El usuario no pertenece a la cuenta activa o su rol no tiene BILLING.MANAGE.',
    }),
  );
}
