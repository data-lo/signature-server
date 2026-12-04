import { Injectable, Logger } from '@nestjs/common';
import { BillingOwnerService } from '../profiles/billing-owner.service';
import { BillingCatalogService } from '../catalog/billing-catalog.service';
import { CatalogPriceEntity } from '../catalog/catalog-price.entity';
import { CREDIT_TYPE_ENUM } from '../enums/credit-type.enum';
import {
  AvailableCreditOffersResponse,
  CREDIT_OFFER_KEY,
  CreditOfferResponse,
} from './credit-offer.interface';

/** Respuesta sin ofertas: las dos llaves presentes y en `null`. */
const NO_CREDIT_OFFERS: Readonly<AvailableCreditOffersResponse> = {
  document: null,
  biometric: null,
};

/**
 * La oferta de cada tipo de crédito (documentos y biométricos) que la cuenta activa puede comprar
 * HOY, según su plan vigente.
 *
 * @remarks
 * Flujo:
 *
 * 1. Resuelve el propietario facturable, comprobando la membresía en la cuenta activa.
 * 2. Busca su `billing_profile`. Sin perfil, o sin plan vigente, no hay ofertas.
 * 3. Pide al catálogo la oferta de cada tipo (`findAvailableCreditOffers`): plan, vigencia,
 *    alcance, precio publicado en Stripe y como máximo una por tipo.
 *
 * **El plan decide el precio, no sólo la visibilidad.** La misma oferta vale distinto en Free,
 * Plus y Premium, y eso vive como filas distintas de `catalog_prices`. Por eso se filtra por el
 * plan del perfil resuelto en el servidor y nunca por nada que llegue en la petición: es la mitad
 * de la regla que impide comprar el paquete de Premium desde una cuenta Free — la otra la aplica
 * el checkout, que vuelve a validar.
 *
 * **`null` es una respuesta normal**, no un error: un plan al que todavía no le han configurado
 * paquetes de un tipo es un estado corriente del catálogo.
 *
 * No crea perfil: crear filas al mirar una pantalla convertiría un GET en algo con efectos.
 */
@Injectable()
export class GetAvailableCreditOffersUseCase {
  private readonly logger = new Logger(GetAvailableCreditOffersUseCase.name);

  constructor(
    private readonly billingOwnerService: BillingOwnerService,
    private readonly billingCatalogService: BillingCatalogService,
  ) {}

  /**
   * Ejecuta el caso de uso.
   *
   * @param input - Usuario autenticado y cuenta activa, que juntos deciden a qué propietario
   *   facturable se le está preguntando.
   * @returns Siempre las llaves `document` y `biometric`, cada una con su oferta o `null`. Las dos
   *   son `null` si la cuenta no tiene perfil o su perfil no tiene plan.
   *
   * @throws {ForbiddenException} Cuando el usuario no pertenece a la cuenta activa.
   * @throws {DuplicateCreditOfferException} Si el catálogo tiene más de una oferta vendible del
   *   mismo tipo para la cuenta.
   *
   * @example
   * ```ts
   * await useCase.execute({ userId, accountId });
   * // { document: { catalogPriceId, name, quantity: 1, ... }, biometric: null }
   * ```
   */
  async execute(input: {
    userId: string;
    accountId: string;
  }): Promise<AvailableCreditOffersResponse> {
    const owner = await this.billingOwnerService.resolveOwner(
      input.userId,
      input.accountId,
    );

    const profile = await this.billingOwnerService.findProfileByOwner(owner);

    // No se cae a `free` por defecto: inventar un plan ofrecería tarifas por un estado desconocido.
    if (!profile?.currentPlanType) {
      this.logger.debug(
        `La cuenta ${input.accountId} no tiene plan vigente; no hay paquetes de créditos que ofrecer.`,
      );
      return { ...NO_CREDIT_OFFERS };
    }

    const prices = await this.billingCatalogService.findAvailableCreditOffers(
      profile.currentPlanType,
      owner,
    );

    const offers: AvailableCreditOffersResponse = { ...NO_CREDIT_OFFERS };
    for (const creditType of Object.values(CREDIT_TYPE_ENUM)) {
      const price = prices[creditType];
      offers[CREDIT_OFFER_KEY[creditType]] = price ? this.toOffer(price) : null;
    }
    return offers;
  }

  /**
   * Arma la oferta pública a partir de un precio vendible del catálogo.
   *
   * @param price - Precio con ítem y paquete cargados y `stripePriceId` publicado.
   * @returns La oferta tal como la recibe el frontend.
   *
   * @example
   * ```ts
   * this.toOffer(price); // { catalogPriceId: price.id, name, quantity, amount, currency, stripePriceId }
   * ```
   */
  private toOffer(price: CatalogPriceEntity): CreditOfferResponse {
    return {
      catalogPriceId: price.id,
      name: price.catalogItem.name,
      // `findAvailableCreditPrices` ya descarta los ítems sin paquete.
      quantity: price.catalogItem.creditPack!.quantity,
      amount: price.amount,
      currency: price.currency,
      // `findAvailableCreditOffers` ya descarta los precios sin publicar en Stripe.
      stripePriceId: price.stripePriceId!,
    };
  }
}
