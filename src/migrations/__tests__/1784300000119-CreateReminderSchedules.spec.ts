import type { QueryRunner } from 'typeorm';

import { CreateReminderSchedules1784300000119 } from '../1784300000119-CreateReminderSchedules';

/**
 * La migración se aplica de verdad sobre `signature_db` al arrancar el servidor. Aquí se fija el
 * contrato del SQL: llave primaria sobre el colaborador, cascada al borrarlo, contadores no
 * negativos e índice parcial de pendientes.
 */
describe('CreateReminderSchedules1784300000119', () => {
  let queryRunner: { query: jest.Mock };
  let migration: CreateReminderSchedules1784300000119;

  beforeEach(() => {
    queryRunner = { query: jest.fn().mockResolvedValue(undefined) };
    migration = new CreateReminderSchedules1784300000119();
  });

  const upSql = async () => {
    await migration.up(queryRunner as unknown as QueryRunner);
    return (queryRunner.query.mock.calls as [string][]).map(([sql]) =>
      sql.replace(/\s+/g, ' ').trim(),
    );
  };

  it('usa el colaborador como llave primaria y borra la programación en cascada', async () => {
    const [createTable] = await upSql();

    expect(createTable).toContain('CREATE TABLE "reminder_schedules"');
    expect(createTable).toContain(
      'CONSTRAINT "PK_reminder_schedules" PRIMARY KEY ("collaborator_id")',
    );
    expect(createTable).toContain(
      'FOREIGN KEY ("collaborator_id") REFERENCES "collaborators"("id") ON DELETE CASCADE',
    );
    expect(createTable).not.toContain('document_id');
  });

  it('declara las columnas del modelo con su nulabilidad y defaults', async () => {
    const [createTable] = await upSql();

    for (const column of [
      '"invited_at" TIMESTAMP WITH TIME ZONE NOT NULL',
      '"next_attempt_at" TIMESTAMP WITH TIME ZONE,',
      '"last_sent_at" TIMESTAMP WITH TIME ZONE,',
      '"sent_count" integer NOT NULL DEFAULT 0',
      '"failure_count" integer NOT NULL DEFAULT 0',
      '"lease_token" uuid,',
      '"lease_expires_at" TIMESTAMP WITH TIME ZONE,',
      '"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()',
      '"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()',
    ]) {
      expect(createTable).toContain(column);
    }
    expect(createTable).toContain(
      'CHECK ("sent_count" >= 0 AND "failure_count" >= 0)',
    );
  });

  it('indexa sólo las programaciones con próxima ejecución', async () => {
    const [, createIndex] = await upSql();

    expect(createIndex).toBe(
      'CREATE INDEX "IDX_reminder_schedules_next_attempt_at" ON "reminder_schedules" ("next_attempt_at") WHERE "next_attempt_at" IS NOT NULL',
    );
  });

  it('el down borra la tabla', async () => {
    await migration.down(queryRunner as unknown as QueryRunner);

    expect(queryRunner.query.mock.calls).toEqual([
      ['DROP TABLE "reminder_schedules"'],
    ]);
  });
});
