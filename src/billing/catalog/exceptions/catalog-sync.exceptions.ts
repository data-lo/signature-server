import { InternalServerErrorException } from '@nestjs/common';

/**
 * Un producto de Stripe llegó marcado como plan (`metadata.catalogType = 'plan'`) sin
 * `metadata.planType` — el único dato que dice a qué fila de `plans` corresponde, porque esa
 * tabla usa `code` como llave primaria y no un UUID que se pudiera generar solo.
 *
 */
export class MissingPlanTypeMetadataException extends InternalServerErrorException {
  constructor(stripeProductId: string) {
    super(
      `El producto de Stripe ${stripeProductId} está marcado como plan (metadata.catalogType='plan') pero no trae metadata.planType.`,
    );
  }
}

/**
 * Un precio de un producto marcado como paquete de créditos llegó sin `metadata.documentsGranted`
 * (ni en el precio ni en el producto), o con un `metadata.creditType` desconocido. La clave de Stripe
 * conserva su nombre histórico y se guarda como `credit_packs.quantity`. Cuántos créditos concede
 * el paquete es justamente lo que
 * se vende: no hay valor por defecto razonable, y uno inventado se traduciría en saldo real
 * regalado o negado a quien pague.
 *
 * Mismo criterio que `MissingPlanTypeMetadataException`: 500 para que Stripe reintente mientras
 * se corrige la metadata.
 */
export class MissingDocumentPackMetadataException extends InternalServerErrorException {
  constructor(stripePriceId: string, field: string) {
    super(
      `El precio de Stripe ${stripePriceId} pertenece a un paquete de documentos (metadata.catalogType='document_pack') pero no trae metadata.${field}.`,
    );
  }
}

/**
 * Un precio de paquete de créditos se solaparía con otra oferta vigente del mismo tipo de crédito,
 * del mismo plan y con alcances que coinciden: la cuenta tendría dos ofertas del mismo tipo.
 *
 * La regla es una oferta por tipo y cuenta. 500 para que Stripe reintente: el flujo para cambiar
 * el precio de un paquete es archivar el anterior en Stripe; al llegar ese `price.updated` el
 * reintento del precio nuevo pasa.
 */
export class ConflictingCreditOfferException extends InternalServerErrorException {
  constructor(
    stripePriceId: string,
    creditType: string,
    planType: string,
    conflictingCatalogPriceIds: string[],
  ) {
    super(
      `El precio de Stripe ${stripePriceId} sería una segunda oferta ${creditType} vigente para el plan '${planType}' ` +
        `(en conflicto con catalog_prices ${conflictingCatalogPriceIds.join(', ')}). Archive el precio anterior en Stripe ` +
        'o restrinja los alcances; el evento se reintentará.',
    );
  }
}

/**
 * La metadata restringe el paquete a un plan que no existe en `plans`. Guardarlo igual violaría
 * la llave foránea de `catalog_prices.eligible_plan_type`; dejarlo en null convertiría una
 * oferta restringida en una para todo el mundo, que es peor que no sincronizarla.
 */
export class UnknownEligiblePlanMetadataException extends InternalServerErrorException {
  constructor(stripePriceId: string, planType: string) {
    super(
      `El precio de Stripe ${stripePriceId} declara metadata.eligiblePlanType='${planType}', que no corresponde a ningún plan local.`,
    );
  }
}
