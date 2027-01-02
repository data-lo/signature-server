import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Garantiza que el rol de sistema OWNER tenga `BILLING.READ` y `BILLING.MANAGE` (alcance `ANY`),
 * de los que ahora dependen también los datos fiscales (`/billing/tax-details`).
 *
 * En una base sembrada con `npm run seed:static-permissions` ya los tiene: esta migración es para
 * los entornos donde el despliegue no corre el seed. Todo es idempotente (`WHERE NOT EXISTS`):
 * crea lo que falte —el rol OWNER, el recurso `BILLING`, las acciones `READ` y `MANAGE`, los dos
 * permisos y su asignación— y no toca lo que ya existe, ni a ningún otro rol.
 *
 * Las descripciones de los dos permisos viven en código (`STATIC_PERMISSION_CATALOG`), no en
 * `permissions`, así que la mención de los datos fiscales no requiere SQL.
 */
export class EnsureOwnerBillingPermissions1784300000114 implements MigrationInterface {
  name = 'EnsureOwnerBillingPermissions1784300000114';

  /**
   * Crea, si faltan, el rol OWNER, el recurso, las acciones, los permisos y su asignación a OWNER.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si no existen las tablas del catálogo de permisos.
   *
   * @example
   * ```ts
   * await new EnsureOwnerBillingPermissions1784300000114().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "roles" ("name", "is_system_role", "organization_id")
      SELECT 'OWNER', true, NULL
      WHERE NOT EXISTS (
        SELECT 1 FROM "roles" WHERE "name" = 'OWNER' AND "is_system_role" = true
      )
    `);

    await queryRunner.query(`
      INSERT INTO "resources" ("key", "description")
      SELECT 'BILLING', 'PLAN, PAGOS Y SUSCRIPCIÓN DE LA ORGANIZACIÓN'
      WHERE NOT EXISTS (SELECT 1 FROM "resources" WHERE "key" = 'BILLING')
    `);

    for (const [action, description] of [
      ['READ', 'CONSULTAR UN RECURSO EXISTENTE'],
      ['MANAGE', 'ADMINISTRAR UN RECURSO Y SU CONFIGURACIÓN'],
    ]) {
      await queryRunner.query(
        `
        INSERT INTO "actions" ("key", "description")
        SELECT $1::varchar, $2::varchar
        WHERE NOT EXISTS (SELECT 1 FROM "actions" WHERE "key" = $1::varchar)
      `,
        [action, description],
      );
    }

    await queryRunner.query(`
      INSERT INTO "permissions" ("resource_id", "action_id", "scope")
      SELECT "resource"."id", "action"."id", 'ANY'
      FROM "resources" "resource", "actions" "action"
      WHERE "resource"."key" = 'BILLING'
        AND "action"."key" IN ('READ', 'MANAGE')
        AND NOT EXISTS (
          SELECT 1 FROM "permissions" "existing"
          WHERE "existing"."resource_id" = "resource"."id"
            AND "existing"."action_id" = "action"."id"
            AND "existing"."scope" = 'ANY'
        )
    `);

    await queryRunner.query(`
      INSERT INTO "role_permissions" ("role_id", "permission_id")
      SELECT "role"."id", "permission"."id"
      FROM "roles" "role"
      JOIN "permissions" "permission" ON true
      JOIN "resources" "resource" ON "resource"."id" = "permission"."resource_id"
      JOIN "actions" "action" ON "action"."id" = "permission"."action_id"
      WHERE "role"."name" = 'OWNER'
        AND "role"."is_system_role" = true
        AND "resource"."key" = 'BILLING'
        AND "action"."key" IN ('READ', 'MANAGE')
        AND "permission"."scope" = 'ANY'
        AND NOT EXISTS (
          SELECT 1 FROM "role_permissions" "existing"
          WHERE "existing"."role_id" = "role"."id"
            AND "existing"."permission_id" = "permission"."id"
        )
    `);
  }

  /**
   * No revierte nada, a propósito.
   *
   * El `up` sólo completa lo que faltaba, y no deja rastro de qué filas creó él y cuáles ya
   * existían (en una base sembrada, todas existían). Borrar las asignaciones al revertir le
   * quitaría al OWNER la facturación que tenía desde antes de esta migración.
   *
   * @returns Nada.
   * @throws Nunca lanza.
   *
   * @example
   * ```ts
   * await new EnsureOwnerBillingPermissions1784300000114().down(); // sin efecto
   * ```
   */
  public async down(): Promise<void> {
    // Sin efecto: ver el docblock.
  }
}
