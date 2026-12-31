import { BadRequestException } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';

import { AccountMemberService } from 'src/account/account-member.service';
import { ACCOUNT_TYPE_ENUM } from 'src/account/enums/account-type.enum';
import { AssertBiometricCreditsAvailableUseCase } from 'src/billing/credits/assert-biometric-credits-available.use-case';
import { AssertPlanActionUseCase } from 'src/billing/entitlements/assert-plan-action.use-case';
import { DirectoryCollaboratorsService } from 'src/directory/directory-collaborators.service';
import { DocumentReviewerService } from 'src/document/services/document-reviewer.service';

import { SIGNATURE_TYPE_ENUM } from 'src/document/enum/signature-type.enum';

import { CreateSigningWorkflowCommand } from '../commands/create-signing-workflow.command';
import { ResolvedSigningParticipant } from '../interfaces/resolved-signing-participant.interface';
import { SigningWorkflowConfiguration } from '../interfaces/signing-workflow-configuration.interface';
import { WorkflowCreationEvaluator } from '../evaluators/workflow-creation.evaluator';
import { WorkflowCreationPolicy } from '../policies/workflow-creation.policy';
import { ContactService } from '../services/contact.service';
import { SigningWorkflowsModule } from '../signing-workflows.module';
import { ApprovalConfiguration } from '../types/approval-configuration.type';
import { ParticipantIdentity } from '../types/participant-identity.type';
import { ParticipantOrigin } from '../types/participant-origin.type';
import { ParticipantRegistration } from '../types/participant-registration.type';
import { ParticipantRole } from '../types/participant-role.type';
import { SigningWorkflowSignatureType } from '../types/signing-workflow-signature-type.type';
import { CreateSigningWorkflowUseCase } from './create-signing-workflow.use-case';

type IsAssignable<From, To> = [From] extends [To] ? true : false;

function expectType<T extends true>(value: T): T {
  return value;
}

function buildCommand(): CreateSigningWorkflowCommand {
  return {
    actor: {
      userId: '550e8400-e29b-41d4-a716-446655440000',
      accountId: '550e8400-e29b-41d4-a716-446655440001',
      ip: '192.168.1.10',
    },
    document: {
      fileName: 'Contrato de prestación de servicios.pdf',
      isIndexable: true,
    },
    configuration: {
      signatureType: 'FIEL',
      isSequential: true,
      requiresTwoFactorAuth: true,
      approval: { required: false },
      remindersEnabled: false,
    },
    participants: [
      {
        role: 'SIGNER',
        identity: {
          source: 'MANUAL',
          firstName: 'Juan',
          lastName: 'Pérez',
          email: 'juan@example.com',
          addToContacts: false,
        },
        signerTaxId: 'PEPJ900101ABC',
        orderIndex: 0,
        signatures: [
          {
            signatureId: 'sig-001',
            page: 1,
            xRatio: 0.25,
            yRatio: 0.75,
            widthRatio: 0.2,
            heightRatio: 0.08,
          },
        ],
      },
      {
        role: 'WITNESS',
        identity: {
          source: 'CONTACTS',
          contactId: '550e8400-e29b-41d4-a716-446655440002',
        },
        orderIndex: 1,
      },
    ],
    file: {
      originalName: 'contrato.pdf',
      mimeType: 'application/pdf',
      size: 245760,
      buffer: Buffer.from('%PDF-1.7'),
    },
  };
}

describe('CreateSigningWorkflowUseCase', () => {
  it('se registra en SigningWorkflowsModule con sus etapas', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, SigningWorkflowsModule),
    ).toEqual(
      expect.arrayContaining([
        CreateSigningWorkflowUseCase,
        WorkflowCreationEvaluator,
        WorkflowCreationPolicy,
        ContactService,
      ]),
    );
  });

  it('Nest resuelve el caso de uso con sus etapas reales', async () => {
    const contactId = '550e8400-e29b-41d4-a716-446655440002';
    const account = {
      id: '550e8400-e29b-41d4-a716-446655440001',
      accountType: ACCOUNT_TYPE_ENUM.ORGANIZATION,
      organizationId: '550e8400-e29b-41d4-a716-446655440003',
    };
    const resolveContactsByIds = jest.fn().mockResolvedValue(
      new Map([
        [
          contactId,
          {
            contactId,
            firstName: 'Ana',
            lastName: 'López',
            email: 'ana@example.com',
            userId: null,
            accountId: null,
          },
        ],
      ]),
    );
    const findAccountsByEmails = jest.fn().mockResolvedValue(new Map());
    const moduleRef = await Test.createTestingModule({
      providers: [
        CreateSigningWorkflowUseCase,
        WorkflowCreationEvaluator,
        WorkflowCreationPolicy,
        ContactService,
        {
          provide: AccountMemberService,
          useValue: {
            assertIsActiveMember: jest.fn().mockResolvedValue(account),
            findAccountsByEmails,
          },
        },
        {
          provide: DirectoryCollaboratorsService,
          useValue: { resolveContactsByIds },
        },
        { provide: DocumentReviewerService, useValue: {} },
        { provide: AssertPlanActionUseCase, useValue: {} },
        { provide: AssertBiometricCreditsAvailableUseCase, useValue: {} },
      ],
    }).compile();

    await expect(
      moduleRef.get(CreateSigningWorkflowUseCase).execute(buildCommand()),
    ).resolves.toBeUndefined();
    expect(resolveContactsByIds).toHaveBeenCalledWith(account, [contactId]);
    expect(findAccountsByEmails).toHaveBeenCalledWith([
      'juan@example.com',
      'ana@example.com',
    ]);
  });

  describe('execute', () => {
    const account = { id: 'account-1' };
    let evaluate: jest.Mock;
    let resolveParticipants: jest.Mock;
    let useCase: CreateSigningWorkflowUseCase;

    beforeEach(() => {
      evaluate = jest.fn().mockResolvedValue({ account });
      resolveParticipants = jest.fn().mockResolvedValue([]);
      useCase = new CreateSigningWorkflowUseCase(
        { evaluate } as unknown as WorkflowCreationEvaluator,
        { resolveParticipants } as unknown as ContactService,
      );
    });

    it('recibe un único comando, lo evalúa y después resuelve a los participantes', async () => {
      const command = buildCommand();

      expect(useCase.execute).toHaveLength(1);
      await expect(useCase.execute(command)).resolves.toBeUndefined();

      expect(evaluate).toHaveBeenCalledWith(command);
      expect(resolveParticipants).toHaveBeenCalledWith(
        command.participants,
        account,
      );
      expect(evaluate.mock.invocationCallOrder[0]).toBeLessThan(
        resolveParticipants.mock.invocationCallOrder[0],
      );
    });

    it('si la evaluación falla, propaga el error sin resolver participantes', async () => {
      const error = new BadRequestException('inválido');
      evaluate.mockRejectedValue(error);

      await expect(useCase.execute(buildCommand())).rejects.toBe(error);
      expect(resolveParticipants).not.toHaveBeenCalled();
    });

    it('si la resolución falla, propaga el error', async () => {
      const error = new BadRequestException('contacto inválido');
      resolveParticipants.mockRejectedValue(error);

      await expect(useCase.execute(buildCommand())).rejects.toBe(error);
    });
  });

  it('el comando agrupa actor, documento, configuración, participantes y archivo', () => {
    expect(Object.keys(buildCommand()).sort()).toEqual([
      'actor',
      'configuration',
      'document',
      'file',
      'participants',
    ]);
  });

  describe('contratos de tipos', () => {
    it('la aprobación exige revisor sólo cuando es requerida', () => {
      expectType<IsAssignable<{ required: false }, ApprovalConfiguration>>(
        true,
      );
      expectType<
        IsAssignable<
          { required: true; reviewerUserId: string },
          ApprovalConfiguration
        >
      >(true);
      expectType<
        IsAssignable<{ required: true }, ApprovalConfiguration> extends false
          ? true
          : false
      >(true);
      expectType<
        IsAssignable<
          { required: false; reviewerUserId: string },
          ApprovalConfiguration
        > extends false
          ? true
          : false
      >(true);
    });

    it('la identidad distingue MANUAL de CONTACTS sin mezclar sus campos', () => {
      expectType<
        IsAssignable<
          { source: 'CONTACTS'; contactId: string },
          ParticipantIdentity
        >
      >(true);
      expectType<
        IsAssignable<{ source: 'CONTACTS' }, ParticipantIdentity> extends false
          ? true
          : false
      >(true);
      expectType<
        IsAssignable<
          {
            source: 'CONTACTS';
            contactId: string;
            email: string;
          },
          ParticipantIdentity
        > extends false
          ? true
          : false
      >(true);
      expectType<
        IsAssignable<
          {
            source: 'MANUAL';
            firstName: string;
            lastName: string;
            email: string;
          },
          ParticipantIdentity
        > extends false
          ? true
          : false
      >(true);
    });

    it('una identidad MANUAL no admite contactId', () => {
      expectType<
        IsAssignable<
          {
            source: 'MANUAL';
            firstName: string;
            lastName: string;
            email: string;
            addToContacts: boolean;
          },
          ParticipantIdentity
        >
      >(true);
      expectType<
        IsAssignable<
          {
            source: 'MANUAL';
            firstName: string;
            lastName: string;
            email: string;
            addToContacts: boolean;
            contactId: string;
          },
          ParticipantIdentity
        > extends false
          ? true
          : false
      >(true);
    });

    it('el origen conserva addToContacts o contactId según la fuente', () => {
      expectType<
        IsAssignable<
          { source: 'MANUAL'; addToContacts: boolean },
          ParticipantOrigin
        >
      >(true);
      expectType<
        IsAssignable<
          { source: 'CONTACTS'; contactId: string },
          ParticipantOrigin
        >
      >(true);
      expectType<
        IsAssignable<{ source: 'CONTACTS' }, ParticipantOrigin> extends false
          ? true
          : false
      >(true);
    });

    it('sólo un participante registrado tiene usuario y cuenta', () => {
      expectType<
        IsAssignable<
          { status: 'REGISTERED'; userId: string; accountId: string },
          ParticipantRegistration
        >
      >(true);
      expectType<
        IsAssignable<
          { status: 'EXTERNAL'; userId: null; accountId: null },
          ParticipantRegistration
        >
      >(true);
      expectType<
        IsAssignable<
          { status: 'REGISTERED'; userId: string },
          ParticipantRegistration
        > extends false
          ? true
          : false
      >(true);
      expectType<
        IsAssignable<
          { status: 'EXTERNAL'; userId: string; accountId: string },
          ParticipantRegistration
        > extends false
          ? true
          : false
      >(true);
    });

    it('un participante resuelto admite contactos externos y no opcionales', () => {
      const participant: ResolvedSigningParticipant = {
        role: 'WITNESS',
        origin: {
          source: 'CONTACTS',
          contactId: '550e8400-e29b-41d4-a716-446655440002',
        },
        identity: {
          firstName: 'Ana',
          lastName: 'López',
          email: 'ana@example.com',
        },
        registration: { status: 'EXTERNAL', userId: null, accountId: null },
        orderIndex: 1,
        signerTaxId: null,
        signatures: [],
      };

      expect(participant.registration.status).toBe('EXTERNAL');
      expectType<
        IsAssignable<
          Omit<ResolvedSigningParticipant, 'signerTaxId'>,
          ResolvedSigningParticipant
        > extends false
          ? true
          : false
      >(true);
      expectType<
        IsAssignable<
          Omit<ResolvedSigningParticipant, 'signatures'>,
          ResolvedSigningParticipant
        > extends false
          ? true
          : false
      >(true);
    });

    it('el rol del participante es SIGNER o WITNESS, nunca REVIEWER', () => {
      expectType<IsAssignable<ParticipantRole, 'SIGNER' | 'WITNESS'>>(true);
      expectType<IsAssignable<'SIGNER' | 'WITNESS', ParticipantRole>>(true);
      expectType<
        IsAssignable<'REVIEWER', ParticipantRole> extends false ? true : false
      >(true);
    });

    it('el tipo de firma reutiliza SIGNATURE_TYPE_ENUM y acepta el enum o su texto', () => {
      expectType<
        IsAssignable<SIGNATURE_TYPE_ENUM, SigningWorkflowSignatureType>
      >(true);
      expectType<
        IsAssignable<
          'SIMPLE' | 'FIEL' | 'BIOMETRIC',
          SigningWorkflowSignatureType
        >
      >(true);
      expectType<
        IsAssignable<'ADVANCED', SigningWorkflowSignatureType> extends false
          ? true
          : false
      >(true);
    });

    it('el doble factor sólo vive en la configuración y no hay requiresDifferentSignatures', () => {
      expectType<
        'requiresTwoFactorAuth' extends keyof SigningWorkflowConfiguration
          ? true
          : false
      >(true);
      expectType<
        'requiresTwoFactorAuth' extends keyof CreateSigningWorkflowCommand['participants'][number]
          ? false
          : true
      >(true);
      expectType<
        'requiresDifferentSignatures' extends
          | keyof CreateSigningWorkflowCommand
          | keyof SigningWorkflowConfiguration
          ? false
          : true
      >(true);
    });
  });
});
