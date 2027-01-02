import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Crea `reminder_schedules`, la tabla de `ReminderScheduleEntity`: la programación de los
 * recordatorios de firma de un documento, una fila por participación (colaborador).
 *
 * - `PK_reminder_schedules` sobre `collaborator_id`: una programación por participación. El
 *   colaborador ya identifica el documento, así que no hay `document_id` aparte. Sigue el patrón de
 *   `CreateSigningSetupReminders` (llave primaria = dueño de la fila).
 * - `CHK_reminder_schedules_counts`: contadores no negativos.
 * - `FK_reminder_schedules_collaborator_id` con `ON DELETE CASCADE`: borrar el colaborador (o el
 *   documento, que cae en cascada a sus colaboradores) borra su programación.
 * - `IDX_reminder_schedules_next_attempt_at` (parcial, `next_attempt_at IS NOT NULL`): las
 *   programaciones pendientes. Una programación finalizada deja `next_attempt_at` en `NULL` y sale
 *   del índice.
 *
 * No hay backfill: los documentos existentes nacieron con `reminders_enabled = false`.
 */
export class CreateReminderSchedules1784300000119 implements MigrationInterface {
  name = 'CreateReminderSchedules1784300000119';

  /**
   * Crea la tabla, sus restricciones y el índice de pendientes.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si la tabla ya existe o no existe `collaborators`.
   *
   * @example
   * ```ts
   * await new CreateReminderSchedules1784300000119().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "reminder_schedules" (
        "collaborator_id" uuid NOT NULL,
        "invited_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "next_attempt_at" TIMESTAMP WITH TIME ZONE,
        "last_sent_at" TIMESTAMP WITH TIME ZONE,
        "sent_count" integer NOT NULL DEFAULT 0,
        "failure_count" integer NOT NULL DEFAULT 0,
        "lease_token" uuid,
        "lease_expires_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_reminder_schedules" PRIMARY KEY ("collaborator_id"),
        CONSTRAINT "CHK_reminder_schedules_counts" CHECK ("sent_count" >= 0 AND "failure_count" >= 0),
        CONSTRAINT "FK_reminder_schedules_collaborator_id"
          FOREIGN KEY ("collaborator_id") REFERENCES "collaborators"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_reminder_schedules_next_attempt_at"
        ON "reminder_schedules" ("next_attempt_at")
        WHERE "next_attempt_at" IS NOT NULL
    `);
  }

  /**
   * Borra la tabla (y con ella su índice y restricciones).
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si la tabla no existe.
   *
   * @example
   * ```ts
   * await new CreateReminderSchedules1784300000119().down(queryRunner);
   * ```
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "reminder_schedules"`);
  }
}
