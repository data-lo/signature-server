import { applyDecorators } from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';

/**
 * `GET /api/v1/payments/document-credit-offers`
 *
 * @deprecated Reemplazado por `GET /api/v1/payments/credit-offers` (`ApiGetCreditOffers`).
 */
export function ApiGetDocumentCreditOffers() {
  return applyDecorators(
    ApiOperation({
      deprecated: true,
      summary:
        '[Obsoleto] Consultar los paquetes de créditos disponibles para la cuenta activa',
      description:
        '**Obsoleto: usar `GET /api/v1/payments/credit-offers`**, que devuelve una oferta por tipo. Se mantiene mientras se despliega la app que usa el endpoint nuevo. Devuelve los paquetes de créditos —de documentos (`creditType: DOCUMENT`) y biométricos (`creditType: BIOMETRIC`)— que se le pueden vender HOY a la cuenta activa, según su plan vigente. Cada oferta trae `quantity`, los créditos que concede una unidad (`documentsGranted` queda como alias obsoleto de `quantity`). Todo sale del catálogo LOCAL (`catalog_items` + `credit_packs` + `catalog_prices`), sincronizado desde Stripe por webhook: ni el importe ni los créditos concedidos se consultan al proveedor en vivo. Se filtra por `catalog_price.eligible_plan_type = billing_profile.current_plan_type`, así que una cuenta Free no ve —ni puede comprar— el paquete de Premium. Requiere `X-Account-Id`: el plan es de la cuenta activa, no del usuario. Una lista vacía es una respuesta normal y significa que ese plan no tiene paquetes configurados. Es el mismo resultado que `credit-offers`, aplanado: como máximo una oferta por tipo.',
    }),
    ApiResponse({
      status: 200,
      description:
        'Paquetes compatibles con el plan vigente, del más barato al más caro.',
    }),
    ApiResponse({
      status: 400,
      description: 'Falta el header X-Account-Id de la cuenta activa.',
    }),
    ApiResponse({
      status: 403,
      description: 'El usuario no pertenece a la cuenta activa.',
    }),
  );
}
