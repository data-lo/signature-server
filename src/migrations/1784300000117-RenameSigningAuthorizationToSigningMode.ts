import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Renombra `collaborators.signing_authorization` a `signing_mode` y su tipo enum, y transforma
 * sus valores:
 *
 * | Antes             | Ahora             |
 * | ----------------- | ----------------- |
 * | `ACCOUNT_SESSION` | `WITH_ACCOUNT`    |
 * | `GUEST_EMAIL_OTP` | `WITHOUT_ACCOUNT` |
 *
 * Todo es renombre: `RENAME COLUMN`, `RENAME TO` y `RENAME VALUE` sólo cambian el catálogo de
 * Postgres. No se copia ni se reescribe ninguna fila, así que cada colaborador conserva su
 * modalidad (y los `NULL` de quienes no han firmado, o firmaron antes de
 * `CreateGuestSigningAccesses`, siguen en `NULL`).
 *
 * El tipo pasa a `collaborators_signing_mode_enum`, el nombre que TypeORM deriva de la columna.
 *
 * Los eventos de auditoría ya registrados en Mongo no se tocan: llevan `signingAuthorization` con
 * los valores viejos, y reescribirlos rompería sus hashes de integridad (ver
 * `AuditDocument.signingAuthorization`).
 */
export class RenameSigningAuthorizationToSigningMode1784300000117 implements MigrationInterface {
  name = 'RenameSigningAuthorizationToSigningMode1784300000117';

  /**
   * Renombra el tipo, sus valores y la columna.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si no existe `collaborators_signing_authorization_enum` o alguno de
   *   sus valores, o si `collaborators` no tiene la columna de firma individual o en lote.
   *
   * @example
   * ```ts
   * await new RenameSigningAuthorizationToSigningMode1784300000117().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    // La migración 116 ya usó signing_mode para la firma individual o en lote.
    await queryRunner.query(
      `ALTER TABLE "collaborators" RENAME COLUMN "signing_mode" TO "signing_scope"`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."collaborators_signing_authorization_enum" RENAME TO "collaborators_signing_mode_enum"`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."collaborators_signing_mode_enum" RENAME VALUE 'ACCOUNT_SESSION' TO 'WITH_ACCOUNT'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."collaborators_signing_mode_enum" RENAME VALUE 'GUEST_EMAIL_OTP' TO 'WITHOUT_ACCOUNT'`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" RENAME COLUMN "signing_authorization" TO "signing_mode"`,
    );
  }

  /**
   * Devuelve la columna, los valores y el tipo a sus nombres anteriores, en orden inverso.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si la columna, el tipo o sus valores no tienen los nombres nuevos.
   *
   * @example
   * ```ts
   * await new RenameSigningAuthorizationToSigningMode1784300000117().down(queryRunner);
   * ```
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "collaborators" RENAME COLUMN "signing_mode" TO "signing_authorization"`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."collaborators_signing_mode_enum" RENAME VALUE 'WITHOUT_ACCOUNT' TO 'GUEST_EMAIL_OTP'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."collaborators_signing_mode_enum" RENAME VALUE 'WITH_ACCOUNT' TO 'ACCOUNT_SESSION'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."collaborators_signing_mode_enum" RENAME TO "collaborators_signing_authorization_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "collaborators" RENAME COLUMN "signing_scope" TO "signing_mode"`,
    );
  }
}
