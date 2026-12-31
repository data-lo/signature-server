import { Module, forwardRef } from '@nestjs/common';

import { AccountModule } from 'src/account/account.module';
import { BillingModule } from 'src/billing/billing.module';
import { BillingEntitlementsModule } from 'src/billing/entitlements/billing-entitlements.module';
import { DirectoryModule } from 'src/directory/directory.module';
import { DocumentReviewerModule } from 'src/document/services/document-reviewer.module';

import { CreateSigningWorkflowUseCase } from './applications/create-signing-workflow.use-case';
import { WorkflowCreationEvaluator } from './evaluators/workflow-creation.evaluator';
import { WorkflowCreationPolicy } from './policies/workflow-creation.policy';
import { ContactService } from './services/contact.service';
import { SigningBatchesController } from './signing-batches.controller';

/**
 * Flujos de firma: concentra la creación de flujos de firma y la firma por lotes
 * (`SigningBatchesController`, todavía provisional).
 *
 * La creación se orquesta en `CreateSigningWorkflowUseCase`. Su primera etapa es la evaluación:
 * `WorkflowCreationEvaluator` valida la cuenta activa, las capacidades del plan, los créditos
 * biométricos y el aprobador, y delega en `WorkflowCreationPolicy` las reglas deterministas
 * (firmantes, tipo de firma, participantes, aprobación, posiciones y doble factor). El resultado
 * es un `WorkflowCreationContext`.
 *
 * La segunda etapa es `ContactService`: resuelve la identidad de cada participante, manual o de los
 * contactos de la cuenta activa, y si tiene cuenta en la plataforma. Es de sólo lectura; nada se
 * escribe todavía.
 *
 * La creación vigente sigue en `CreateDocumentSignatureFlowUseCase` del módulo `document`; el caso
 * de uso de este módulo aún no está conectado a ningún endpoint.
 */
@Module({
  imports: [
    AccountModule,
    BillingEntitlementsModule,
    forwardRef(() => BillingModule),
    DocumentReviewerModule,
    DirectoryModule,
  ],
  controllers: [SigningBatchesController],
  providers: [
    CreateSigningWorkflowUseCase,
    WorkflowCreationEvaluator,
    WorkflowCreationPolicy,
    ContactService,
  ],
})
export class SigningWorkflowsModule {}
