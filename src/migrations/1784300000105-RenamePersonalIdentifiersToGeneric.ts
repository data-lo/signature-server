import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Identificadores personales genéricos en `personal_information`, para admitir personas de otros
 * países además de México.
 *
 * 1. `curp` → `national_id` y `rfc` → `tax_id`. Son `ALTER TABLE ... RENAME COLUMN`: Postgres
 *    renombra en el catálogo sin reescribir la tabla, así que **los valores existentes se conservan
 *    por construcción**. Las columnas no tienen índices ni constraints propios (la unicidad del
 *    RFC la cuida la aplicación), así que no hay nada más que renombrar.
 * 2. `country`: país (ISO 3166-1 alfa-2) que emitió esos identificadores y que decide cómo se
 *    validan. `NOT NULL DEFAULT 'MX'`: todas las fichas existentes son mexicanas (se registraron con
 *    CURP y RFC), y un `CHECK` exige dos letras mayúsculas.
 *
 * Mismo criterio que `RenameOrganizationRfcToTaxId1784300000067` con `organizations.tax_id`.
 */
export class RenamePersonalIdentifiersToGeneric1784300000105 implements MigrationInterface {
  name = 'RenamePersonalIdentifiersToGeneric1784300000105';

  /**
   * Renombra las dos columnas conservando sus valores y agrega `country` con `MX` en todas las
   * fichas existentes.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si `personal_information.curp` o `rfc` no existen con ese nombre, o
   *   si `country` ya existe.
   *
   * @example
   * ```ts
   * await new RenamePersonalIdentifiersToGeneric1784300000105().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "personal_information" RENAME COLUMN "curp" TO "national_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_information" RENAME COLUMN "rfc" TO "tax_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_information" ADD "country" character(2) NOT NULL DEFAULT 'MX'`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_information" ADD CONSTRAINT "CHK_personal_information_country" CHECK ("country" ~ '^[A-Z]{2}$')`,
    );
  }

  /**
   * Quita `country` y devuelve las columnas a sus nombres anteriores, con los valores intactos.
   * Los identificadores de otros países se quedan en `curp`/`rfc` tal cual.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si las columnas ya no existen con los nombres nuevos.
   *
   * @example
   * ```ts
   * await new RenamePersonalIdentifiersToGeneric1784300000105().down(queryRunner);
   * ```
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "personal_information" DROP CONSTRAINT "CHK_personal_information_country"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_information" DROP COLUMN "country"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_information" RENAME COLUMN "tax_id" TO "rfc"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_information" RENAME COLUMN "national_id" TO "curp"`,
    );
  }
}
