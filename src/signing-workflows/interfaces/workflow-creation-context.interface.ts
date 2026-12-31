import { SigningWorkflowSignatureType } from '../types/signing-workflow-signature-type.type';
import { WorkflowCreationAccount } from './workflow-creation-account.interface';

export interface WorkflowCreationContext {
  readonly account: WorkflowCreationAccount;
  readonly signatureType: SigningWorkflowSignatureType;
  readonly totalSigners: number;
  readonly biometricSigners: number;
  readonly requiresVerification: boolean;
  readonly reviewerAccountId: string | null;
}
