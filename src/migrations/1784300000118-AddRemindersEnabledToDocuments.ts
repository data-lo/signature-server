import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Agrega a `documents` la decisión del autor sobre los recordatorios de firma
 * (`reminders_enabled`).
 *
 * `NOT NULL DEFAULT false`: los documentos existentes quedan sin recordatorios, igual que uno
 * nuevo cuyo autor no opinó. Postgres agrega una columna con default constante sin reescribir la
 * tabla, así que no hace falta backfill aparte.
 */
export class AddRemindersEnabledToDocuments1784300000118 implements MigrationInterface {
  name = 'AddRemindersEnabledToDocuments1784300000118';

  /**
   * Crea la columna `documents.reminders_enabled` en `false`.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si `documents` ya tiene la columna.
   *
   * @example
   * ```ts
   * await new AddRemindersEnabledToDocuments1784300000118().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "documents" ADD "reminders_enabled" boolean NOT NULL DEFAULT false`,
    );
  }

  /**
   * Quita la columna; la decisión de cada documento se pierde.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si `documents` no tiene la columna.
   *
   * @example
   * ```ts
   * await new AddRemindersEnabledToDocuments1784300000118().down(queryRunner);
   * ```
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "documents" DROP COLUMN "reminders_enabled"`,
    );
  }
}
