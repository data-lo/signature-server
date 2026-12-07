import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Ata las preferencias de documento (hoy, el archivado) a la CUENTA desde la que se decidieron, y
 * no sólo a la persona.
 *
 * **El bug.** Un documento de organización en el que un miembro también participa —lo más común:
 * quien lo crea se pone a sí mismo como firmante— aparece en dos listados de esa persona: en el de
 * la organización (es de ella) y en el de su cuenta personal (ahí se ancla su participación). Las
 * dos visibilidades son legítimas, pero la preferencia colgaba sólo de `(document_id, user_id)`,
 * así que archivarlo desde una cuenta lo escondía también en la otra. Desde que el listado se
 * aísla por cuenta activa (`X-Account-Id`), cada cuenta es una bandeja distinta, y ordenar una no
 * puede mover la otra.
 *
 * **Qué cambia.**
 * - Columna `account_id` (NOT NULL, FK a `accounts` con `ON DELETE CASCADE`): la cuenta activa
 *   desde la que se archivó. `user_id` se conserva: la preferencia sigue siendo de una persona y
 *   su `CASCADE` al borrar el usuario no cambia.
 * - La unicidad pasa de `(document_id, user_id)` a `(document_id, account_id)`. Una cuenta
 *   pertenece a un solo usuario, así que esto sigue garantizando "una preferencia por persona y
 *   contexto", y es la clave del `upsert` de `ArchiveCompletedDocumentUseCase`.
 * - El índice de la bandeja pasa de `(user_id, archived_at)` a `(account_id, archived_at)`, que es
 *   lo que filtra ahora `GetDocumentsUseCase`.
 *
 * **Backfill: nadie ve reaparecer un documento.** Una fila previa significaba "archivado en todas
 * mis cuentas", así que se replica en cada cuenta del usuario (personal y membresías, también las
 * que dejó) y después se borra la original. Las copias en cuentas donde el documento no es
 * visible no estorban: el listado aplica la visibilidad antes que el archivo.
 *
 * Numerada 107 porque 104, 105 y 106 ya las reclaman otras ramas y están aplicadas en
 * `signature_db`.
 *
 * @example
 * ```sql
 * -- Lo que archivó la cuenta activa
 * SELECT document_id FROM document_user_preferences
 *  WHERE account_id = '<accountId>' AND archived_at IS NOT NULL;
 * ```
 */
export class ScopeDocumentPreferencesToAccount1784300000107 implements MigrationInterface {
  name = 'ScopeDocumentPreferencesToAccount1784300000107';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "document_user_preferences" ADD COLUMN "account_id" uuid`,
    );

    // Antes de replicar: con la unicidad por (documento, usuario) en pie, la copia para la segunda
    // cuenta del mismo usuario chocaría contra la fila original.
    await queryRunner.query(`
      ALTER TABLE "document_user_preferences"
        DROP CONSTRAINT IF EXISTS "UQ_document_user_preferences_document_user"
    `);

    await queryRunner.query(`
      INSERT INTO "document_user_preferences"
        ("document_id", "user_id", "account_id", "archived_at", "created_at", "updated_at")
      SELECT p."document_id", p."user_id", a."id", p."archived_at", p."created_at", p."updated_at"
        FROM "document_user_preferences" p
        JOIN "accounts" a ON a."user_id" = p."user_id"
       WHERE p."account_id" IS NULL
    `);

    await queryRunner.query(
      `DELETE FROM "document_user_preferences" WHERE "account_id" IS NULL`,
    );

    await queryRunner.query(
      `ALTER TABLE "document_user_preferences" ALTER COLUMN "account_id" SET NOT NULL`,
    );

    await queryRunner.query(`
      ALTER TABLE "document_user_preferences"
        ADD CONSTRAINT "FK_document_user_preferences_account"
        FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE
    `);

    await queryRunner.query(`
      ALTER TABLE "document_user_preferences"
        ADD CONSTRAINT "UQ_document_user_preferences_document_account"
        UNIQUE ("document_id", "account_id")
    `);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_document_user_preferences_user_archived"`,
    );
    await queryRunner.query(`
      CREATE INDEX "IDX_document_user_preferences_account_archived"
        ON "document_user_preferences" ("account_id", "archived_at")
    `);
  }

  /**
   * Vuelve a una preferencia por persona. Al colapsar las de varias cuentas se queda la fecha de
   * archivado más reciente: si se archivó en alguna cuenta, queda archivado en todas, que es lo
   * que significaba la fila antes de esta migración.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_document_user_preferences_account_archived"`,
    );
    await queryRunner.query(`
      ALTER TABLE "document_user_preferences"
        DROP CONSTRAINT IF EXISTS "UQ_document_user_preferences_document_account"
    `);
    await queryRunner.query(`
      ALTER TABLE "document_user_preferences"
        DROP CONSTRAINT IF EXISTS "FK_document_user_preferences_account"
    `);

    await queryRunner.query(`
      UPDATE "document_user_preferences" p
         SET "archived_at" = m."archived_at"
        FROM (
          SELECT "document_id", "user_id", MAX("archived_at") AS "archived_at"
            FROM "document_user_preferences"
           GROUP BY "document_id", "user_id"
        ) m
       WHERE m."document_id" = p."document_id" AND m."user_id" = p."user_id"
    `);
    await queryRunner.query(`
      DELETE FROM "document_user_preferences" p
       USING "document_user_preferences" q
       WHERE p."document_id" = q."document_id"
         AND p."user_id" = q."user_id"
         AND p."id" > q."id"
    `);

    await queryRunner.query(
      `ALTER TABLE "document_user_preferences" DROP COLUMN "account_id"`,
    );
    await queryRunner.query(`
      ALTER TABLE "document_user_preferences"
        ADD CONSTRAINT "UQ_document_user_preferences_document_user"
        UNIQUE ("document_id", "user_id")
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_document_user_preferences_user_archived"
        ON "document_user_preferences" ("user_id", "archived_at")
    `);
  }
}
