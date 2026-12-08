import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tipo de documento de identidad verificado por Didit, para sellar firmas simples hechas con
 * pasaporte (una sola imagen) además de con INE (frontal y trasera).
 *
 * 1. `personal_information.identity_document_type`: `NATIONAL_ID`, `PASSPORT` o `NULL` (sin
 *    verificación con imágenes, o tipo que Signature no reconoce). Un `CHECK` limita los valores.
 * 2. **Backfill:** hasta ahora sólo se aceptaba la INE y el guardado exigía las dos caras, así que
 *    toda ficha con ambas llaves es `NATIONAL_ID`. Las que no tienen llaves quedan en `NULL`.
 */
export class AddIdentityDocumentTypeToPersonalInformation1784300000104 implements MigrationInterface {
  name = 'AddIdentityDocumentTypeToPersonalInformation1784300000104';

  /**
   * Agrega la columna con su `CHECK` y marca como INE las fichas con las dos imágenes guardadas.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si no existe `personal_information` o la columna ya existe.
   *
   * @example
   * ```ts
   * await new AddIdentityDocumentTypeToPersonalInformation1784300000104().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "personal_information" ADD "identity_document_type" character varying(20)`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_information" ADD CONSTRAINT "CHK_personal_information_identity_document_type" CHECK ("identity_document_type" IN ('NATIONAL_ID', 'PASSPORT'))`,
    );
    await queryRunner.query(
      `UPDATE "personal_information" SET "identity_document_type" = 'NATIONAL_ID' WHERE "front_image_key" IS NOT NULL AND "back_image_key" IS NOT NULL`,
    );
  }

  /**
   * Quita la columna y su `CHECK`. Las fichas de pasaporte conservan su llave frontal sin tipo.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si la columna no existe.
   *
   * @example
   * ```ts
   * await new AddIdentityDocumentTypeToPersonalInformation1784300000104().down(queryRunner);
   * ```
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "personal_information" DROP CONSTRAINT "CHK_personal_information_identity_document_type"`,
    );
    await queryRunner.query(
      `ALTER TABLE "personal_information" DROP COLUMN "identity_document_type"`,
    );
  }
}
