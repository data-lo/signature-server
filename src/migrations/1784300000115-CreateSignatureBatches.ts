import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Crea las tablas de la firma masiva: `signature_batches` (cada solicitud) y
 * `signature_batch_items` (cada documento solicitado y el resultado de su intento).
 *
 * `signature_batches`:
 * - `UQ_signature_batches_actor_idempotency_key`: una clave de idempotencia por usuario. Es por
 *   usuario y no por organización porque el usuario es el mismo actor en todas sus cuentas;
 *   `request_fingerprint` distingue una repetición real de una clave reusada con otra solicitud.
 * - `FK_signature_batches_actor_user_id` y `FK_signature_batches_organization_id` sin cascada: un
 *   lote es evidencia y no debe desaparecer con su actor ni con su organización.
 * - `status` es informativo y arranca en `PENDING`.
 *
 * `signature_batch_items`:
 * - `UQ_signature_batch_items_batch_document`: un documento, una vez por lote. No hay unicidad
 *   global sobre `document_id` ni sobre `document_id` + `collaborator_id`: el mismo documento
 *   puede volver a pedirse en lotes posteriores. Es también el destino de la llave compuesta que
 *   agrega `AddSigningModeToCollaborators`.
 * - `FK_signature_batch_items_batch_id` con `ON DELETE CASCADE`: los elementos no existen sin su
 *   lote. Borrar un lote que alguna firma referencia lo impide `collaborators`.
 * - `FK_signature_batch_items_document_id` con `ON DELETE CASCADE`, igual que `collaborators`.
 * - `FK_signature_batch_items_collaborator_id` con `ON DELETE SET NULL`.
 * - `IDX_signature_batch_items_document_id`: los elementos de un documento, en cualquier lote.
 *
 * Sin backfill: no existe ningún lote anterior.
 */
export class CreateSignatureBatches1784300000115 implements MigrationInterface {
  name = 'CreateSignatureBatches1784300000115';

  /**
   * Crea los enums, las dos tablas y sus restricciones.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si alguna tabla o enum ya existe, o faltan `users`,
   *   `organizations`, `documents` o `collaborators`.
   *
   * @example
   * ```ts
   * await new CreateSignatureBatches1784300000115().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "signature_batches_signature_type_enum" AS ENUM ('SIMPLE', 'FIEL', 'BIOMETRIC')`,
    );
    await queryRunner.query(
      `CREATE TYPE "signature_batches_status_enum" AS ENUM ('PENDING', 'PROCESSING', 'AWAITING_VERIFICATION', 'COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'REQUIRES_REVIEW')`,
    );
    await queryRunner.query(
      `CREATE TYPE "signature_batch_items_status_enum" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'REQUIRES_REVIEW')`,
    );
    await queryRunner.query(`
      CREATE TABLE "signature_batches" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "actor_user_id" uuid NOT NULL,
        "organization_id" uuid,
        "signature_type" "signature_batches_signature_type_enum" NOT NULL,
        "status" "signature_batches_status_enum" NOT NULL DEFAULT 'PENDING',
        "idempotency_key" character varying(255) NOT NULL,
        "request_fingerprint" character varying(128) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "completed_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_signature_batches" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_signature_batches_actor_idempotency_key" UNIQUE ("actor_user_id", "idempotency_key"),
        CONSTRAINT "FK_signature_batches_actor_user_id"
          FOREIGN KEY ("actor_user_id") REFERENCES "users"("id"),
        CONSTRAINT "FK_signature_batches_organization_id"
          FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "signature_batch_items" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "batch_id" uuid NOT NULL,
        "document_id" uuid NOT NULL,
        "collaborator_id" uuid,
        "reviewed_hash" character varying(128),
        "status" "signature_batch_items_status_enum" NOT NULL DEFAULT 'PENDING',
        "error_code" character varying(64),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "completed_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_signature_batch_items" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_signature_batch_items_batch_document" UNIQUE ("batch_id", "document_id"),
        CONSTRAINT "FK_signature_batch_items_batch_id"
          FOREIGN KEY ("batch_id") REFERENCES "signature_batches"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_signature_batch_items_document_id"
          FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_signature_batch_items_collaborator_id"
          FOREIGN KEY ("collaborator_id") REFERENCES "collaborators"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_signature_batch_items_document_id" ON "signature_batch_items" ("document_id")`,
    );
  }

  /**
   * Borra las dos tablas y sus enums, en orden inverso.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si `collaborators` todavía referencia los lotes (hay que bajar
   *   antes `AddSigningModeToCollaborators`).
   *
   * @example
   * ```ts
   * await new CreateSignatureBatches1784300000115().down(queryRunner);
   * ```
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "signature_batch_items"`);
    await queryRunner.query(`DROP TABLE "signature_batches"`);
    await queryRunner.query(`DROP TYPE "signature_batch_items_status_enum"`);
    await queryRunner.query(`DROP TYPE "signature_batches_status_enum"`);
    await queryRunner.query(
      `DROP TYPE "signature_batches_signature_type_enum"`,
    );
  }
}
