import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Agrega a `collaborators` el modo con el que se registró la firma exitosa (`signing_mode`) y el
 * lote del que salió (`signature_batch_id`), y rellena las firmas que ya existen.
 *
 * Restricciones:
 * - `CHK_collaborators_signing_mode`: sólo `INDIVIDUAL` o `BATCH` (o `NULL`).
 * - `CHK_collaborators_signing_mode_batch`: `BATCH` exige lote; `INDIVIDUAL` o `NULL` exigen que no
 *   haya. Se escribe con `IS NULL` / `IS NOT DISTINCT FROM` y no con `=` a secas: un `CHECK` que
 *   da `NULL` se da por cumplido, y `signing_mode = 'BATCH'` con `signing_mode` nulo habría dejado
 *   pasar un lote sin modo.
 * - `FK_collaborators_signature_batch_id`: el lote existe. Sin `ON DELETE`, así que borrar un lote
 *   que una firma referencia falla: es evidencia.
 * - `FK_collaborators_signature_batch_document`: (`signature_batch_id`, `document_id`) debe existir
 *   en `signature_batch_items`, es decir, el lote de verdad incluyó ESTE documento. Con un
 *   `signature_batch_id` nulo no se comprueba (`MATCH SIMPLE`).
 * - `IDX_collaborators_signature_batch_id` (parcial): las firmas de un lote.
 *
 * Ambas llaves son `NO ACTION` y no `RESTRICT`: se comprueban al final de la sentencia, así que
 * borrar un documento (que cae en cascada con sus colaboradores y sus elementos de lote) sigue
 * funcionando, mientras que borrar el lote directamente se rechaza.
 *
 * Backfill: sólo los colaboradores `SIGNED` de documentos `COMPLETED` o `CERTIFICATION_PENDING`
 * quedan en `INDIVIDUAL` (no había otra forma de firmar). Todo lo demás se queda en `NULL`:
 * quien no ha firmado, y las firmas de documentos en otros estados, incluido
 * `CERTIFICATION_FAILED`.
 */
export class AddSigningModeToCollaborators1784300000116 implements MigrationInterface {
  name = 'AddSigningModeToCollaborators1784300000116';

  /**
   * Crea las columnas, sus restricciones e índice, y rellena las firmas que cumplen la regla.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si las columnas ya existen o falta `signature_batch_items`
   *   (migración `CreateSignatureBatches`).
   *
   * @example
   * ```ts
   * await new AddSigningModeToCollaborators1784300000116().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "collaborators" ADD "signing_mode" character varying(16)`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" ADD "signature_batch_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" ADD CONSTRAINT "CHK_collaborators_signing_mode" CHECK ("signing_mode" IN ('INDIVIDUAL', 'BATCH'))`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" ADD CONSTRAINT "CHK_collaborators_signing_mode_batch" CHECK ((("signing_mode" IS NULL OR "signing_mode" = 'INDIVIDUAL') AND "signature_batch_id" IS NULL) OR ("signing_mode" IS NOT DISTINCT FROM 'BATCH' AND "signature_batch_id" IS NOT NULL))`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" ADD CONSTRAINT "FK_collaborators_signature_batch_id" FOREIGN KEY ("signature_batch_id") REFERENCES "signature_batches"("id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" ADD CONSTRAINT "FK_collaborators_signature_batch_document" FOREIGN KEY ("signature_batch_id", "document_id") REFERENCES "signature_batch_items"("batch_id", "document_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_collaborators_signature_batch_id" ON "collaborators" ("signature_batch_id") WHERE "signature_batch_id" IS NOT NULL`,
    );
    await queryRunner.query(`
      UPDATE "collaborators" AS "collaborator"
      SET "signing_mode" = 'INDIVIDUAL', "signature_batch_id" = NULL
      FROM "documents" AS "document"
      WHERE "document"."id" = "collaborator"."document_id"
        AND "document"."status" IN ('COMPLETED', 'CERTIFICATION_PENDING')
        AND "collaborator"."status" = 'SIGNED'
    `);
  }

  /**
   * Quita el índice, las restricciones y las dos columnas, en orden inverso. Se pierde el modo de
   * las firmas, que el `up` volvería a rellenar sólo para las firmas individuales.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si las columnas o las restricciones no existen.
   *
   * @example
   * ```ts
   * await new AddSigningModeToCollaborators1784300000116().down(queryRunner);
   * ```
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "IDX_collaborators_signature_batch_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" DROP CONSTRAINT "FK_collaborators_signature_batch_document"`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" DROP CONSTRAINT "FK_collaborators_signature_batch_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" DROP CONSTRAINT "CHK_collaborators_signing_mode_batch"`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" DROP CONSTRAINT "CHK_collaborators_signing_mode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" DROP COLUMN "signature_batch_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" DROP COLUMN "signing_mode"`,
    );
  }
}
