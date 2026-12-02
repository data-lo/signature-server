import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Crea `signing_setup_reminders`, la tabla de `SigningSetupReminderEntity`: el estado de los
 * recordatorios de configuración de firma, una fila por usuario.
 *
 * - `PK_signing_setup_reminders` sobre `user_id`: una fila por usuario. El proceso programado la
 *   crea con `ON CONFLICT DO NOTHING`.
 * - `CHK_signing_setup_reminders_counts`: contadores no negativos.
 * - `FK_signing_setup_reminders_user_id` con `ON DELETE CASCADE`: borrar el usuario borra su fila.
 *
 * Sin índices extra: la búsqueda de pendientes parte de `users` (filtra por estado de la
 * credencial) y entra aquí por la llave primaria. No hay backfill: el proceso crea las filas.
 */
export class CreateSigningSetupReminders1784300000106 implements MigrationInterface {
  name = 'CreateSigningSetupReminders1784300000106';

  /**
   * Crea la tabla y sus restricciones.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si la tabla ya existe o no existe `users`.
   *
   * @example
   * ```ts
   * await new CreateSigningSetupReminders1784300000106().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "signing_setup_reminders" (
        "user_id" uuid NOT NULL,
        "last_sent_at" TIMESTAMP WITH TIME ZONE,
        "sent_count" integer NOT NULL DEFAULT 0,
        "failure_count" integer NOT NULL DEFAULT 0,
        "last_failed_at" TIMESTAMP WITH TIME ZONE,
        "next_attempt_at" TIMESTAMP WITH TIME ZONE,
        "lease_token" uuid,
        "lease_expires_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_signing_setup_reminders" PRIMARY KEY ("user_id"),
        CONSTRAINT "CHK_signing_setup_reminders_counts" CHECK ("sent_count" >= 0 AND "failure_count" >= 0),
        CONSTRAINT "FK_signing_setup_reminders_user_id"
          FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);
  }

  /**
   * Borra la tabla.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si la tabla no existe.
   *
   * @example
   * ```ts
   * await new CreateSigningSetupReminders1784300000106().down(queryRunner);
   * ```
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "signing_setup_reminders"`);
  }
}
