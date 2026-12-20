import { DocumentFile } from '../interfaces/document-file.interface';
import { SigningParticipant } from '../interfaces/signing-participant.interface';
import { SigningWorkflowConfiguration } from '../interfaces/signing-workflow-configuration.interface';
import { SigningWorkflowCreator } from '../interfaces/signing-workflow-creator.interface';
import { SigningWorkflowDocument } from '../interfaces/signing-workflow-document.interface';

export interface CreateSigningWorkflowCommand {
  actor: SigningWorkflowCreator;
  document: SigningWorkflowDocument;
  configuration: SigningWorkflowConfiguration;
  participants: SigningParticipant[];
  file: DocumentFile;
}
