import { CREDIT_TYPE_ENUM } from '../enums/credit-type.enum';

/**
 * Un paquete de créditos que la cuenta activa puede comprar, tal como lo pinta el frontend.
 *
 * **Todo sale del catálogo local** (`catalog_items` + `credit_packs` + `catalog_prices`), nunca
 * de Stripe en vivo ni de constantes en el código: el importe y los créditos que se prometen
 * tienen que salir de filas nuestras, versionadas y auditables, o no hay forma de responder
 * después por qué se le cobró eso a alguien.
 *
 * El tipo de crédito no viaja en la oferta: lo dice la llave de `AvailableCreditOffersResponse`
 * bajo la que llega.
 */
export interface CreditOfferResponse {
  /** Lo que el frontend devuelve para abrir el Checkout. Es el id LOCAL, no el de Stripe. */
  catalogPriceId: string;
  /** Nombre del ítem de catálogo ("Documento adicional"). */
  name: string;
  /** Créditos que acredita UNA unidad del paquete cuando el pago se confirma. */
  quantity: number;
  /** Importe en la unidad mínima de la moneda (centavos), como en el resto del módulo. */
  amount: number;
  /** Código ISO en minúsculas: `mxn`, `usd`. */
  currency: string;
  /**
   * `price_...` del proveedor.
   *
   * Se expone porque la historia lo pide explícitamente, pero **el frontend no lo usa para
   * comprar**: el checkout se abre con `catalogPriceId` y es el backend quien resuelve el precio
   * de Stripe. Mandarlo desde el cliente permitiría cobrar un precio que no es el que se mostró.
   *
   * Nunca es `null` en una oferta: un precio sin publicar en Stripe no se puede llevar a Checkout
   * y por eso no se ofrece.
   */
  stripePriceId: string;
}

/**
 * La oferta de cada tipo de crédito que la cuenta activa puede comprar HOY.
 *
 * Las dos llaves están siempre presentes; `null` significa que el plan vigente no tiene oferta de
 * ese tipo para la cuenta. Las llaves públicas son cortas y estables, igual que en
 * `BillingCredits`: no repiten el enum interno.
 */
export interface AvailableCreditOffersResponse {
  /** Paquete de créditos para crear documentos. */
  document: CreditOfferResponse | null;
  /** Paquete de créditos de firma biométrica. */
  biometric: CreditOfferResponse | null;
}

/** Llave pública de cada tipo de crédito en `AvailableCreditOffersResponse`. */
export const CREDIT_OFFER_KEY: Readonly<
  Record<CREDIT_TYPE_ENUM, keyof AvailableCreditOffersResponse>
> = {
  [CREDIT_TYPE_ENUM.DOCUMENT]: 'document',
  [CREDIT_TYPE_ENUM.BIOMETRIC]: 'biometric',
};

/**
 * Oferta con la forma del endpoint obsoleto `GET /payments/document-credit-offers` (un arreglo).
 *
 * @deprecated Sólo para la versión de la app que aún no usa `GET /payments/credit-offers`.
 *   Retirar junto con ese endpoint.
 */
export interface LegacyDocumentCreditOfferResponse extends CreditOfferResponse {
  creditType: CREDIT_TYPE_ENUM;
  /** @deprecated Alias de `quantity`. */
  documentsGranted: number;
}

/**
 * Convierte las ofertas por tipo al arreglo del endpoint obsoleto.
 *
 * @deprecated Retirar junto con `GET /payments/document-credit-offers`.
 *
 * @param offers - Ofertas por tipo.
 * @returns Las ofertas presentes, documentos primero, con `creditType` y `documentsGranted`.
 *
 * @example
 * ```ts
 * toLegacyDocumentCreditOffers({ document: oferta, biometric: null });
 * // [{ ...oferta, creditType: 'DOCUMENT', documentsGranted: oferta.quantity }]
 * ```
 */
export function toLegacyDocumentCreditOffers(
  offers: AvailableCreditOffersResponse,
): LegacyDocumentCreditOfferResponse[] {
  return (Object.values(CREDIT_TYPE_ENUM) as CREDIT_TYPE_ENUM[]).flatMap(
    (creditType) => {
      const offer = offers[CREDIT_OFFER_KEY[creditType]];
      return offer
        ? [{ ...offer, creditType, documentsGranted: offer.quantity }]
        : [];
    },
  );
}
