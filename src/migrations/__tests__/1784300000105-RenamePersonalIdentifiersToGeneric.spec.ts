import type { QueryRunner } from 'typeorm';

import { RenamePersonalIdentifiersToGeneric1784300000105 } from '../1784300000105-RenamePersonalIdentifiersToGeneric';

/**
 * La migración se aplica de verdad sobre `signature_db` al arrancar el servidor. Aquí se fija el
 * contrato del SQL: los identificadores se RENOMBRAN (no se crean columnas nuevas ni se copian
 * valores, así que los datos existentes se conservan por construcción), `country` nace con `MX`
 * en todas las fichas y el `down` deshace exactamente eso en orden inverso.
 */
describe('RenamePersonalIdentifiersToGeneric1784300000105', () => {
  let queryRunner: { query: jest.Mock };
  let migration: RenamePersonalIdentifiersToGeneric1784300000105;

  beforeEach(() => {
    queryRunner = { query: jest.fn().mockResolvedValue(undefined) };
    migration = new RenamePersonalIdentifiersToGeneric1784300000105();
  });

  it('renombra curp y rfc sin copiar ni borrar columnas, y agrega country con MX', async () => {
    await migration.up(queryRunner as unknown as QueryRunner);

    expect(queryRunner.query.mock.calls).toEqual([
      [
        'ALTER TABLE "personal_information" RENAME COLUMN "curp" TO "national_id"',
      ],
      ['ALTER TABLE "personal_information" RENAME COLUMN "rfc" TO "tax_id"'],
      [
        `ALTER TABLE "personal_information" ADD "country" character(2) NOT NULL DEFAULT 'MX'`,
      ],
      [
        `ALTER TABLE "personal_information" ADD CONSTRAINT "CHK_personal_information_country" CHECK ("country" ~ '^[A-Z]{2}$')`,
      ],
    ]);
  });

  it('no ejecuta ningún UPDATE, DROP COLUMN ni INSERT al subir', async () => {
    await migration.up(queryRunner as unknown as QueryRunner);

    const statements = queryRunner.query.mock.calls.map(([sql]) => sql);
    for (const sql of statements) {
      expect(sql).not.toMatch(/\b(UPDATE|INSERT|DROP COLUMN)\b/);
    }
  });

  it('el down quita country y devuelve los nombres anteriores, en orden inverso', async () => {
    await migration.down(queryRunner as unknown as QueryRunner);

    expect(queryRunner.query.mock.calls).toEqual([
      [
        'ALTER TABLE "personal_information" DROP CONSTRAINT "CHK_personal_information_country"',
      ],
      ['ALTER TABLE "personal_information" DROP COLUMN "country"'],
      ['ALTER TABLE "personal_information" RENAME COLUMN "tax_id" TO "rfc"'],
      [
        'ALTER TABLE "personal_information" RENAME COLUMN "national_id" TO "curp"',
      ],
    ]);
  });

  it('conserva el nombre con el que TypeORM la registra', () => {
    expect(migration.name).toBe(
      'RenamePersonalIdentifiersToGeneric1784300000105',
    );
  });
});
