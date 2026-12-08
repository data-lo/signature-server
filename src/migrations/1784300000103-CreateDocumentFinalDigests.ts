import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Crea `document_final_digests`: el historial de huellas (SHA-256 hex) de cada versión del PDF
 * final publicada para un documento.
 *
 * `documents.final_document_digest` (migración 101) se SOBRESCRIBE cuando el sellado republica el
 * PDF final con la constancia. La versión del cierre —la que se adjunta en el correo de
 * finalización— perdía así su huella y `/verify` la respondía como `NOT_FOUND`. La consulta
 * pública busca ahora en esta tabla; la columna se conserva como "versión vigente".
 *
 * - Única por `(document_id, digest)`: un reintento no duplica filas.
 * - Índice por `digest`: la búsqueda pública es por un valor concreto. No es único: dos documentos
 *   podrían publicar los mismos bytes y eso no debe impedir cerrar ninguno.
 * - Se siembra con las huellas ya registradas en la columna (`LEGACY_COLUMN`). Las de documentos
 *   firmados antes de la 101 no existen: las calcula `npm run verification:backfill` desde MinIO.
 *
 * @example
 * ```sql
 * SELECT document_id, source FROM document_final_digests WHERE digest = '<sha256>';
 * ```
 */
export class CreateDocumentFinalDigests1784300000103 implements MigrationInterface {
  name = 'CreateDocumentFinalDigests1784300000103';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "document_final_digests" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "document_id" uuid NOT NULL,
        "digest" character varying(64) NOT NULL,
        "source" character varying(32) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_document_final_digests" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_document_final_digests_document_digest" UNIQUE ("document_id", "digest"),
        CONSTRAINT "CHK_document_final_digests_digest" CHECK ("digest" ~ '^[0-9a-f]{64}$'),
        CONSTRAINT "CHK_document_final_digests_source" CHECK ("source" IN ('DOCUMENT_CLOSED', 'EVIDENCE_UPDATED', 'BACKFILL', 'LEGACY_COLUMN')),
        CONSTRAINT "FK_document_final_digests_document" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE
      )`,
    );
    await queryRunner.query(
      'CREATE INDEX "IDX_document_final_digests_digest" ON "document_final_digests" ("digest")',
    );
    await queryRunner.query(
      `INSERT INTO "document_final_digests" ("document_id", "digest", "source")
       SELECT "id", "final_document_digest", 'LEGACY_COLUMN'
         FROM "documents"
        WHERE "final_document_digest" IS NOT NULL
       ON CONFLICT DO NOTHING`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "document_final_digests"');
  }
}
