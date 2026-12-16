import type { QueryRunner } from 'typeorm';

import { CreateSignatureBatches1784300000115 } from '../1784300000115-CreateSignatureBatches';
import { AddSigningModeToCollaborators1784300000116 } from '../1784300000116-AddSigningModeToCollaborators';

/**
 * Las migraciones se aplican de verdad sobre `signature_db` al arrancar el servidor (y ahí se
 * comprobaron las restricciones con datos reales). Aquí se fija el contrato del SQL: qué se
 * crea, qué restringe y, sobre todo, a quién toca el backfill.
 */
describe('Modelo de datos de la firma masiva', () => {
  let queryRunner: { query: jest.Mock };
  const statements = () =>
    queryRunner.query.mock.calls.map(([sql]: [string]) =>
      sql.replace(/\s+/g, ' ').trim(),
    );

  beforeEach(() => {
    queryRunner = { query: jest.fn().mockResolvedValue(undefined) };
  });

  describe('CreateSignatureBatches1784300000115', () => {
    const migration = new CreateSignatureBatches1784300000115();

    it('conserva el nombre con el que TypeORM la registra', () => {
      expect(migration.name).toBe('CreateSignatureBatches1784300000115');
    });

    it('crea los estados del lote y de sus elementos que pide la historia', async () => {
      await migration.up(queryRunner as unknown as QueryRunner);

      expect(statements()).toEqual(
        expect.arrayContaining([
          `CREATE TYPE "signature_batches_signature_type_enum" AS ENUM ('SIMPLE', 'FIEL', 'BIOMETRIC')`,
          `CREATE TYPE "signature_batches_status_enum" AS ENUM ('PENDING', 'PROCESSING', 'AWAITING_VERIFICATION', 'COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'REQUIRES_REVIEW')`,
          `CREATE TYPE "signature_batch_items_status_enum" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'REQUIRES_REVIEW')`,
        ]),
      );
    });

    it('idempotencia única por usuario, y un documento una sola vez por lote', async () => {
      await migration.up(queryRunner as unknown as QueryRunner);
      const sql = statements().join('\n');

      expect(sql).toContain(
        'CONSTRAINT "UQ_signature_batches_actor_idempotency_key" UNIQUE ("actor_user_id", "idempotency_key")',
      );
      expect(sql).toContain(
        'CONSTRAINT "UQ_signature_batch_items_batch_document" UNIQUE ("batch_id", "document_id")',
      );
    });

    it('no restringe globalmente document_id ni document_id + collaborator_id', async () => {
      await migration.up(queryRunner as unknown as QueryRunner);
      const sql = statements().join('\n');

      expect(sql).not.toMatch(/UNIQUE \("document_id"\)/);
      expect(sql).not.toMatch(/UNIQUE \("document_id", "collaborator_id"\)/);
      expect(sql).not.toMatch(/CREATE UNIQUE INDEX/);
    });

    it('el down borra las tablas antes que sus enums', async () => {
      await migration.down(queryRunner as unknown as QueryRunner);

      expect(statements()).toEqual([
        'DROP TABLE "signature_batch_items"',
        'DROP TABLE "signature_batches"',
        'DROP TYPE "signature_batch_items_status_enum"',
        'DROP TYPE "signature_batches_status_enum"',
        'DROP TYPE "signature_batches_signature_type_enum"',
      ]);
    });
  });

  describe('AddSigningModeToCollaborators1784300000116', () => {
    const migration = new AddSigningModeToCollaborators1784300000116();

    it('conserva el nombre con el que TypeORM la registra', () => {
      expect(migration.name).toBe('AddSigningModeToCollaborators1784300000116');
    });

    it('agrega las dos columnas nulables antes del backfill', async () => {
      await migration.up(queryRunner as unknown as QueryRunner);
      const sql = statements();

      expect(sql[0]).toBe(
        'ALTER TABLE "collaborators" ADD "signing_mode" character varying(16)',
      );
      expect(sql[1]).toBe(
        'ALTER TABLE "collaborators" ADD "signature_batch_id" uuid',
      );
      expect(sql.at(-1)).toMatch(/^UPDATE "collaborators"/);
    });

    /**
     * Un CHECK que evalúa a NULL se da por cumplido: por eso la regla no usa `=` contra un
     * `signing_mode` que puede ser nulo.
     */
    it('restringe los valores y las combinaciones de modo y lote sin huecos por NULL', async () => {
      await migration.up(queryRunner as unknown as QueryRunner);
      const sql = statements().join('\n');

      expect(sql).toContain(
        `CHECK ("signing_mode" IN ('INDIVIDUAL', 'BATCH'))`,
      );
      expect(sql).toContain(
        `CHECK ((("signing_mode" IS NULL OR "signing_mode" = 'INDIVIDUAL') AND "signature_batch_id" IS NULL) OR ("signing_mode" IS NOT DISTINCT FROM 'BATCH' AND "signature_batch_id" IS NOT NULL))`,
      );
    });

    it('el lote referenciado es evidencia: sus llaves no borran ni anulan en cascada', async () => {
      await migration.up(queryRunner as unknown as QueryRunner);
      const foreignKeys = statements().filter((sql) =>
        sql.includes('FOREIGN KEY'),
      );

      expect(foreignKeys).toEqual([
        'ALTER TABLE "collaborators" ADD CONSTRAINT "FK_collaborators_signature_batch_id" FOREIGN KEY ("signature_batch_id") REFERENCES "signature_batches"("id")',
        'ALTER TABLE "collaborators" ADD CONSTRAINT "FK_collaborators_signature_batch_document" FOREIGN KEY ("signature_batch_id", "document_id") REFERENCES "signature_batch_items"("batch_id", "document_id")',
      ]);
      for (const sql of foreignKeys) expect(sql).not.toMatch(/ON DELETE/);
    });

    it('el backfill sólo marca INDIVIDUAL a firmantes SIGNED de documentos COMPLETED o CERTIFICATION_PENDING', async () => {
      await migration.up(queryRunner as unknown as QueryRunner);
      const updates = statements().filter((sql) => sql.startsWith('UPDATE'));

      expect(updates).toEqual([
        `UPDATE "collaborators" AS "collaborator" SET "signing_mode" = 'INDIVIDUAL', "signature_batch_id" = NULL FROM "documents" AS "document" WHERE "document"."id" = "collaborator"."document_id" AND "document"."status" IN ('COMPLETED', 'CERTIFICATION_PENDING') AND "collaborator"."status" = 'SIGNED'`,
      ]);
      expect(updates[0]).not.toContain('CERTIFICATION_FAILED');
    });

    it('el down deshace todo en orden inverso', async () => {
      await migration.down(queryRunner as unknown as QueryRunner);

      expect(statements()).toEqual([
        'DROP INDEX "IDX_collaborators_signature_batch_id"',
        'ALTER TABLE "collaborators" DROP CONSTRAINT "FK_collaborators_signature_batch_document"',
        'ALTER TABLE "collaborators" DROP CONSTRAINT "FK_collaborators_signature_batch_id"',
        'ALTER TABLE "collaborators" DROP CONSTRAINT "CHK_collaborators_signing_mode_batch"',
        'ALTER TABLE "collaborators" DROP CONSTRAINT "CHK_collaborators_signing_mode"',
        'ALTER TABLE "collaborators" DROP COLUMN "signature_batch_id"',
        'ALTER TABLE "collaborators" DROP COLUMN "signing_mode"',
      ]);
    });
  });
});
