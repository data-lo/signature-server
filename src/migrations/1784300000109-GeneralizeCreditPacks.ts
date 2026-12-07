import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Generaliza la nomenclatura de los paquetes y tipos de créditos: un paquete ya no sólo acredita
 * documentos, también créditos biométricos.
 *
 * - `credit_type_enum`: `DOCUMENT_SIGNATURE` → `DOCUMENT` y `BIOMETRIC_SIGNATURE` → `BIOMETRIC`, con
 *   `ALTER TYPE ... RENAME VALUE`. Renombrar la etiqueta no reescribe filas: los lotes, reservas,
 *   paquetes y el ledger inmutable (`credit_ledger_entries`, cuyo trigger rechaza `UPDATE`)
 *   conservan su tipo tal cual. Los `DEFAULT`, los `CHECK` y los predicados de los índices
 *   parciales de `credit_lots` y `credit_reservations` guardan el valor por su OID, así que pasan a
 *   leerse con el nombre nuevo sin recrearlos.
 * - `document_credit_packs` → `credit_packs` y `documents_granted` → `quantity` (créditos que
 *   concede UNA unidad del paquete). Se renombra la tabla, no se copia: los ids, la relación 1:1
 *   con `catalog_items` y el tipo de crédito de cada paquete quedan intactos.
 * - Restricciones con nombres de la tabla nueva. La de cantidad positiva pasa a
 *   `CHK_credit_packs_quantity_positive` con la misma condición (`quantity > 0`). La PK, el
 *   `UNIQUE (catalog_item_id)` y la FK a `catalog_items` se localizan por tipo y columnas, porque
 *   según cómo se creó la tabla (migración 040 o `synchronize`) tienen nombres explícitos o
 *   generados por TypeORM.
 *
 * Las claves de idempotencia del ledger (`reserve:DOCUMENT_SIGNATURE:<doc>`, ...) NO cambian: son
 * texto persistido en una tabla inmutable y el código las sigue generando con el segmento
 * histórico (`RESERVATION_LEDGER_KEY_SEGMENT`).
 *
 * Todo corre en la transacción de la migración; `down` deshace exactamente lo mismo sin perder
 * filas.
 */
export class GeneralizeCreditPacks1784300000109 implements MigrationInterface {
  name = 'GeneralizeCreditPacks1784300000109';

  /**
   * Renombra los valores del enum, la tabla, la columna y las restricciones de los paquetes.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si no existen `credit_type_enum` con los valores anteriores o
   *   `document_credit_packs` con `documents_granted` (p. ej. si la migración ya se aplicó).
   *
   * @example
   * ```ts
   * await new GeneralizeCreditPacks1784300000109().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "credit_type_enum" RENAME VALUE 'DOCUMENT_SIGNATURE' TO 'DOCUMENT'`,
    );
    await queryRunner.query(
      `ALTER TYPE "credit_type_enum" RENAME VALUE 'BIOMETRIC_SIGNATURE' TO 'BIOMETRIC'`,
    );

    await queryRunner.query(
      `ALTER TABLE "document_credit_packs" RENAME TO "credit_packs"`,
    );
    await queryRunner.query(
      `ALTER TABLE "credit_packs" RENAME COLUMN "documents_granted" TO "quantity"`,
    );

    await this.renameConstraints(queryRunner, 'credit_packs', {
      check: 'CHK_credit_packs_quantity_positive',
      primaryKey: 'PK_credit_packs',
      unique: 'UQ_credit_packs_catalog_item',
      foreignKey: 'FK_credit_packs_catalog_item',
    });
  }

  /**
   * Revierte los nombres: valores del enum, tabla, columna y restricciones. No borra ni reescribe
   * filas.
   *
   * Las restricciones vuelven a los nombres explícitos de la migración 040, aunque la tabla
   * original los tuviera generados por TypeORM: el nombre no cambia el comportamiento.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si no existen `credit_packs` o los valores `DOCUMENT`/`BIOMETRIC`.
   *
   * @example
   * ```ts
   * await new GeneralizeCreditPacks1784300000109().down(queryRunner);
   * ```
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await this.renameConstraints(queryRunner, 'credit_packs', {
      check: 'CHK_document_credit_packs_documents',
      primaryKey: 'PK_document_credit_packs',
      unique: 'UQ_document_credit_packs_catalog_item',
      foreignKey: 'FK_document_credit_packs_catalog_item',
    });

    await queryRunner.query(
      `ALTER TABLE "credit_packs" RENAME COLUMN "quantity" TO "documents_granted"`,
    );
    await queryRunner.query(
      `ALTER TABLE "credit_packs" RENAME TO "document_credit_packs"`,
    );

    await queryRunner.query(
      `ALTER TYPE "credit_type_enum" RENAME VALUE 'BIOMETRIC' TO 'BIOMETRIC_SIGNATURE'`,
    );
    await queryRunner.query(
      `ALTER TYPE "credit_type_enum" RENAME VALUE 'DOCUMENT' TO 'DOCUMENT_SIGNATURE'`,
    );
  }

  /**
   * Renombra las cuatro restricciones de la tabla de paquetes, localizándolas por tipo y no por
   * nombre (el nombre actual depende de cómo se creó la tabla en cada entorno).
   *
   * La PK de Postgres arrastra el nombre de su índice al renombrarla, igual que el `UNIQUE`.
   *
   * @param queryRunner - Conexión de la migración.
   * @param table - Tabla de paquetes con su nombre ACTUAL.
   * @param names - Nombres finales de cada restricción.
   * @returns Nada.
   *
   * @throws {Error} Si la tabla no tiene exactamente una restricción de alguno de los cuatro tipos:
   *   renombrar a ciegas una equivocada dejaría el esquema peor que como estaba.
   *
   * @example
   * ```ts
   * await this.renameConstraints(queryRunner, 'credit_packs', {
   *   check: 'CHK_credit_packs_quantity_positive',
   *   primaryKey: 'PK_credit_packs',
   *   unique: 'UQ_credit_packs_catalog_item',
   *   foreignKey: 'FK_credit_packs_catalog_item',
   * });
   * ```
   */
  private async renameConstraints(
    queryRunner: QueryRunner,
    table: string,
    names: {
      check: string;
      primaryKey: string;
      unique: string;
      foreignKey: string;
    },
  ): Promise<void> {
    const kinds: Array<[string, string]> = [
      ['c', names.check],
      ['p', names.primaryKey],
      ['u', names.unique],
      ['f', names.foreignKey],
    ];

    for (const [kind, target] of kinds) {
      const rows: Array<{ conname: string }> = await queryRunner.query(
        `SELECT conname FROM pg_constraint
          WHERE conrelid = $1::regclass AND contype = $2`,
        [`"${table}"`, kind],
      );
      if (rows.length !== 1) {
        throw new Error(
          `Se esperaba exactamente una restricción de tipo '${kind}' en ${table} y hay ${rows.length}; ` +
            'revise el esquema antes de migrar.',
        );
      }
      if (rows[0].conname !== target) {
        await queryRunner.query(
          `ALTER TABLE "${table}" RENAME CONSTRAINT "${rows[0].conname}" TO "${target}"`,
        );
      }
    }
  }
}
