import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddBiometricLivenessImage1784300000111 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "biometric_signature_attempts" ADD "liveness_image_key" varchar NULL',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "biometric_signature_attempts" DROP COLUMN "liveness_image_key"',
    );
  }
}
