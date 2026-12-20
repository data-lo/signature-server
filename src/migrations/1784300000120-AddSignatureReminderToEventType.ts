import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Añade `notification.signature-reminder` al enum `events_event_type_enum`.
 *
 * Cada recordatorio de firma reservado registra su evento en la outbox (`events`) dentro de la
 * transacción que lo reserva (`ProcessDueRemindersUseCase`). Sin este valor el `INSERT` falla y,
 * como la outbox comparte la transacción, revertiría la reserva del lote entero.
 *
 * `ADD VALUE IF NOT EXISTS` para que sea idempotente, igual que `AddDocumentIndexToEventType`.
 * Postgres 12+ lo admite dentro de la transacción de la migración porque el valor nuevo no se usa
 * en esa misma transacción.
 *
 * El `down()` queda vacío a propósito: Postgres no sabe quitar un valor de un enum, y emularlo
 * —recrear el tipo sin ese valor— borraría las filas de `events` que ya lo usan.
 */
export class AddSignatureReminderToEventType1784300000120 implements MigrationInterface {
  name = 'AddSignatureReminderToEventType1784300000120';

  /**
   * Agrega el valor al enum, después de `notification.created`.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si no existe `events_event_type_enum`.
   *
   * @example
   * ```ts
   * await new AddSignatureReminderToEventType1784300000120().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."events_event_type_enum" ADD VALUE IF NOT EXISTS 'notification.signature-reminder' AFTER 'notification.created'`,
    );
  }

  /**
   * Sin reversa: ver el docblock de la clase.
   *
   * @returns Nada.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * await new AddSignatureReminderToEventType1784300000120().down();
   * ```
   */
  public async down(): Promise<void> {
    // Sin reversa: ver el docblock de la clase.
  }
}
