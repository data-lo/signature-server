import { applyDecorators } from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';

/** `GET /api/v1/payments/credit-offers` */
export function ApiGetCreditOffers() {
  return applyDecorators(
    ApiOperation({
      summary:
        'Consultar la oferta de cada tipo de crédito para la cuenta activa',
      description:
        'Devuelve, dentro de `data`, la oferta de créditos de documentos (`document`) y la de firma biométrica (`biometric`) que se le pueden vender HOY a la cuenta activa, según su plan vigente. **Las dos llaves están siempre presentes**: cada una trae su oferta o `null` si no hay una disponible para ese tipo; sin ofertas, la respuesta es `{ "document": null, "biometric": null }`. Cada oferta trae `quantity`, los créditos que concede una unidad. Todo sale del catálogo LOCAL (`catalog_items` + `credit_packs` + `catalog_prices`), sincronizado desde Stripe por webhook. Se filtra por `catalog_price.eligible_plan_type = billing_profile.current_plan_type`, por vigencia, por alcance del ítem para la cuenta y por precio publicado en Stripe, así que una cuenta Free no ve —ni puede comprar— el paquete de Premium. Hay como máximo una oferta por tipo para la cuenta: si el catálogo tiene más de una, no se elige ninguna y se responde 500. Requiere `X-Account-Id`: el plan es de la cuenta activa, no del usuario.',
    }),
    ApiResponse({
      status: 200,
      description: 'Oferta de cada tipo de crédito, o `null` si no hay.',
      schema: {
        example: {
          success: true,
          message: 'Ofertas de créditos obtenidas correctamente',
          data: {
            document: {
              catalogPriceId: '7f3c1f6e-2b4a-4c8d-9e15-0a1b2c3d4e5f',
              name: 'Documento adicional',
              quantity: 1,
              amount: 10000,
              currency: 'mxn',
              stripePriceId: 'price_ejemplo',
            },
            biometric: null,
          },
        },
      },
    }),
    ApiResponse({
      status: 400,
      description: 'Falta el header X-Account-Id de la cuenta activa.',
    }),
    ApiResponse({
      status: 403,
      description: 'El usuario no pertenece a la cuenta activa.',
    }),
    ApiResponse({
      status: 500,
      description:
        'El catálogo tiene más de una oferta vendible del mismo tipo para la cuenta; debe corregirse el catálogo.',
    }),
  );
}
