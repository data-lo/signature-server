import { applyDecorators } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiExtraModels,
  ApiHeader,
  ApiOperation,
  ApiProperty,
  ApiResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import { TAX_PERSON_TYPE_ENUM } from '../../enums/tax-person-type.enum';
import { BillingTaxDetailsDto } from '../dto/billing-tax-details.dto';

/**
 * Forma de los datos fiscales en las respuestas, sólo para Swagger. El tipo que usa el código es
 * `BillingTaxDetailsResponse`; esta clase existe porque Swagger necesita una clase con
 * `@ApiProperty` para describir el esquema.
 */
export class BillingTaxDetailsResponseDoc {
  @ApiProperty({
    format: 'uuid',
    example: '5d1c9a3e-7b2f-4e8a-9c41-2f6b8d0e1a77',
  })
  id: string;

  @ApiProperty({
    format: 'uuid',
    example: '0b8f4c2a-91d3-4f6e-8a57-3c2e1d9b7f10',
    description:
      'Perfil de facturación de la cuenta activa; lo resuelve el servidor, nunca el cliente.',
  })
  billingProfileId: string;

  @ApiProperty({ example: 'ACME SA DE CV' })
  legalName: string;

  @ApiProperty({ example: 'ACM800101AB1' })
  taxId: string;

  @ApiProperty({
    enum: TAX_PERSON_TYPE_ENUM,
    example: TAX_PERSON_TYPE_ENUM.LEGAL_PERSON,
  })
  personType: TAX_PERSON_TYPE_ENUM;

  @ApiProperty({ example: 'G03' })
  invoiceUsageCode: string;

  @ApiProperty({ example: '601' })
  taxRegimeCode: string;

  @ApiProperty({ example: '06600' })
  taxPostalCode: string;

  @ApiProperty({ format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ format: 'date-time' })
  updatedAt: Date;
}

/**
 * Esquema del sobre `BaseResponse` con los datos fiscales en `data`.
 *
 * @param message - Mensaje de ejemplo de la respuesta.
 * @returns El esquema para `ApiResponse`.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * ApiResponse({ status: 200, schema: envelope('Datos fiscales obtenidos correctamente') });
 * ```
 */
function envelope(message: string) {
  return {
    type: 'object',
    properties: {
      success: { type: 'boolean', example: true },
      message: { type: 'string', example: message },
      data: { $ref: getSchemaPath(BillingTaxDetailsResponseDoc) },
    },
  };
}

/**
 * Respuestas de error comunes a los tres endpoints.
 *
 * @param permission - Permiso que exige el endpoint (`BILLING.READ` o `BILLING.MANAGE`).
 * @returns Los decoradores de Swagger.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * applyDecorators(...commonDecorators('BILLING.READ'));
 * ```
 */
function commonDecorators(permission: string) {
  return [
    ApiBearerAuth('access-token'),
    ApiExtraModels(BillingTaxDetailsResponseDoc),
    ApiHeader({
      name: 'X-Account-Id',
      required: true,
      description:
        'Cuenta activa. El perfil de facturación se resuelve a partir de ella: en una cuenta personal, el de esa cuenta (que debe ser del usuario autenticado); en una organización, el compartido por la organización (el usuario debe tener membresía activa y el permiso en ella).',
    }),
    ApiResponse({ status: 401, description: 'Usuario no autenticado.' }),
    ApiResponse({
      status: 403,
      description: `Sin X-Account-Id, sin membresía activa en esa cuenta, o el rol no tiene ${permission}.`,
    }),
  ];
}

/** Descripción de las validaciones de `POST` y `PUT`, compartida. */
const VALIDATION_DESCRIPTION =
  'Todos los campos son obligatorios. Se valida el formato del RFC según el tipo de persona (la validación es local: **no confirma su inscripción ni su vigencia ante el SAT**), que el código postal tenga cinco dígitos, y que el régimen fiscal y el uso de CFDI existan en los catálogos del SAT, apliquen al tipo de persona y sean compatibles entre sí. No se aceptan RFC genéricos (XAXX010101000, XEXX010101000): una factura a público en general no lleva datos del cliente. `billingProfileId`, `accountId` u `organizationId` en el cuerpo se ignoran.';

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
        'Devuelve los datos fiscales del perfil de facturación de la cuenta activa. Requiere `BILLING.READ`.',
    }),
    ...commonDecorators('BILLING.READ'),
    ApiResponse({
      status: 200,
      description: 'Datos fiscales del perfil.',
      schema: envelope('Datos fiscales obtenidos correctamente'),
    }),
    ApiResponse({
      status: 404,
      description: 'La cuenta activa no tiene datos fiscales capturados.',
    }),
  );
}

/**
 * Documentación de `POST /api/v1/billing/tax-details`.
 *
 * @returns El decorador compuesto de Swagger.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * @Post()
 * @ApiCreateBillingTaxDetails()
 * async create() {}
 * ```
 */
export function ApiCreateBillingTaxDetails() {
  return applyDecorators(
    ApiOperation({
      summary: 'Crear los datos fiscales de la cuenta activa',
      description: `Crea los datos fiscales del perfil de facturación de la cuenta activa si todavía no tiene un registro. Requiere \`BILLING.MANAGE\`. ${VALIDATION_DESCRIPTION}`,
    }),
    ApiBody({ type: BillingTaxDetailsDto }),
    ...commonDecorators('BILLING.MANAGE'),
    ApiResponse({
      status: 201,
      description: 'Datos fiscales creados.',
      schema: envelope('Datos fiscales guardados correctamente'),
    }),
    ApiResponse({
      status: 400,
      description:
        'Falta un campo, el RFC o el código postal tienen formato inválido, o el régimen y el uso de CFDI no se pueden combinar.',
    }),
    ApiResponse({
      status: 409,
      description:
        'El perfil ya tiene datos fiscales; para cambiarlos usa PUT.',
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
 * @ApiReplaceBillingTaxDetails()
 * async replace() {}
 * ```
 */
export function ApiReplaceBillingTaxDetails() {
  return applyDecorators(
    ApiOperation({
      summary: 'Reemplazar los datos fiscales de la cuenta activa',
      description: `Reemplaza por completo los datos fiscales existentes del perfil de facturación de la cuenta activa y renueva \`updatedAt\`. Requiere \`BILLING.MANAGE\`. ${VALIDATION_DESCRIPTION}`,
    }),
    ApiBody({ type: BillingTaxDetailsDto }),
    ...commonDecorators('BILLING.MANAGE'),
    ApiResponse({
      status: 200,
      description: 'Datos fiscales reemplazados.',
      schema: envelope('Datos fiscales actualizados correctamente'),
    }),
    ApiResponse({
      status: 400,
      description:
        'Falta un campo, el RFC o el código postal tienen formato inválido, o el régimen y el uso de CFDI no se pueden combinar.',
    }),
    ApiResponse({
      status: 404,
      description:
        'La cuenta activa no tiene datos fiscales que reemplazar; créalos con POST.',
    }),
  );
}
