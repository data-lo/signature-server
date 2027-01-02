/**
 * Estado del intento de firma de un documento dentro de un lote (`signature_batch_items.status`).
 */
export enum SIGNATURE_BATCH_ITEM_STATUS_ENUM {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  PARTIALLY_COMPLETED = 'PARTIALLY_COMPLETED',
  FAILED = 'FAILED',
  REQUIRES_REVIEW = 'REQUIRES_REVIEW',
}
