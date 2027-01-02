import { SIGNATURE_TYPE_ENUM } from '../enum/signature-type.enum';

/**
 * Tipos de firma que se estampan en el documento como un código QR hacia la verificación pública,
 * en vez de una rúbrica: la e.firma (FIEL) y la biométrica.
 *
 * Es una sola lista a propósito. La imagen (`DocumentService.resolveStampImage`) y la forma de
 * encajarla (`preserveAspectRatio` en `DocumentService.stampSignaturesOnto`) se decidían con dos
 * condiciones separadas; la biométrica se agregó sólo a la primera y su QR se estiraba a la caja
 * apaisada de la rúbrica. Con ambas leyendo de aquí, un tipo que estampa QR siempre lo encaja
 * cuadrado.
 */
export const VERIFICATION_QR_SIGNATURE_TYPES: readonly SIGNATURE_TYPE_ENUM[] = [
  SIGNATURE_TYPE_ENUM.FIEL,
  SIGNATURE_TYPE_ENUM.BIOMETRIC,
];

/**
 * Indica si un firmante de este tipo se estampa como código QR de verificación.
 *
 * @param signatureType - Tipo de firma del colaborador; `null`/`undefined` para quien no firma.
 * @returns `true` para FIEL y biométrica; `false` para la firma simple (rúbrica) y sin tipo.
 * @throws Nunca lanza.
 * @example
 * stampsVerificationQr(SIGNATURE_TYPE_ENUM.BIOMETRIC); // true
 * stampsVerificationQr(SIGNATURE_TYPE_ENUM.SIMPLE); // false
 */
export function stampsVerificationQr(
  signatureType: SIGNATURE_TYPE_ENUM | null | undefined,
): boolean {
  return (
    signatureType != null &&
    VERIFICATION_QR_SIGNATURE_TYPES.includes(signatureType)
  );
}
