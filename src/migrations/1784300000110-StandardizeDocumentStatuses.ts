import { Logger } from '@nestjs/common';
import { MigrationInterface, QueryRunner } from 'typeorm';

/** Estados del documento después de esta migración, en el orden del enum de la aplicación. */
const STANDARD_STATUSES = [
  'CREATED',
  'PENDING_APPROVAL',
  'PENDING_SIGNATURE',
  'CERTIFICATION_PENDING',
  'CERTIFICATION_FAILED',
  'COMPLETED',
  'REJECTED',
  'EXPIRED',
  'CANCELLATION_PENDING',
  'CANCELLED',
] as const;

/** Estados anteriores (los de `UppercaseDocumentStatusAddApprovalStates`). */
const LEGACY_STATUSES = [
  'PENDING_SIGNATURE',
  'SIGNED',
  'REJECTED',
  'EXPIRED',
  'CREATED',
  'CANCELLATION_PENDING',
  'CANCELLED',
  'PENDING_APPROVAL',
] as const;

/**
 * Condición SQL "el documento `d` tiene contrato de sellado", igual que `resolveSealingType`: al
 * menos un firmante y todos FIEL (avanzada) o todos simples / sin tipo (simple). Un documento
 * biométrico o mixto no se certifica.
 */
const HAS_SEALING_CONTRACT = `(
  EXISTS (SELECT 1 FROM collaborators c WHERE c.document_id = d.id AND c.colaborator_type = 'SIGNER')
  AND (
    NOT EXISTS (
      SELECT 1 FROM collaborators c
       WHERE c.document_id = d.id AND c.colaborator_type = 'SIGNER'
         AND c.signature_type IS DISTINCT FROM 'FIEL'
    )
    OR NOT EXISTS (
      SELECT 1 FROM collaborators c
       WHERE c.document_id = d.id AND c.colaborator_type = 'SIGNER'
         AND c.signature_type IS NOT NULL AND c.signature_type <> 'SIMPLE'
    )
  )
)`;

/**
 * Estandariza los estados del documento (historia "Estandarizar los estados del documento en
 * backend y frontend"): `SIGNED` se reparte en `CERTIFICATION_PENDING`, `CERTIFICATION_FAILED` y
 * `COMPLETED` según la certificación de cada documento.
 *
 * **Clasificación de los `SIGNED`**, con lo que se sabe de su certificación y sin suponer que todos
 * están certificados. Se aplica la primera regla que cumple:
 *
 * 1. Con trabajo de sellado, manda el trabajo: `PENDING`, `PROCESSING` o `RETRY_SCHEDULED` →
 *    `CERTIFICATION_PENDING`; `DEAD` o `RECONCILIATION_REQUIRED` → `CERTIFICATION_FAILED`;
 *    `COMPLETED` → `COMPLETED`.
 * 2. Sin trabajo y con constancia en `document_seals` (sellado síncrono, anterior a los trabajos) →
 *    `COMPLETED`.
 * 3. Sin trabajo ni constancia y con `sealing_pending_at` (esperaba su constancia; lo recoge
 *    `npm run sealing:backfill`) → `CERTIFICATION_PENDING`.
 * 4. Sin contrato de sellado (biométrico, mixto o sin firmantes): la certificación no le
 *    corresponde → `COMPLETED`.
 * 5. **Indeterminados**: tenía contrato de sellado, pero no hay constancia, ni trabajo, ni marca de
 *    pendiente. Puede ser un documento firmado antes de que existiera el sellado o uno cuyo sellado
 *    síncrono falló sin dejar rastro; no hay forma de distinguirlos. Tratamiento explícito:
 *    `CERTIFICATION_FAILED` ("Certificación requiere atención"). No se declaran completados porque
 *    eso afirmaría una certificación que no consta, y no se dejan pendientes porque nada
 *    automático los va a mover. Quien los revise los certifica con
 *    `npm run sealing:backfill -- --include-undetermined`.
 *
 * La migración registra cuántos documentos cayeron en cada regla.
 *
 * **Mecánica.** Los valores nuevos no pueden usarse en la misma transacción que los agrega con
 * `ALTER TYPE ... ADD VALUE`, y `ALTER COLUMN ... USING` no admite subconsultas. Por eso la columna
 * pasa por `varchar`, se clasifica con un `UPDATE` y vuelve a un `documents_status_enum` recreado
 * con los diez valores. Corre en su propia transacción (`migrationsTransactionMode: 'each'`).
 */
export class StandardizeDocumentStatuses1784300000110 implements MigrationInterface {
  name = 'StandardizeDocumentStatuses1784300000110';

  private readonly logger = new Logger(
    StandardizeDocumentStatuses1784300000110.name,
  );

  /**
   * Clasifica los `SIGNED` y recrea el enum con los estados estándar.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si queda algún estado fuera del enum nuevo.
   *
   * @example
   * ```ts
   * await new StandardizeDocumentStatuses1784300000110().up(queryRunner);
   * ```
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await this.toVarchar(queryRunner);

    const classified = (await queryRunner.query(
      `WITH classification AS (
         SELECT d.id,
                CASE
                  WHEN j.status IN ('PENDING', 'PROCESSING', 'RETRY_SCHEDULED') THEN 'JOB_ACTIVE'
                  WHEN j.status IN ('DEAD', 'RECONCILIATION_REQUIRED') THEN 'JOB_STOPPED'
                  WHEN j.status = 'COMPLETED' THEN 'JOB_COMPLETED'
                  WHEN EXISTS (SELECT 1 FROM document_seals s WHERE s.document_id = d.id) THEN 'SEALED'
                  WHEN d.sealing_pending_at IS NOT NULL THEN 'MARKED_PENDING'
                  WHEN NOT ${HAS_SEALING_CONTRACT} THEN 'NO_CONTRACT'
                  ELSE 'UNDETERMINED'
                END AS rule
           FROM documents d
           LEFT JOIN document_sealing_jobs j ON j.document_id = d.id
          WHERE d.status = 'SIGNED'
       )
       UPDATE documents d
          SET status = CASE c.rule
                         WHEN 'JOB_ACTIVE' THEN 'CERTIFICATION_PENDING'
                         WHEN 'MARKED_PENDING' THEN 'CERTIFICATION_PENDING'
                         WHEN 'JOB_STOPPED' THEN 'CERTIFICATION_FAILED'
                         WHEN 'UNDETERMINED' THEN 'CERTIFICATION_FAILED'
                         ELSE 'COMPLETED'
                       END
         FROM classification c
        WHERE c.id = d.id
       RETURNING c.rule`,
    )) as unknown;

    this.logClassification(classified);
    await this.toEnum(queryRunner, STANDARD_STATUSES);
  }

  /**
   * Vuelve a `SIGNED` los tres estados con todas las firmas y recrea el enum anterior.
   *
   * Pierde la distinción de la certificación, que el esquema anterior no podía expresar; el estado
   * del trabajo de sellado la conserva.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   *
   * @throws {QueryFailedError} Si queda algún estado fuera del enum anterior.
   *
   * @example
   * ```ts
   * await new StandardizeDocumentStatuses1784300000110().down(queryRunner);
   * ```
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await this.toVarchar(queryRunner);
    await queryRunner.query(
      `UPDATE documents SET status = 'SIGNED'
        WHERE status IN ('CERTIFICATION_PENDING', 'CERTIFICATION_FAILED', 'COMPLETED')`,
    );
    await this.toEnum(queryRunner, LEGACY_STATUSES);
  }

  /**
   * Pasa `documents.status` a `varchar` y elimina el tipo enum.
   *
   * @param queryRunner - Conexión de la migración.
   * @returns Nada.
   * @throws {QueryFailedError} Si falla el DDL.
   *
   * @example
   * ```ts
   * await this.toVarchar(queryRunner);
   * ```
   */
  private async toVarchar(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "documents" ALTER COLUMN "status" DROP DEFAULT`,
    );
    await queryRunner.query(
      `ALTER TABLE "documents" ALTER COLUMN "status" TYPE character varying USING "status"::text`,
    );
    await queryRunner.query(`DROP TYPE "public"."documents_status_enum"`);
  }

  /**
   * Recrea `documents_status_enum` con los valores dados y vuelve a tipar la columna.
   *
   * @param queryRunner - Conexión de la migración.
   * @param values - Valores del enum.
   * @returns Nada.
   * @throws {QueryFailedError} Si alguna fila tiene un estado fuera de `values`.
   *
   * @example
   * ```ts
   * await this.toEnum(queryRunner, STANDARD_STATUSES);
   * ```
   */
  private async toEnum(
    queryRunner: QueryRunner,
    values: readonly string[],
  ): Promise<void> {
    const labels = values.map((value) => `'${value}'`).join(', ');
    await queryRunner.query(
      `CREATE TYPE "public"."documents_status_enum" AS ENUM(${labels})`,
    );
    await queryRunner.query(
      `ALTER TABLE "documents" ALTER COLUMN "status" TYPE "public"."documents_status_enum" USING "status"::"public"."documents_status_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "documents" ALTER COLUMN "status" SET DEFAULT 'CREATED'`,
    );
  }

  /**
   * Registra cuántos documentos cayeron en cada regla de clasificación.
   *
   * @param result - Lo que devolvió el `UPDATE ... RETURNING` (`[filas, conteo]` en Postgres).
   * @returns Nada.
   * @throws Nunca lanza.
   *
   * @example
   * ```ts
   * this.logClassification(await queryRunner.query(sql));
   * ```
   */
  private logClassification(result: unknown): void {
    const rows = (
      Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result
    ) as { rule: string }[];
    const counts: Record<string, number> = {};
    for (const row of Array.isArray(rows) ? rows : []) {
      counts[row.rule] = (counts[row.rule] ?? 0) + 1;
    }
    this.logger.log(
      JSON.stringify({ event: 'document_status_migration', counts }),
    );
  }
}
