import { isISO8601, isUUID } from 'class-validator';

/**
 * Contrato de los webhooks del indexador y su validación.
 *
 * Es la segunda puerta de la recepción, después de la firma HMAC: un cuerpo auténtico pero deforme
 * no llega nunca al dominio. Los motivos terminan en `webhook_events.error` y en los logs, así que
 * sólo incluyen nombres de campos, nunca valores del cuerpo.
 *
 * Cada entrega es un SOBRE (`schemaVersion`, `eventId`, `eventType`, `emittedAt`, `source`) con el
 * dato del evento en `payload`. El contrato define dos eventos: `INDEXING_ENQUEUED` (el indexador
 * aceptó el documento en su cola) e `INDEXING_COMPLETED` (terminó de indexarlo). Cualquier otro
 * `eventType` se rechaza hasta que el contrato defina su `payload`.
 */

/** Eventos del indexador que el servidor sabe procesar. */
export enum INDEXER_EVENT_TYPE_ENUM {
  /** El documento quedó en la cola de indexación del indexador. */
  INDEXING_ENQUEUED = 'INDEXING_ENQUEUED',
  /** El indexador terminó de indexar el documento. */
  INDEXING_COMPLETED = 'INDEXING_COMPLETED',
}

/** `payload.state` que acompaña a cada `eventType`. */
export const INDEXER_STATE_BY_EVENT_TYPE = {
  [INDEXER_EVENT_TYPE_ENUM.INDEXING_ENQUEUED]: 'RECEIVED',
  [INDEXER_EVENT_TYPE_ENUM.INDEXING_COMPLETED]: 'INDEXED',
} as const;

/** `payload` de `INDEXING_ENQUEUED`. */
export interface IndexingEnqueuedPayload {
  /** Id del trabajo en el indexador. */
  jobId: string;
  /** Id del documento en el indexador. No sirve para buscar nada local. */
  documentId: string;
  /** `DocumentEntity.id`: lo que se envió en `document.index` para correlacionar la respuesta. */
  clientDocumentId: string;
  state: (typeof INDEXER_STATE_BY_EVENT_TYPE)[INDEXER_EVENT_TYPE_ENUM.INDEXING_ENQUEUED];
  /**
   * `true` si el indexador ya tenía en cola ese `clientDocumentId` y reutilizó su trabajo. Se
   * procesa igual que `false` (el trabajo local queda en `RECEIVED` con el mismo `jobId`); sólo se
   * conserva el dato.
   */
  duplicate: boolean;
}

/** `payload` de `INDEXING_COMPLETED`. */
export interface IndexingCompletedPayload {
  jobId: string;
  /** Id del documento en el indexador. */
  documentId: string;
  /** `DocumentEntity.id`. */
  clientDocumentId: string;
  /** Organización con la que el indexador clasificó el documento; `null` en documentos personales. */
  organization: string | null;
  /** Sistema de origen del documento según el indexador (p. ej. `FIRMALO`). */
  origin: string;
  /** Tipo de origen del archivo (p. ej. `DIGITAL_NATIVE`). */
  originType: string;
  /** Ubicación del archivo que leyó el indexador (`<bucket>/<objectKey>`). */
  originReference: string;
  state: (typeof INDEXER_STATE_BY_EVENT_TYPE)[INDEXER_EVENT_TYPE_ENUM.INDEXING_COMPLETED];
  /** Páginas del documento. */
  totalPages: number;
  /** Páginas indexadas con éxito. */
  indexedPages: number;
  /** Páginas que el indexador no pudo indexar. */
  failedPages: number;
}

/** Campos comunes del sobre del indexador. */
interface IndexerWebhookEnvelope extends Record<string, unknown> {
  schemaVersion: string;
  /** Id único del evento: es la llave de deduplicación de `webhook_events`. */
  eventId: string;
  /** ISO 8601 de cuándo lo emitió el indexador. */
  emittedAt: string;
  source: string;
}

/** Sobre de `INDEXING_ENQUEUED` ya validado. */
export interface IndexingEnqueuedEvent extends IndexerWebhookEnvelope {
  eventType: INDEXER_EVENT_TYPE_ENUM.INDEXING_ENQUEUED;
  payload: IndexingEnqueuedPayload;
}

/** Sobre de `INDEXING_COMPLETED` ya validado. */
export interface IndexingCompletedEvent extends IndexerWebhookEnvelope {
  eventType: INDEXER_EVENT_TYPE_ENUM.INDEXING_COMPLETED;
  payload: IndexingCompletedPayload;
}

/** Sobre del indexador ya validado; `eventType` dice qué `payload` trae. */
export type IndexerWebhookEvent =
  | IndexingEnqueuedEvent
  | IndexingCompletedEvent;

/** Valores del contrato que no viajan en el código: los fija el despliegue. */
export interface IndexerEventContract {
  /** `INDEXER_EVENT_SCHEMA_VERSION`. */
  schemaVersion: string;
  /** `INDEXER_EVENT_SOURCE`. */
  source: string;
}

/**
 * Resultado de validar una entrega. Un solo objeto con campos nullables, como el de Didit: el
 * proyecto compila sin `strictNullChecks`, y sin él TypeScript no estrecha uniones discriminadas.
 */
export interface IndexerWebhookEventValidation {
  event: IndexerWebhookEvent | null;
  /** `null` cuando el cuerpo es válido. */
  reason: string | null;
}

const REQUIRED_ENVELOPE_STRINGS = [
  'schemaVersion',
  'eventId',
  'eventType',
  'emittedAt',
  'source',
] as const;

const REQUIRED_PAYLOAD_STRINGS = [
  'jobId',
  'documentId',
  'clientDocumentId',
  'state',
] as const;

/** Lo que `INDEXING_COMPLETED` agrega al `payload` común. */
const REQUIRED_COMPLETED_STRINGS = [
  'origin',
  'originType',
  'originReference',
] as const;

const PAGE_COUNT_FIELDS = [
  'totalPages',
  'indexedPages',
  'failedPages',
] as const;

/**
 * Valida una entrega del indexador contra su contrato.
 *
 * `schemaVersion` y `source` deben ser exactamente los configurados. `eventId` y
 * `clientDocumentId` se exigen como UUID: el primero deduplica y el segundo consulta una columna
 * `uuid`, donde otro valor llegaría a Postgres como un error de sintaxis y se respondería 500 a un
 * cuerpo que nunca va a poder aplicarse. `jobId` y `documentId` son del indexador: basta con que
 * sean cadenas no vacías.
 *
 * `INDEXING_ENQUEUED` exige además `duplicate` booleano. `INDEXING_COMPLETED` exige `origin`,
 * `originType` y `originReference` como cadenas no vacías, `organization` como cadena no vacía o
 * `null`, y los tres conteos de páginas como enteros no negativos, con
 * `indexedPages + failedPages <= totalPages`.
 *
 * @param body - Cuerpo ya parseado; puede ser cualquier cosa.
 * @param contract - Versión del esquema y origen esperados.
 * @returns El evento tipado, o el motivo del rechazo en `reason`. No lanza.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * validateIndexerWebhookEvent({ eventType: 'INDEXING_ENQUEUED' }, contract).reason;
 * // 'Faltan campos obligatorios del sobre o no son cadenas: schemaVersion, eventId, emittedAt, source'
 * ```
 */
export function validateIndexerWebhookEvent(
  body: unknown,
  contract: IndexerEventContract,
): IndexerWebhookEventValidation {
  if (!isObject(body)) {
    return rejected('El cuerpo del webhook no es un objeto JSON');
  }

  const missingEnvelope = missingStrings(body, REQUIRED_ENVELOPE_STRINGS);
  if (missingEnvelope.length > 0) {
    return rejected(
      `Faltan campos obligatorios del sobre o no son cadenas: ${missingEnvelope.join(', ')}`,
    );
  }

  if (body.schemaVersion !== contract.schemaVersion) {
    return rejected(
      'El campo schemaVersion no es la versión del contrato configurada',
    );
  }

  if (body.source !== contract.source) {
    return rejected('El campo source no es el origen configurado');
  }

  if (!isUUID(body.eventId)) {
    return rejected('El campo eventId no es un UUID');
  }

  if (!isISO8601(body.emittedAt, { strict: true, strictSeparator: true })) {
    return rejected('El campo emittedAt no es una fecha ISO 8601');
  }

  if (!isEventType(body.eventType)) {
    return rejected('El campo eventType no es un evento soportado');
  }

  const { payload } = body;
  if (!isObject(payload)) {
    return rejected('El campo payload no es un objeto');
  }

  const missingPayload = missingStrings(payload, REQUIRED_PAYLOAD_STRINGS);
  if (missingPayload.length > 0) {
    return rejected(
      `Faltan campos obligatorios de payload o no son cadenas: ${missingPayload.join(', ')}`,
    );
  }

  if (!isUUID(payload.clientDocumentId)) {
    return rejected('El campo payload.clientDocumentId no es un UUID');
  }

  if (payload.state !== INDEXER_STATE_BY_EVENT_TYPE[body.eventType]) {
    return rejected(
      `El campo payload.state no corresponde al evento ${body.eventType}`,
    );
  }

  const eventReason =
    body.eventType === INDEXER_EVENT_TYPE_ENUM.INDEXING_COMPLETED
      ? completedPayloadReason(payload)
      : enqueuedPayloadReason(payload);

  if (eventReason) {
    return rejected(eventReason);
  }

  return { event: body as IndexerWebhookEvent, reason: null };
}

/**
 * Valida lo propio del `payload` de `INDEXING_ENQUEUED`.
 *
 * @param payload - `payload` ya comprobado como objeto con los campos comunes.
 * @returns El motivo del rechazo, o `null` si es válido.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * enqueuedPayloadReason({ duplicate: 'no' }); // 'El campo payload.duplicate falta o no es booleano'
 * ```
 */
function enqueuedPayloadReason(
  payload: Record<string, unknown>,
): string | null {
  return typeof payload.duplicate === 'boolean'
    ? null
    : 'El campo payload.duplicate falta o no es booleano';
}

/**
 * Valida lo propio del `payload` de `INDEXING_COMPLETED`: datos de origen y conteos de páginas.
 *
 * @param payload - `payload` ya comprobado como objeto con los campos comunes.
 * @returns El motivo del rechazo, o `null` si es válido.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * completedPayloadReason({ ...payload, totalPages: -1 });
 * // 'Los conteos de páginas no son enteros no negativos: totalPages'
 * ```
 */
function completedPayloadReason(
  payload: Record<string, unknown>,
): string | null {
  const missing = missingStrings(payload, REQUIRED_COMPLETED_STRINGS);
  if (missing.length > 0) {
    return `Faltan campos obligatorios de payload o no son cadenas: ${missing.join(', ')}`;
  }

  if (
    payload.organization !== null &&
    (typeof payload.organization !== 'string' || !payload.organization)
  ) {
    return 'El campo payload.organization no es una cadena ni null';
  }

  const invalidCounts = PAGE_COUNT_FIELDS.filter(
    (field) => !isNonNegativeInteger(payload[field]),
  );
  if (invalidCounts.length > 0) {
    return `Los conteos de páginas no son enteros no negativos: ${invalidCounts.join(', ')}`;
  }

  const total = payload.totalPages as number;
  const processed =
    (payload.indexedPages as number) + (payload.failedPages as number);
  if (processed > total) {
    return 'Los campos payload.indexedPages y payload.failedPages suman más que payload.totalPages';
  }

  return null;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function missingStrings(
  value: Record<string, unknown>,
  fields: readonly string[],
): string[] {
  return fields.filter(
    (field) => typeof value[field] !== 'string' || !value[field],
  );
}

function rejected(reason: string): IndexerWebhookEventValidation {
  return { event: null, reason };
}

function isEventType(value: unknown): value is INDEXER_EVENT_TYPE_ENUM {
  return (
    typeof value === 'string' &&
    (Object.values(INDEXER_EVENT_TYPE_ENUM) as string[]).includes(value)
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
