import { ApprovalConfiguration } from '../types/approval-configuration.type';
import { SigningWorkflowSignatureType } from '../types/signing-workflow-signature-type.type';

export interface SigningWorkflowConfiguration {
  signatureType: SigningWorkflowSignatureType;
  isSequential: boolean;
  requiresTwoFactorAuth: boolean;
  approval: ApprovalConfiguration;
  remindersEnabled: boolean;
}
