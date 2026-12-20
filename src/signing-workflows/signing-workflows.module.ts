import { Module } from '@nestjs/common';

import { CreateSigningWorkflowUseCase } from './applications/create-signing-workflow.use-case';
import { SigningBatchesController } from './signing-batches.controller';

/**
 * Flujos de firma: concentra la creación de flujos de firma (`CreateSigningWorkflowUseCase`, con
 * sus comandos, interfaces y tipos propios, desacoplados de la capa de transporte) y la firma por
 * lotes (`SigningBatchesController`, todavía provisional).
 *
 * La creación vigente sigue en `CreateDocumentSignatureFlowUseCase` del módulo `document`; el caso
 * de uso de este módulo aún no tiene lógica ni está conectado a ningún endpoint.
 */
@Module({
  controllers: [SigningBatchesController],
  providers: [CreateSigningWorkflowUseCase],
})
export class SigningWorkflowsModule {}
