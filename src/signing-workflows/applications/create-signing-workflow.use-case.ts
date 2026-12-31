import { Injectable } from '@nestjs/common';

import { CreateSigningWorkflowCommand } from '../commands/create-signing-workflow.command';
import { WorkflowCreationEvaluator } from '../evaluators/workflow-creation.evaluator';
import { ContactService } from '../services/contact.service';

@Injectable()
export class CreateSigningWorkflowUseCase {
  constructor(
    private readonly creationEvaluator: WorkflowCreationEvaluator,
    private readonly contactService: ContactService,
  ) {}

  async execute(command: CreateSigningWorkflowCommand): Promise<void> {
    const context = await this.creationEvaluator.evaluate(command);

    await this.contactService.resolveParticipants(
      command.participants,
      context.account,
    );
  }
}
