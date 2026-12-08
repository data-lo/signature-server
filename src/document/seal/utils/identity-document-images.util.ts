import { IDENTITY_DOCUMENT_TYPE_ENUM } from 'src/user/enums/identity-document-type.enum';

import {
  IncompleteSimpleSignatureDataException,
  UnsupportedIdentityDocumentTypeException,
} from '../exceptions/seal.exceptions';

/** Llaves del documento de identidad de un firmante, ya validadas para su tipo. */
export interface SignerIdentityDocumentKeys {
  documentType: IDENTITY_DOCUMENT_TYPE_ENUM;
  /** Cara frontal de la INE o página de datos del pasaporte. Siempre presente. */
  frontImageKey: string;
  /** Cara trasera; siempre presente en `NATIONAL_ID`, `null` en un pasaporte sin ella. */
  backImageKey: string | null;
}

/** Valores que admite Seal Service, para validar lo que llega de la base o de un snapshot. */
const SUPPORTED_DOCUMENT_TYPES = new Set<string>(
  Object.values(IDENTITY_DOCUMENT_TYPE_ENUM),
);

/**
 * Valida las imágenes del documento de identidad de un firmante simple según su tipo, con las
 * reglas del contrato de Seal Service:
 *
 * - `NATIONAL_ID`: exige la cara frontal y la trasera.
 * - `PASSPORT`: exige la página de datos (la llave frontal); la trasera puede faltar y, si existe,
 *   se conserva para enviarla.
 *
 * La usan el congelado del snapshot (para no cerrar con un payload que Seal rechazaría) y el envío
 * (para no tocar la red con un snapshot inválido). Función pura: no lee MinIO.
 *
 * @param documentType - Tipo guardado en `personal_information` o en el snapshot.
 * @param frontImageKey - Llave de la cara frontal o de la página de datos.
 * @param backImageKey - Llave de la cara trasera, si la hay.
 * @param collaboratorId - Firmante, para los mensajes de error.
 * @returns El tipo y las llaves validadas.
 *
 * @throws {UnsupportedIdentityDocumentTypeException} Si el tipo falta o no es `NATIONAL_ID` ni
 *   `PASSPORT`.
 * @throws {IncompleteSimpleSignatureDataException} Si falta una imagen que el tipo exige.
 *
 * @example
 * ```ts
 * resolveSignerIdentityDocumentKeys('PASSPORT', 'p/v/front.jpg', null, 'collaborator-1');
 * // { documentType: 'PASSPORT', frontImageKey: 'p/v/front.jpg', backImageKey: null }
 * ```
 */
export function resolveSignerIdentityDocumentKeys(
  documentType: string | null | undefined,
  frontImageKey: string | null | undefined,
  backImageKey: string | null | undefined,
  collaboratorId: string,
): SignerIdentityDocumentKeys {
  if (!documentType || !SUPPORTED_DOCUMENT_TYPES.has(documentType)) {
    throw new UnsupportedIdentityDocumentTypeException(
      collaboratorId,
      documentType,
    );
  }

  if (documentType === IDENTITY_DOCUMENT_TYPE_ENUM.PASSPORT) {
    if (!frontImageKey) {
      throw new IncompleteSimpleSignatureDataException(
        'la imagen de la página de datos del pasaporte verificado',
        collaboratorId,
      );
    }
    return {
      documentType: IDENTITY_DOCUMENT_TYPE_ENUM.PASSPORT,
      frontImageKey,
      backImageKey: backImageKey || null,
    };
  }

  if (!frontImageKey) {
    throw new IncompleteSimpleSignatureDataException(
      'la imagen frontal de la INE verificada',
      collaboratorId,
    );
  }
  if (!backImageKey) {
    throw new IncompleteSimpleSignatureDataException(
      'la imagen trasera de la INE verificada',
      collaboratorId,
    );
  }
  return {
    documentType: IDENTITY_DOCUMENT_TYPE_ENUM.NATIONAL_ID,
    frontImageKey,
    backImageKey,
  };
}
