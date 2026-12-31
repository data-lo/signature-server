import { BadRequestException, ForbiddenException } from '@nestjs/common';

import { ACCOUNT_TYPE_ENUM } from 'src/account/enums/account-type.enum';
import { PLAN_ACTION_ENUM } from 'src/billing/entitlements/plan-entitlements.types';
import {
  InsufficientBiometricCreditsException,
  PlanActionNotIncludedException,
} from 'src/billing/exceptions/billing.exceptions';

import { CreateSigningWorkflowCommand } from '../commands/create-signing-workflow.command';
import {
  WorkflowApprovalNotAllowedException,
  WorkflowRequiresSignerException,
} from '../exceptions/workflow-creation.exceptions';
import { SigningParticipant } from '../interfaces/signing-participant.interface';
import { SigningWorkflowConfiguration } from '../interfaces/signing-workflow-configuration.interface';
import { WorkflowCreationPolicy } from '../policies/workflow-creation.policy';
import { WorkflowCreationEvaluator } from './workflow-creation.evaluator';

const USER_ID = '550e8400-e29b-41d4-a716-446655440000';
const ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440001';
const ORGANIZATION_ID = '550e8400-e29b-41d4-a716-446655440003';
const REVIEWER_USER_ID = '550e8400-e29b-41d4-a716-446655440005';
const REVIEWER_ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440004';
const CONTACT_ID = '550e8400-e29b-41d4-a716-446655440002';

function signer(orderIndex: number): SigningParticipant {
  return {
    role: 'SIGNER',
    identity: {
      source: 'MANUAL',
      firstName: 'Firmante',
      lastName: `${orderIndex}`,
      email: `firmante${orderIndex}@example.com`,
      addToContacts: false,
    },
    orderIndex,
    signatures: [
      {
        signatureId: `sig-${orderIndex}`,
        page: 1,
        xRatio: 0.05 + orderIndex * 0.2,
        yRatio: 0.75,
        widthRatio: 0.15,
        heightRatio: 0.08,
      },
    ],
  };
}

function witness(orderIndex: number): SigningParticipant {
  return {
    role: 'WITNESS',
    identity: { source: 'CONTACTS', contactId: CONTACT_ID },
    orderIndex,
  };
}

function buildCommand(
  configuration: Partial<SigningWorkflowConfiguration> = {},
  participants: SigningParticipant[] = [signer(0), witness(1)],
): CreateSigningWorkflowCommand {
  return {
    actor: { userId: USER_ID, accountId: ACCOUNT_ID, ip: '192.168.1.10' },
    document: { fileName: 'Contrato.pdf', isIndexable: true },
    configuration: {
      signatureType: 'FIEL',
      isSequential: true,
      requiresTwoFactorAuth: true,
      approval: { required: false },
      remindersEnabled: false,
      ...configuration,
    } as SigningWorkflowConfiguration,
    participants,
    file: {
      originalName: 'contrato.pdf',
      mimeType: 'application/pdf',
      size: 245760,
      buffer: Buffer.from('%PDF-1.7'),
    },
  };
}

describe('WorkflowCreationEvaluator', () => {
  let calls: string[];
  let accountMemberService: { assertIsActiveMember: jest.Mock };
  let documentReviewerService: { resolveReviewerAccountId: jest.Mock };
  let assertPlanAction: { execute: jest.Mock };
  let assertBiometricCredits: { execute: jest.Mock };
  let policy: WorkflowCreationPolicy;
  let evaluator: WorkflowCreationEvaluator;

  beforeEach(() => {
    calls = [];
    accountMemberService = {
      assertIsActiveMember: jest.fn(async () => {
        calls.push('membership');
        return {
          id: ACCOUNT_ID,
          userId: USER_ID,
          accountType: ACCOUNT_TYPE_ENUM.ORGANIZATION,
          organizationId: ORGANIZATION_ID,
          isActive: true,
          email: 'ana@example.com',
          roleId: 'role-1',
        };
      }),
    };
    documentReviewerService = {
      resolveReviewerAccountId: jest.fn(async () => {
        calls.push('reviewer');
        return REVIEWER_ACCOUNT_ID;
      }),
    };
    assertPlanAction = {
      execute: jest.fn(async () => {
        calls.push('plan');
      }),
    };
    assertBiometricCredits = {
      execute: jest.fn(async () => {
        calls.push('credits');
        return 10;
      }),
    };
    policy = new WorkflowCreationPolicy();
    jest.spyOn(policy, 'assertCanCreate').mockImplementation((...args) => {
      calls.push('policy');
      return WorkflowCreationPolicy.prototype.assertCanCreate.apply(
        policy,
        args,
      );
    });
    evaluator = new WorkflowCreationEvaluator(
      accountMemberService as never,
      policy,
      documentReviewerService as never,
      assertPlanAction as never,
      assertBiometricCredits as never,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('firma avanzada con un firmante, un testigo, doble factor y sin aprobación', async () => {
    await expect(evaluator.evaluate(buildCommand())).resolves.toEqual({
      account: {
        id: ACCOUNT_ID,
        accountType: ACCOUNT_TYPE_ENUM.ORGANIZATION,
        organizationId: ORGANIZATION_ID,
      },
      signatureType: 'FIEL',
      totalSigners: 1,
      biometricSigners: 0,
      requiresVerification: true,
      reviewerAccountId: null,
    });

    expect(calls).toEqual(['membership', 'policy']);
    expect(accountMemberService.assertIsActiveMember).toHaveBeenCalledWith(
      USER_ID,
      ACCOUNT_ID,
    );
    expect(assertPlanAction.execute).not.toHaveBeenCalled();
    expect(assertBiometricCredits.execute).not.toHaveBeenCalled();
    expect(
      documentReviewerService.resolveReviewerAccountId,
    ).not.toHaveBeenCalled();
  });

  it('firma biométrica con tres firmantes, dos testigos y aprobación previa', async () => {
    const command = buildCommand(
      {
        signatureType: 'BIOMETRIC',
        requiresTwoFactorAuth: false,
        approval: { required: true, reviewerUserId: REVIEWER_USER_ID },
      },
      [signer(0), signer(1), signer(2), witness(3), witness(4)],
    );

    await expect(evaluator.evaluate(command)).resolves.toEqual({
      account: {
        id: ACCOUNT_ID,
        accountType: ACCOUNT_TYPE_ENUM.ORGANIZATION,
        organizationId: ORGANIZATION_ID,
      },
      signatureType: 'BIOMETRIC',
      totalSigners: 3,
      biometricSigners: 3,
      requiresVerification: false,
      reviewerAccountId: REVIEWER_ACCOUNT_ID,
    });

    expect(calls).toEqual([
      'membership',
      'policy',
      'plan',
      'credits',
      'reviewer',
    ]);
    expect(assertPlanAction.execute).toHaveBeenCalledWith({
      userId: USER_ID,
      accountId: ACCOUNT_ID,
      action: PLAN_ACTION_ENUM.GRAPH_SIGNATURE_BIOMETRICS,
    });
    expect(assertBiometricCredits.execute).toHaveBeenCalledWith({
      accountId: ACCOUNT_ID,
      userId: USER_ID,
      biometricSigners: 3,
    });
    expect(
      documentReviewerService.resolveReviewerAccountId,
    ).toHaveBeenCalledWith(REVIEWER_USER_ID, ORGANIZATION_ID);
  });

  it('firma simple: doble factor efectivo aunque no se pida y sin consultas de facturación', async () => {
    const context = await evaluator.evaluate(
      buildCommand({ signatureType: 'SIMPLE', requiresTwoFactorAuth: false }),
    );

    expect(context.requiresVerification).toBe(true);
    expect(assertPlanAction.execute).not.toHaveBeenCalled();
    expect(assertBiometricCredits.execute).not.toHaveBeenCalled();
  });

  it('el contexto no arrastra la entidad de la cuenta ni el archivo, y es inmutable', async () => {
    const context = await evaluator.evaluate(buildCommand());

    expect(Object.keys(context.account).sort()).toEqual([
      'accountType',
      'id',
      'organizationId',
    ]);
    expect(context).not.toHaveProperty('file');
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.account)).toBe(true);
  });

  it('una cuenta personal queda con organizationId null', async () => {
    accountMemberService.assertIsActiveMember.mockResolvedValue({
      id: ACCOUNT_ID,
      accountType: ACCOUNT_TYPE_ENUM.PERSONAL,
      organizationId: undefined,
    });

    const context = await evaluator.evaluate(buildCommand());

    expect(context.account).toEqual({
      id: ACCOUNT_ID,
      accountType: ACCOUNT_TYPE_ENUM.PERSONAL,
      organizationId: null,
    });
  });

  describe('interrupciones', () => {
    it('si el usuario no pertenece a la cuenta, no consulta reglas, plan, créditos ni aprobador', async () => {
      accountMemberService.assertIsActiveMember.mockRejectedValue(
        new ForbiddenException('No perteneces a esta cuenta'),
      );

      await expect(
        evaluator.evaluate(
          buildCommand({
            signatureType: 'BIOMETRIC',
            approval: { required: true, reviewerUserId: REVIEWER_USER_ID },
          }),
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(policy.assertCanCreate).not.toHaveBeenCalled();
      expect(assertPlanAction.execute).not.toHaveBeenCalled();
      expect(assertBiometricCredits.execute).not.toHaveBeenCalled();
      expect(
        documentReviewerService.resolveReviewerAccountId,
      ).not.toHaveBeenCalled();
    });

    it('si una regla falla, no hace consultas externas posteriores', async () => {
      await expect(
        evaluator.evaluate(
          buildCommand({ signatureType: 'BIOMETRIC' }, [witness(0)]),
        ),
      ).rejects.toThrow(WorkflowRequiresSignerException);

      expect(calls).toEqual(['membership', 'policy']);
    });

    it('cuenta personal con aprobación: lo rechaza la política sin resolver al aprobador', async () => {
      accountMemberService.assertIsActiveMember.mockResolvedValue({
        id: ACCOUNT_ID,
        accountType: ACCOUNT_TYPE_ENUM.PERSONAL,
        organizationId: null,
      });

      await expect(
        evaluator.evaluate(
          buildCommand({
            approval: { required: true, reviewerUserId: REVIEWER_USER_ID },
          }),
        ),
      ).rejects.toThrow(WorkflowApprovalNotAllowedException);
      expect(
        documentReviewerService.resolveReviewerAccountId,
      ).not.toHaveBeenCalled();
    });

    it('si el plan no incluye la firma biométrica, no consulta créditos', async () => {
      const error = new PlanActionNotIncludedException(
        PLAN_ACTION_ENUM.GRAPH_SIGNATURE_BIOMETRICS,
        'FREE',
      );
      assertPlanAction.execute.mockRejectedValue(error);

      await expect(
        evaluator.evaluate(buildCommand({ signatureType: 'BIOMETRIC' })),
      ).rejects.toBe(error);
      expect(assertBiometricCredits.execute).not.toHaveBeenCalled();
    });

    it.each([
      [1, 0, 1, true],
      [3, 2, 3, true],
      [3, 2, 2, false],
      [5, 1, 10, true],
    ])(
      '%i firmantes y %i testigos con %i créditos: permitido=%p',
      async (signers, witnesses, available, allowed) => {
        assertBiometricCredits.execute.mockImplementation(
          async ({ biometricSigners }: { biometricSigners: number }) => {
            if (available < biometricSigners) {
              throw new InsufficientBiometricCreditsException(
                biometricSigners,
                available,
              );
            }
            return available;
          },
        );
        const participants = [
          ...Array.from({ length: signers }, (_, index) => signer(index)),
          ...Array.from({ length: witnesses }, (_, index) =>
            witness(signers + index),
          ),
        ];
        const evaluation = evaluator.evaluate(
          buildCommand({ signatureType: 'BIOMETRIC' }, participants),
        );

        if (allowed) {
          await expect(evaluation).resolves.toMatchObject({
            biometricSigners: signers,
          });
        } else {
          await expect(evaluation).rejects.toMatchObject({
            response: expect.objectContaining({
              code: 'INSUFFICIENT_BIOMETRIC_CREDITS',
            }),
          });
        }
        expect(assertBiometricCredits.execute).toHaveBeenCalledWith(
          expect.objectContaining({ biometricSigners: signers }),
        );
      },
    );

    it('propaga el error del aprobador sin cambiarlo', async () => {
      const error = new BadRequestException(
        'El usuario aprobador seleccionado no puede aprobar documentos en esta organización',
      );
      documentReviewerService.resolveReviewerAccountId.mockRejectedValue(error);

      await expect(
        evaluator.evaluate(
          buildCommand({
            approval: { required: true, reviewerUserId: REVIEWER_USER_ID },
          }),
        ),
      ).rejects.toBe(error);
    });
  });
});
