import { Module } from '@nestjs/common';

import { SigningBatchesController } from './signing-batches.controller';

/**
 * Flujos de firma que no dependen de un solo documento. Hoy sólo contiene la firma por lotes
 * (`SigningBatchesController`), todavía provisional: sin casos de uso, providers ni entidades.
 */
@Module({
  controllers: [SigningBatchesController],
})
export class SigningWorkflowsModule {}
