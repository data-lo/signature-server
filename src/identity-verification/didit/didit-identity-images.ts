import { IDENTITY_DOCUMENT_TYPE_ENUM } from 'src/user/enums/identity-document-type.enum';

/**
 * Bloques del veredicto de Didit que describen el documento de identidad, en orden de preferencia:
 * `id_verifications` es la forma V3 (un arreglo, porque un workflow puede leer varios documentos) y
 * `id_verification` la V2 (un objeto). Mismo criterio de alias que `summarizeDiditDecision`.
 */
const DOCUMENT_SECTIONS = ['id_verifications', 'id_verification'] as const;

/** Campos de cada lectura de documento con la URL de su imagen frontal y trasera. */
const FRONT_IMAGE_FIELD = 'front_image';
const BACK_IMAGE_FIELD = 'back_image';
/** Campo de cada lectura con el tipo de documento leído (`Identity Card`, `Passport`…). */
const DOCUMENT_TYPE_FIELD = 'document_type';

/** Textos de `document_type` de Didit que corresponden a una identificación nacional (INE). */
const NATIONAL_ID_DOCUMENT_TYPES = [
  'identity card',
  'id card',
  'national id',
  'national identity card',
  'identity_card',
  'id_card',
  'national_id',
  'ine',
];

/**
 * Imágenes del documento de identidad que trae un veredicto; `null` lo que no venga.
 * `documentType` es el `document_type` crudo de Didit de la misma lectura que las imágenes.
 */
export interface IdentityDocumentImageUrls {
  front: string | null;
  back: string | null;
  documentType: string | null;
}

/**
 * Extrae del veredicto de Didit las URLs de las imágenes del documento de identidad y su tipo.
 *
 * Función pura, junto al mapper del veredicto: su única razón de cambio es que Didit cambie su
 * contrato. **Nunca registra ni devuelve nada más del veredicto**, que está lleno de datos del
 * titular.
 *
 * Prefiere la primera lectura de documento completa: con AMBAS imágenes, o con la frontal si es un
 * pasaporte (sólo tiene página de datos). Si ninguna está completa, devuelve lo que haya en la
 * primera que tenga alguna imagen, o al menos el tipo de la primera que lo traiga, para que quien
 * llama pueda decir cuál falta.
 *
 * @param decision - `decision` del webhook de Didit, o `null`.
 * @returns Las URLs y el tipo encontrados; todo `null` si el veredicto no incluye imágenes.
 *
 * @example
 * ```ts
 * extractIdentityDocumentImageUrls({
 *   id_verifications: [{ front_image: 'https://…/front.jpg', back_image: 'https://…/back.jpg' }],
 * }); // { front: 'https://…/front.jpg', back: 'https://…/back.jpg', documentType: null }
 * ```
 */
export function extractIdentityDocumentImageUrls(
  decision: Record<string, unknown> | null | undefined,
): IdentityDocumentImageUrls {
  const empty: IdentityDocumentImageUrls = {
    front: null,
    back: null,
    documentType: null,
  };
  let partial: IdentityDocumentImageUrls | null = null;
  let typeOnly: IdentityDocumentImageUrls | null = null;

  if (!isObject(decision)) {
    return empty;
  }

  for (const section of DOCUMENT_SECTIONS) {
    for (const entry of toEntries(decision[section])) {
      const front = asNonEmptyString(entry[FRONT_IMAGE_FIELD]);
      const back = asNonEmptyString(entry[BACK_IMAGE_FIELD]);
      const documentType = asNonEmptyString(entry[DOCUMENT_TYPE_FIELD]);
      const isPassport =
        toIdentityDocumentType(documentType) ===
        IDENTITY_DOCUMENT_TYPE_ENUM.PASSPORT;

      if (front && (back || isPassport)) {
        return { front, back, documentType };
      }

      if (!partial && (front || back)) {
        partial = { front, back, documentType };
      } else if (!typeOnly && documentType) {
        typeOnly = { front: null, back: null, documentType };
      }
    }
  }

  // Sin imágenes, al menos el tipo: quien llama dice qué imagen exigía ese documento.
  return partial ?? typeOnly ?? empty;
}

/**
 * Traduce el `document_type` crudo de Didit al tipo de documento que maneja Signature.
 *
 * Compara sin distinguir mayúsculas: cualquier texto que mencione `passport` es pasaporte, y los
 * nombres de identificación nacional de `NATIONAL_ID_DOCUMENT_TYPES` son INE. Cualquier otro
 * (licencia de conducir, permiso de residencia…) no se reconoce.
 *
 * @param documentType - `document_type` de la lectura, o `null` si Didit no lo envió.
 * @returns El tipo reconocido, o `null` si falta o no se reconoce.
 *
 * @example
 * ```ts
 * toIdentityDocumentType('Passport'); // IDENTITY_DOCUMENT_TYPE_ENUM.PASSPORT
 * toIdentityDocumentType('Identity Card'); // IDENTITY_DOCUMENT_TYPE_ENUM.NATIONAL_ID
 * toIdentityDocumentType("Driver's License"); // null
 * ```
 */
export function toIdentityDocumentType(
  documentType: string | null | undefined,
): IDENTITY_DOCUMENT_TYPE_ENUM | null {
  const normalized = documentType?.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized.includes('passport')) {
    return IDENTITY_DOCUMENT_TYPE_ENUM.PASSPORT;
  }
  return NATIONAL_ID_DOCUMENT_TYPES.includes(normalized)
    ? IDENTITY_DOCUMENT_TYPE_ENUM.NATIONAL_ID
    : null;
}

/**
 * Normaliza un bloque del veredicto a una lista de lecturas: V3 trae un arreglo, V2 un objeto.
 *
 * @param section - Valor del bloque en el veredicto.
 * @returns Las lecturas que son objetos; vacío si el bloque no existe o no tiene esa forma.
 *
 * @example
 * ```ts
 * toEntries({ front_image: 'x' }); // [{ front_image: 'x' }]
 * ```
 */
function toEntries(section: unknown): Record<string, unknown>[] {
  if (Array.isArray(section)) {
    return section.filter(isObject);
  }

  return isObject(section) ? [section] : [];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}
