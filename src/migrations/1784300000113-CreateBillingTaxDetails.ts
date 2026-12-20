import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Crea `billing_tax_details`, la tabla de `BillingTaxDetailsEntity`: los datos fiscales con los
 * que el equipo interno factura a un perfil de facturación (cuenta personal u organización).
 *
 * - `PK_billing_tax_details` sobre `id` (uuid generado).
 * - `UQ_billing_tax_details_billing_profile_id`: cero o un registro por perfil. El índice de la
 *   restricción es también el de la búsqueda por perfil, así que no hace falta otro.
 * - `FK_billing_tax_details_billing_profile_id` con `ON DELETE CASCADE`: borrar el perfil (que a
 *   su vez cae con su cuenta u organización) borra sus datos fiscales.
 * - `CHK_billing_tax_details_legal_name_not_blank`: el nombre no puede quedar en blanco.
 * - `CHK_billing_tax_details_tax_id_matches_person_type`: RFC de 13 para persona física y de 12
 *   para persona moral, en mayúsculas.
 * - `CHK_billing_tax_details_tax_postal_code_format`: cinco dígitos.
 *
 * Las claves de régimen y de uso de CFDI no se restringen aquí: el catálogo del SAT cambia por
 * revisiones del Anexo 20 y vive en código (`sat-tax-catalogs.ts`). Sin backfill: el registro
 * nace cuando el cliente captura sus datos.
 */
export class CreateBillingTaxDetails1784300000113 implements MigrationInterface {
  name = 'CreateBillingTaxDetails1784300000113';

  /**
   * Crea el enum del tipo de persona, la tabla y sus restricciones.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si la tabla o el enum ya existen, o no existe `billing_profiles`.
   *
   * @example
   * ```ts
   * await new CreateBillingTaxDetails1784300000113().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "billing_tax_person_type_enum" AS ENUM ('NATURAL_PERSON', 'LEGAL_PERSON')`,
    );
    await queryRunner.query(`
      CREATE TABLE "billing_tax_details" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "billing_profile_id" uuid NOT NULL,
        "legal_name" character varying(254) NOT NULL,
        "tax_id" character varying(13) NOT NULL,
        "person_type" "billing_tax_person_type_enum" NOT NULL,
        "invoice_purpose" character varying(3) NOT NULL,
        "tax_regime_code" character varying(3) NOT NULL,
        "tax_postal_code" character varying(5) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_billing_tax_details" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_billing_tax_details_billing_profile_id" UNIQUE ("billing_profile_id"),
        CONSTRAINT "CHK_billing_tax_details_legal_name_not_blank" CHECK (btrim("legal_name") <> ''),
        CONSTRAINT "CHK_billing_tax_details_tax_id_matches_person_type" CHECK (
          ("person_type" = 'NATURAL_PERSON' AND "tax_id" ~ '^[A-ZÑ&]{4}[0-9]{6}[A-Z0-9]{3}$')
          OR ("person_type" = 'LEGAL_PERSON' AND "tax_id" ~ '^[A-ZÑ&]{3}[0-9]{6}[A-Z0-9]{3}$')
        ),
        CONSTRAINT "CHK_billing_tax_details_tax_postal_code_format" CHECK ("tax_postal_code" ~ '^[0-9]{5}$'),
        CONSTRAINT "FK_billing_tax_details_billing_profile_id"
          FOREIGN KEY ("billing_profile_id") REFERENCES "billing_profiles"("id") ON DELETE CASCADE
      )
    `);
  }

  /**
   * Borra la tabla y el enum.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si la tabla o el enum no existen.
   *
   * @example
   * ```ts
   * await new CreateBillingTaxDetails1784300000113().down(queryRunner);
   * ```
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "billing_tax_details"`);
    await queryRunner.query(`DROP TYPE "billing_tax_person_type_enum"`);
  }
}
