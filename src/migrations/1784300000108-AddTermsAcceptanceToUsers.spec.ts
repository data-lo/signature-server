import type { QueryRunner } from 'typeorm';

import { AddTermsAcceptanceToUsers1784300000108 } from './1784300000108-AddTermsAcceptanceToUsers';

/**
 * La migración se aplica de verdad sobre `signature_db` al arrancar el servidor; aquí se fija el
 * contrato del SQL: dos columnas nulables SIN `DEFAULT` (los usuarios existentes quedan en `NULL`
 * y la tabla no se reescribe) y un `down` que elimina exactamente esas dos.
 */
describe('AddTermsAcceptanceToUsers1784300000108', () => {
  let queryRunner: { query: jest.Mock };
  let migration: AddTermsAcceptanceToUsers1784300000108;

  beforeEach(() => {
    queryRunner = { query: jest.fn().mockResolvedValue(undefined) };
    migration = new AddTermsAcceptanceToUsers1784300000108();
  });

  it('agrega terms_accepted_at y terms_version nulables y sin valor por defecto', async () => {
    await migration.up(queryRunner as unknown as QueryRunner);

    expect(queryRunner.query.mock.calls).toEqual([
      [
        'ALTER TABLE "users" ADD COLUMN "terms_accepted_at" TIMESTAMP WITH TIME ZONE NULL, ADD COLUMN "terms_version" character varying NULL',
      ],
    ]);
    expect(queryRunner.query.mock.calls[0][0]).not.toMatch(/DEFAULT|NOT NULL/);
  });

  it('el down elimina las dos columnas', async () => {
    await migration.down(queryRunner as unknown as QueryRunner);

    expect(queryRunner.query.mock.calls).toEqual([
      [
        'ALTER TABLE "users" DROP COLUMN "terms_version", DROP COLUMN "terms_accepted_at"',
      ],
    ]);
  });

  it('conserva el nombre con el que TypeORM la registra', () => {
    expect(migration.name).toBe('AddTermsAcceptanceToUsers1784300000108');
  });
});
