import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Agrega a `users` el registro de aceptación de los términos: cuándo los aceptó el usuario
 * (`terms_accepted_at`) y qué versión aceptó (`terms_version`).
 *
 * - **Ambas nulables y sin valor por defecto (`NULL`).** `NULL` significa "no hay registro de que
 *   haya aceptado ninguna versión". Los usuarios existentes quedan así: no se inventa una
 *   aceptación que nadie registró, y `ADD COLUMN` sin `DEFAULT` no reescribe la tabla.
 * - **`timestamptz`** para la fecha: es un instante con valor de evidencia, y sin zona horaria su
 *   lectura dependería de la configuración del servidor que la escriba.
 * - **`varchar` sin longitud** para la versión: el formato (`2026-12`, `v3.1`, un hash) lo decide
 *   quien publique los términos, y un límite arbitrario sólo causaría rechazos.
 *
 * Revertir elimina las dos columnas y, con ellas, los registros de aceptación guardados.
 *
 * Numerada 108 porque 104 a 107 ya las reclaman otras ramas y están aplicadas en `signature_db`.
 *
 * @example
 * ```sql
 * SELECT id, terms_accepted_at, terms_version FROM users WHERE terms_version IS NULL;
 * ```
 */
export class AddTermsAcceptanceToUsers1784300000108 implements MigrationInterface {
  name = 'AddTermsAcceptanceToUsers1784300000108';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "terms_accepted_at" TIMESTAMP WITH TIME ZONE NULL, ADD COLUMN "terms_version" character varying NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN "terms_version", DROP COLUMN "terms_accepted_at"`,
    );
  }
}
