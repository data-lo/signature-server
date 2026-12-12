/**
 * En qué momento se publicó la versión del PDF final cuya huella se registró en
 * `document_final_digests`.
 *
 * - `DOCUMENT_CLOSED`: al cerrar el documento. Con sellado pendiente es el documento firmado SIN
 *   hoja; sin contrato de sellado, ya lleva la hoja. Es la copia que viaja en el correo de
 *   finalización.
 * - `EVIDENCE_UPDATED`: al terminar el sellado (hoja con la constancia NOM-151).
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
