/**
 * Estado informativo de una solicitud de firma masiva (`signature_batches.status`).
 *
 * Es sólo informativo: no bloquea que los mismos documentos entren en solicitudes posteriores.
 * `AWAITING_VERIFICATION` lo usará el flujo biométrico, que espera la verificación del firmante
 * antes de procesar los elementos.
 */
export enum SIGNATURE_BATCH_STATUS_ENUM {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  AWAITING_VERIFICATION = 'AWAITING_VERIFICATION',
  COMPLETED = 'COMPLETED',
  PARTIALLY_COMPLETED = 'PARTIALLY_COMPLETED',
  FAILED = 'FAILED',
  REQUIRES_REVIEW = 'REQUIRES_REVIEW',
}
