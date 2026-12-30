/**
 * En qué punto está un trabajo de indexación de un documento (`document_indexing_jobs.status`).
 *
 * Es el estado TÉCNICO del envío al indexador y no reemplaza a `documents.is_indexable`, que sigue
 * diciendo si el documento debe aparecer en la búsqueda. Los valores van en mayúsculas, igual que
 * el resto de los enums del backend.
 *
 *  - `PENDING` -> `RECEIVED` -> `INDEXED` | `FAILED`.
 */
export enum DOCUMENT_INDEXING_STATUS_ENUM {
  /** Estado inicial de todo trabajo: todavía no lo aceptó el indexador. */
  PENDING = 'PENDING',
  /** El indexador aceptó el trabajo; desde aquí existe `external_job_id`. */
  RECEIVED = 'RECEIVED',
  /** El indexador terminó con éxito. */
  INDEXED = 'INDEXED',
  /** El indexador terminó con error; el detalle queda en `error`. */
  FAILED = 'FAILED',
}

/**
 * Estado que persiste cada `payload.state` del indexador, escrito como lo manda su contrato (en
 * mayúsculas). Hoy el webhook sólo trae `RECEIVED` (evento `INDEXING_ENQUEUED`); `INDEXED` y
 * `FAILED` quedan para cuando el contrato defina los eventos de resultado.
 */
export const DOCUMENT_INDEXING_STATUS_BY_PROVIDER_STATE = {
  RECEIVED: DOCUMENT_INDEXING_STATUS_ENUM.RECEIVED,
  INDEXED: DOCUMENT_INDEXING_STATUS_ENUM.INDEXED,
  FAILED: DOCUMENT_INDEXING_STATUS_ENUM.FAILED,
} as const;

export type IndexerProviderState =
  keyof typeof DOCUMENT_INDEXING_STATUS_BY_PROVIDER_STATE;
