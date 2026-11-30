import type { EntityManager } from 'typeorm';

import { DocumentFinalDigestEntity } from '../entities/document-final-digest.entity';
import { FINAL_DOCUMENT_DIGEST_SOURCE_ENUM } from '../enum/final-document-digest-source.enum';

/**
 * Registra la huella de una versión publicada del PDF final en `document_final_digests`.
 *
 * Idempotente: si el documento ya tiene esa huella (reintento del cierre, fase del sellado repetida
 * o backfill sobre un documento ya registrado) no hace nada. Corre en el `manager` recibido para
 * que la huella se confirme en la misma transacción que actualiza `documents.final_document_digest`.
 *
 * @param manager - `EntityManager` de la transacción en curso.
 * @param documentId - Documento al que pertenece el PDF final.
 * @param digest - SHA-256 hex (64 caracteres) de los bytes publicados.
 * @param source - En qué momento se publicó esa versión.
 * @returns Nada.
 *
 * @throws {QueryFailedError} Si el digest no cumple el `CHECK`, el documento no existe o falla la base.
 *
 * @example
 * ```ts
 * await recordFinalDocumentDigest(manager, document.id, digest, FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.DOCUMENT_CLOSED);
 * ```
 */
export async function recordFinalDocumentDigest(
  manager: EntityManager,
  documentId: string,
  digest: string,
  source: FINAL_DOCUMENT_DIGEST_SOURCE_ENUM,
): Promise<void> {
  await manager
    .createQueryBuilder()
    .insert()
    .into(DocumentFinalDigestEntity)
    .values({ documentId, digest, source })
    .orIgnore()
    .execute();
}
