import type { QueryRunner } from 'typeorm';

import { RenameSigningAuthorizationToSigningMode1784300000117 } from '../1784300000117-RenameSigningAuthorizationToSigningMode';

/**
 * La migración se aplica de verdad sobre `signature_db` al arrancar el servidor (y ahí se
 * comprobaron los datos y la reversión). Aquí se fija el contrato del SQL: sólo renombra —
 * columna, tipo y valores—, así que los registros se conservan por construcción, y el `down`
 * deshace exactamente lo mismo en orden inverso.
 */
describe('RenameSigningAuthorizationToSigningMode1784300000117', () => {
  let queryRunner: { query: jest.Mock };
  let migration: RenameSigningAuthorizationToSigningMode1784300000117;

  beforeEach(() => {
    queryRunner = { query: jest.fn().mockResolvedValue(undefined) };
    migration = new RenameSigningAuthorizationToSigningMode1784300000117();
  });

  it('renombra el tipo, transforma los valores y renombra la columna', async () => {
    await migration.up(queryRunner as unknown as QueryRunner);

    expect(queryRunner.query.mock.calls).toEqual([
      [
        'ALTER TABLE "collaborators" RENAME COLUMN "signing_mode" TO "signing_scope"',
      ],
      [
        'ALTER TYPE "public"."collaborators_signing_authorization_enum" RENAME TO "collaborators_signing_mode_enum"',
      ],
      [
        `ALTER TYPE "public"."collaborators_signing_mode_enum" RENAME VALUE 'ACCOUNT_SESSION' TO 'WITH_ACCOUNT'`,
      ],
      [
        `ALTER TYPE "public"."collaborators_signing_mode_enum" RENAME VALUE 'GUEST_EMAIL_OTP' TO 'WITHOUT_ACCOUNT'`,
      ],
      [
        'ALTER TABLE "collaborators" RENAME COLUMN "signing_authorization" TO "signing_mode"',
      ],
    ]);
  });

  it('no copia, borra ni reescribe filas', async () => {
    await migration.up(queryRunner as unknown as QueryRunner);
    await migration.down(queryRunner as unknown as QueryRunner);

    for (const [sql] of queryRunner.query.mock.calls as [string][]) {
      expect(sql).not.toMatch(/\b(UPDATE|INSERT|DELETE|DROP|ADD)\b/);
    }
  });

  it('el down devuelve columna, valores y tipo a sus nombres anteriores, en orden inverso', async () => {
    await migration.down(queryRunner as unknown as QueryRunner);

    expect(queryRunner.query.mock.calls).toEqual([
      [
        'ALTER TABLE "collaborators" RENAME COLUMN "signing_mode" TO "signing_authorization"',
      ],
      [
        `ALTER TYPE "public"."collaborators_signing_mode_enum" RENAME VALUE 'WITHOUT_ACCOUNT' TO 'GUEST_EMAIL_OTP'`,
      ],
      [
        `ALTER TYPE "public"."collaborators_signing_mode_enum" RENAME VALUE 'WITH_ACCOUNT' TO 'ACCOUNT_SESSION'`,
      ],
      [
        'ALTER TYPE "public"."collaborators_signing_mode_enum" RENAME TO "collaborators_signing_authorization_enum"',
      ],
      [
        'ALTER TABLE "collaborators" RENAME COLUMN "signing_scope" TO "signing_mode"',
      ],
    ]);
  });

  it('conserva el nombre con el que TypeORM la registra', () => {
    expect(migration.name).toBe(
      'RenameSigningAuthorizationToSigningMode1784300000117',
    );
  });
});
