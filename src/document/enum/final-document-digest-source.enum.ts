/**
 * En qué momento se publicó la versión del PDF final cuya huella se registró en
 * `document_final_digests`.
 *
 * - `DOCUMENT_CLOSED`: al cerrar un documento sin contrato de sellado (ya lleva la hoja). Con
 *   sellado ya no se registra al cerrar; las filas anteriores (el documento firmado sin hoja del
 *   correo de cierre) se conservan y siguen verificando.
 * - `EVIDENCE_UPDATED`: al terminar el sellado (hoja con la constancia NOM-151), antes de marcar el
 *   documento `COMPLETED`.
 * - `BACKFILL`: recalculada desde el objeto almacenado para un documento firmado antes de que
 *   existieran las huellas.
 * - `LEGACY_COLUMN`: copiada de `documents.final_document_digest` al crear la tabla (migración 103).
 */
export enum FINAL_DOCUMENT_DIGEST_SOURCE_ENUM {
  DOCUMENT_CLOSED = 'DOCUMENT_CLOSED',
  EVIDENCE_UPDATED = 'EVIDENCE_UPDATED',
  BACKFILL = 'BACKFILL',
  LEGACY_COLUMN = 'LEGACY_COLUMN',
}
