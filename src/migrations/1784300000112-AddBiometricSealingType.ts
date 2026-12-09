import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddBiometricSealingType1784300000112 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "document_sealing_jobs" DROP CONSTRAINT "CHK_document_sealing_jobs_seal_type"',
    );
    await queryRunner.query(
      `ALTER TABLE "document_sealing_jobs" ADD CONSTRAINT "CHK_document_sealing_jobs_seal_type" CHECK ("seal_type" IN ('ADVANCED', 'SIMPLE', 'BIOMETRIC'))`,
    );
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "document_sealing_jobs" DROP CONSTRAINT "CHK_document_sealing_jobs_seal_type"',
    );
    await queryRunner.query(
      `ALTER TABLE "document_sealing_jobs" ADD CONSTRAINT "CHK_document_sealing_jobs_seal_type" CHECK ("seal_type" IN ('ADVANCED', 'SIMPLE'))`,
    );
  }
}
