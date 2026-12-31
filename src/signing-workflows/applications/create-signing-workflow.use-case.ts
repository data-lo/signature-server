import { Injectable } from '@nestjs/common';

import { CreateSigningWorkflowCommand } from '../commands/create-signing-workflow.command';
import { WorkflowCreationEvaluator } from '../evaluators/workflow-creation.evaluator';

@Injectable()
export class CreateSigningWorkflowUseCase {
  constructor(private readonly creationEvaluator: WorkflowCreationEvaluator) {}

  async execute(command: CreateSigningWorkflowCommand): Promise<void> {
    await this.creationEvaluator.evaluate(command);
  }
}
