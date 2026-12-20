import { Injectable } from '@nestjs/common';

import { CreateSigningWorkflowCommand } from '../commands/create-signing-workflow.command';

@Injectable()
export class CreateSigningWorkflowUseCase {
  async execute(command: CreateSigningWorkflowCommand): Promise<void> {
    void command;
  }
}
