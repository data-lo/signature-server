import { CREDIT_TYPE_ENUM } from '../enums/credit-type.enum';

/**
 * Un paquete de créditos (de documentos o biométricos) que la cuenta activa puede comprar, tal
 * como lo pinta el frontend.
 *
 * **Todo sale del catálogo local** (`catalog_items` + `credit_packs` +
 * `catalog_prices`), nunca de Stripe en vivo ni de constantes en el código: el importe y los
 * documentos que se prometen tienen que salir de filas nuestras, versionadas y auditables, o no
 * hay forma de responder después por qué se le cobró eso a alguien.
 */
export interface DocumentCreditOfferResponse {
  /** Lo que el frontend devuelve para abrir el Checkout. Es el id LOCAL, no el de Stripe. */
  catalogPriceId: string;
  /** Nombre del ítem de catálogo ("Documento adicional"). */
  name: string;
  /** Tipo de los créditos que acredita el paquete: `DOCUMENT` o `BIOMETRIC`. */
  creditType: CREDIT_TYPE_ENUM;
  /** Créditos que acredita UNA unidad del paquete cuando el pago se confirma. */
  quantity: number;
  /**
   * @deprecated Alias de `quantity` con el nombre anterior. Se mantiene para que una versión de
   *   la app que aún no lee `quantity` siga funcionando durante el despliegue; retirarlo cuando
   *   la app desplegada ya use `quantity`.
   */
  documentsGranted: number;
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
   * `null` en un precio administrado sólo en nuestra base que todavía no se publicó en Stripe;
   * esas ofertas no se pueden llevar a Checkout y por eso no se listan.
   */
  stripePriceId: string | null;
}
