import { isISO8601, isUUID } from 'class-validator';

/**
 * Contrato de los webhooks del indexador y su validación.
 *
 * Es la segunda puerta de la recepción, después de la firma HMAC: un cuerpo auténtico pero deforme
 * no llega nunca al dominio. Los motivos terminan en `webhook_events.error` y en los logs, así que
 * sólo incluyen nombres de campos, nunca valores del cuerpo.
 *
 * Cada entrega es un SOBRE (`schemaVersion`, `eventId`, `eventType`, `emittedAt`, `source`) con el
 * dato del evento en `payload`. Hoy el único evento del contrato es `INDEXING_ENQUEUED`: el
 * indexador aceptó el documento en su cola. Cualquier otro `eventType` se rechaza hasta que el
 * contrato defina su `payload`.
 */

/** Eventos del indexador que el servidor sabe procesar. */
export enum INDEXER_EVENT_TYPE_ENUM {
  /** El documento quedó en la cola de indexación del indexador. */
  INDEXING_ENQUEUED = 'INDEXING_ENQUEUED',
}

/** `payload.state` que acompaña a cada `eventType`. */
export const INDEXER_STATE_BY_EVENT_TYPE = {
  [INDEXER_EVENT_TYPE_ENUM.INDEXING_ENQUEUED]: 'RECEIVED',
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

/** Sobre del indexador ya validado. */
export interface IndexerWebhookEvent extends Record<string, unknown> {
  schemaVersion: string;
  /** Id único del evento: es la llave de deduplicación de `webhook_events`. */
  eventId: string;
  eventType: INDEXER_EVENT_TYPE_ENUM;
  /** ISO 8601 de cuándo lo emitió el indexador. */
  emittedAt: string;
  source: string;
  payload: IndexingEnqueuedPayload;
}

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

/**
 * Valida una entrega del indexador contra su contrato.
 *
 * `schemaVersion` y `source` deben ser exactamente los configurados. `eventId` y
 * `clientDocumentId` se exigen como UUID: el primero deduplica y el segundo consulta una columna
 * `uuid`, donde otro valor llegaría a Postgres como un error de sintaxis y se respondería 500 a un
 * cuerpo que nunca va a poder aplicarse. `jobId` y `documentId` son del indexador: basta con que
 * sean cadenas no vacías.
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

  if (typeof payload.duplicate !== 'boolean') {
    return rejected('El campo payload.duplicate falta o no es booleano');
  }

  return { event: body as IndexerWebhookEvent, reason: null };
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
