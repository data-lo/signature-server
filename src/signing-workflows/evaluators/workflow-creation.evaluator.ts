import { Injectable } from '@nestjs/common';

import { AccountMemberService } from 'src/account/account-member.service';
import { AssertBiometricCreditsAvailableUseCase } from 'src/billing/credits/assert-biometric-credits-available.use-case';
import { AssertPlanActionUseCase } from 'src/billing/entitlements/assert-plan-action.use-case';
import { PLAN_ACTION_ENUM } from 'src/billing/entitlements/plan-entitlements.types';
import { SIGNATURE_TYPE_ENUM } from 'src/document/enum/signature-type.enum';
import { DocumentReviewerService } from 'src/document/services/document-reviewer.service';

import { CreateSigningWorkflowCommand } from '../commands/create-signing-workflow.command';
import { WorkflowCreationAccount } from '../interfaces/workflow-creation-account.interface';
import { WorkflowCreationContext } from '../interfaces/workflow-creation-context.interface';
import { WorkflowCreationPolicy } from '../policies/workflow-creation.policy';

@Injectable()
export class WorkflowCreationEvaluator {
  constructor(
    private readonly accountMemberService: AccountMemberService,
    private readonly creationPolicy: WorkflowCreationPolicy,
    private readonly documentReviewerService: DocumentReviewerService,
    private readonly assertPlanAction: AssertPlanActionUseCase,
    private readonly assertBiometricCreditsAvailable: AssertBiometricCreditsAvailableUseCase,
  ) {}

  async evaluate(
    command: CreateSigningWorkflowCommand,
  ): Promise<WorkflowCreationContext> {
    const account = await this.resolveActiveAccount(command);
    this.creationPolicy.assertCanCreate(command, account);

    const totalSigners = this.creationPolicy.countSigners(command.participants);
    const biometricSigners = this.creationPolicy.countBiometricSigners(command);

    if (command.configuration.signatureType === SIGNATURE_TYPE_ENUM.BIOMETRIC) {
      await this.assertBiometricSignatureAvailable(command, biometricSigners);
    }

    const reviewerAccountId = await this.resolveReviewerAccount(
      command,
      account,
    );

    return Object.freeze({
      account: Object.freeze({ ...account }),
      signatureType: command.configuration.signatureType,
      totalSigners,
      biometricSigners,
      requiresVerification: this.creationPolicy.requiresVerification(
        command.configuration,
      ),
      reviewerAccountId,
    });
  }

  private async resolveActiveAccount(
    command: CreateSigningWorkflowCommand,
  ): Promise<WorkflowCreationAccount> {
    const membership = await this.accountMemberService.assertIsActiveMember(
      command.actor.userId,
      command.actor.accountId,
    );

    return {
      id: membership.id,
      accountType: membership.accountType,
      organizationId: membership.organizationId ?? null,
    };
  }

  private async assertBiometricSignatureAvailable(
    command: CreateSigningWorkflowCommand,
    biometricSigners: number,
  ): Promise<void> {
    await this.assertPlanAction.execute({
      userId: command.actor.userId,
      accountId: command.actor.accountId,
      action: PLAN_ACTION_ENUM.GRAPH_SIGNATURE_BIOMETRICS,
    });

    await this.assertBiometricCreditsAvailable.execute({
      accountId: command.actor.accountId,
      userId: command.actor.userId,
      biometricSigners,
    });
  }

  private async resolveReviewerAccount(
    command: CreateSigningWorkflowCommand,
    account: WorkflowCreationAccount,
  ): Promise<string | null> {
    const { approval } = command.configuration;
    if (!approval.required) {
      return null;
    }

    return this.documentReviewerService.resolveReviewerAccountId(
      approval.reviewerUserId,
      account.organizationId,
    );
  }
}
