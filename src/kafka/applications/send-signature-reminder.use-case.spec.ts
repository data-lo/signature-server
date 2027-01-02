import { Logger } from '@nestjs/common';

import { CollaboratorEntity } from 'src/document/entities/collaborator.entity';
import { DocumentEntity } from 'src/document/entities/document.entity';
import { COLABORATOR_TYPE_ENUM } from 'src/document/enum/colaborator-type.enum';
import { COLLABORATOR_STATUS_ENUM } from 'src/document/enum/collaborator-status.enum';
import { DOCUMENT_STATUS_ENUM } from 'src/document/enum/document-status.enum';
import { ReminderPolicyService } from 'src/document/reminders/reminder-policy.service';
import { SignatureRemindersConfig } from 'src/document/reminders/signature-reminders.config';
import { SigningLinkService } from 'src/signing-invitation/signing-link.service';

import { NotificationEventsConsumer } from '../notification-events.controller';
import type { SignatureReminderPayload } from '../notification-events.topics';
import { SendSignatureReminderUseCase } from './send-signature-reminder.use-case';

const COLLABORATOR_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_SIGNER_ID = '22222222-2222-4222-8222-222222222222';
const EVENT_TOKEN = '33333333-3333-4333-8333-333333333333';
const CONSUMER_TOKEN = '44444444-4444-4444-8444-444444444444';

function buildDocument(overrides: Partial<DocumentEntity> = {}) {
  return {
    id: 'doc-1',
    fileName: 'contrato.pdf',
    createdBy: 'creator-1',
    status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
    remindersEnabled: true,
    createdViaApiKeyId: null,
    isSequential: true,
    ...overrides,
  } as DocumentEntity;
}

function buildSigner(overrides: Partial<CollaboratorEntity> = {}) {
  return {
    id: COLLABORATOR_ID,
    documentId: 'doc-1',
    colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
    status: COLLABORATOR_STATUS_ENUM.PENDING,
    email: 'firmante@correo.com',
    firstName: 'Firmante',
    lastName: 'Uno',
    signingOrder: 1,
    ...overrides,
  } as CollaboratorEntity;
}

const payload: SignatureReminderPayload = {
  eventId: 'event-1',
  documentId: 'doc-1',
  collaboratorId: COLLABORATOR_ID,
  leaseToken: EVENT_TOKEN,
  occurredAt: '2026-12-19T10:00:00.000Z',
  version: 1,
};

describe('SendSignatureReminderUseCase', () => {
  let documentRepository: { findOne: jest.Mock };
  let collaboratorRepository: { findOne: jest.Mock; find: jest.Mock };
  let userRepository: { findOne: jest.Mock };
  let claims: Record<string, jest.Mock>;
  let emailService: { sendDocumentSignatureReminderNotification: jest.Mock };
  let issueInvitation: jest.Mock;
  let useCase: SendSignatureReminderUseCase;

  beforeEach(() => {
    documentRepository = {
      findOne: jest.fn().mockResolvedValue(buildDocument()),
    };
    collaboratorRepository = {
      findOne: jest.fn().mockResolvedValue(buildSigner()),
      find: jest.fn().mockResolvedValue([buildSigner()]),
    };
    userRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 'creator-1',
        firstName: 'Juan',
        lastName: 'Pérez',
        email: 'juan@empresa.com',
      }),
    };
    claims = {
      claimReminder: jest.fn().mockResolvedValue({
        collaboratorId: COLLABORATOR_ID,
        leaseToken: CONSUMER_TOKEN,
        leaseExpiresAt: new Date(),
      }),
      markSent: jest.fn().mockResolvedValue(true),
      markFailed: jest.fn().mockResolvedValue(true),
      finishReserved: jest.fn().mockResolvedValue(true),
    };
    emailService = {
      sendDocumentSignatureReminderNotification: jest
        .fn()
        .mockResolvedValue(undefined),
    };
    issueInvitation = jest.fn(async () => ({ url: 'http://app/sign/token' }));
    const config = {
      getSettings: () => ({
        enabled: true,
        batchSize: 100,
        intervalHours: 24,
        leaseMinutes: 15,
        retryMinutes: 60,
      }),
    } as unknown as SignatureRemindersConfig;

    useCase = new SendSignatureReminderUseCase(
      documentRepository as never,
      collaboratorRepository as never,
      userRepository as never,
      claims as never,
      new ReminderPolicyService(),
      config,
      // Enlace real: `/access-document` salvo en documentos de integración.
      new SigningLinkService({ issue: issueInvitation } as never),
      emailService as never,
    );
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('el consumidor escucha notification.signature-reminder y delega', async () => {
    const execute = jest.fn();
    const consumer = new NotificationEventsConsumer(
      {} as never,
      {
        execute,
      } as never,
    );

    await consumer.handleSignatureReminder(payload);

    expect(execute).toHaveBeenCalledWith(payload);
    expect(
      Reflect.getMetadata(
        'microservices:pattern',
        NotificationEventsConsumer.prototype.handleSignatureReminder,
      ),
    ).toEqual(['notification.signature-reminder']);
  });

  it('reclama con el token del evento, envía con la plantilla y registra el envío', async () => {
    await expect(useCase.execute(payload)).resolves.toBe('SENT');

    expect(claims.claimReminder).toHaveBeenCalledWith(
      COLLABORATOR_ID,
      EVENT_TOKEN,
      15,
    );
    expect(
      emailService.sendDocumentSignatureReminderNotification,
    ).toHaveBeenCalledWith(
      'firmante@correo.com',
      'Firmante Uno',
      'contrato.pdf',
      'juan@empresa.com',
      expect.stringContaining(
        `/access-document?docId=doc-1&collabId=${COLLABORATOR_ID}`,
      ),
      'Juan Pérez',
    );
    expect(claims.markSent).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: CONSUMER_TOKEN }),
      24,
    );
    expect(claims.markFailed).not.toHaveBeenCalled();
  });

  it('el enlace es individual: lleva el colaborador y su correo', async () => {
    collaboratorRepository.findOne.mockResolvedValue(
      buildSigner({ id: OTHER_SIGNER_ID, email: 'otra@correo.com' }),
    );
    collaboratorRepository.find.mockResolvedValue([
      buildSigner({ id: OTHER_SIGNER_ID, email: 'otra@correo.com' }),
    ]);

    await useCase.execute({ ...payload, collaboratorId: OTHER_SIGNER_ID });

    const [, , , , url] =
      emailService.sendDocumentSignatureReminderNotification.mock.calls[0];
    expect(url).toContain(`collabId=${OTHER_SIGNER_ID}`);
    expect(url).toContain(encodeURIComponent('otra@correo.com'));
  });

  it('token ya tomado por otra entrega: sin correo ni escrituras', async () => {
    claims.claimReminder.mockResolvedValue(null);

    await expect(useCase.execute(payload)).resolves.toBe('SKIPPED_NOT_CLAIMED');

    expect(documentRepository.findOne).not.toHaveBeenCalled();
    expect(
      emailService.sendDocumentSignatureReminderNotification,
    ).not.toHaveBeenCalled();
    expect(claims.markSent).not.toHaveBeenCalled();
  });

  it('dos entregas simultáneas del mismo evento: un solo correo', async () => {
    let tokenOwner: string | null = EVENT_TOKEN;
    claims.claimReminder.mockImplementation(async (_id, token) => {
      if (token !== tokenOwner) return null;
      tokenOwner = CONSUMER_TOKEN;
      return {
        collaboratorId: COLLABORATOR_ID,
        leaseToken: CONSUMER_TOKEN,
        leaseExpiresAt: new Date(),
      };
    });

    const outcomes = await Promise.all([
      useCase.execute(payload),
      useCase.execute(payload),
    ]);

    expect(outcomes.sort()).toEqual(['SENT', 'SKIPPED_NOT_CLAIMED']);
    expect(
      emailService.sendDocumentSignatureReminderNotification,
    ).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['sin token', { leaseToken: '' }],
    ['token que no es UUID', { leaseToken: 'no-es-uuid' }],
    ['sin colaborador', { collaboratorId: undefined }],
    ['sin documento', { documentId: undefined }],
  ])('payload inválido (%s): no consulta nada', async (_case, overrides) => {
    await expect(
      useCase.execute({ ...payload, ...overrides } as never),
    ).resolves.toBe('INVALID_PAYLOAD');
    expect(claims.claimReminder).not.toHaveBeenCalled();
  });

  it('si ya firmó, omite el correo y termina la programación', async () => {
    collaboratorRepository.findOne.mockResolvedValue(
      buildSigner({ status: COLLABORATOR_STATUS_ENUM.SIGNED }),
    );

    await expect(useCase.execute(payload)).resolves.toBe(
      'SKIPPED_NOT_ELIGIBLE',
    );

    expect(
      emailService.sendDocumentSignatureReminderNotification,
    ).not.toHaveBeenCalled();
    expect(claims.finishReserved).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: CONSUMER_TOKEN }),
    );
    expect(claims.markSent).not.toHaveBeenCalled();
  });

  it.each([
    ['cancelado', { status: DOCUMENT_STATUS_ENUM.CANCELLED }],
    ['completado', { status: DOCUMENT_STATUS_ENUM.COMPLETED }],
    ['con recordatorios apagados', { remindersEnabled: false }],
    ['de integración', { createdViaApiKeyId: 'api-key-1' }],
  ])('documento %s: sin correo', async (_case, overrides) => {
    documentRepository.findOne.mockResolvedValue(buildDocument(overrides));

    await expect(useCase.execute(payload)).resolves.toBe(
      'SKIPPED_NOT_ELIGIBLE',
    );
    expect(
      emailService.sendDocumentSignatureReminderNotification,
    ).not.toHaveBeenCalled();
  });

  it('el documento ya no existe: sin correo', async () => {
    documentRepository.findOne.mockResolvedValue(null);

    await expect(useCase.execute(payload)).resolves.toBe(
      'SKIPPED_NOT_ELIGIBLE',
    );
    expect(collaboratorRepository.findOne).not.toHaveBeenCalled();
  });

  it('busca al colaborador dentro del documento del evento', async () => {
    await useCase.execute(payload);

    expect(collaboratorRepository.findOne).toHaveBeenCalledWith({
      where: { id: COLLABORATOR_ID, documentId: 'doc-1' },
      relations: { account: { user: true } },
    });
  });

  it('firma secuencial: si no es su turno, sin correo', async () => {
    collaboratorRepository.find.mockResolvedValue([
      buildSigner({ id: OTHER_SIGNER_ID, signingOrder: 0 }),
      buildSigner(),
    ]);

    await expect(useCase.execute(payload)).resolves.toBe(
      'SKIPPED_NOT_ELIGIBLE',
    );
  });

  it('firma paralela: cualquier firmante pendiente recibe su recordatorio', async () => {
    documentRepository.findOne.mockResolvedValue(
      buildDocument({ isSequential: false }),
    );
    collaboratorRepository.find.mockResolvedValue([
      buildSigner({ id: OTHER_SIGNER_ID, signingOrder: 0 }),
      buildSigner(),
    ]);

    await expect(useCase.execute(payload)).resolves.toBe('SENT');
  });

  it('documento de integración no llega a emitir invitación /sign', async () => {
    documentRepository.findOne.mockResolvedValue(
      buildDocument({ createdViaApiKeyId: 'api-key-1' }),
    );

    await useCase.execute(payload);

    expect(issueInvitation).not.toHaveBeenCalled();
  });

  it('si SendGrid falla: registra el fallo con reintento y no toca el contador', async () => {
    emailService.sendDocumentSignatureReminderNotification.mockRejectedValue(
      new Error('SendGrid caído'),
    );

    await expect(useCase.execute(payload)).resolves.toBe('FAILED');

    expect(claims.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: CONSUMER_TOKEN }),
      60,
    );
    expect(claims.markSent).not.toHaveBeenCalled();
  });

  it('si falla el reclamo, no lanza ni registra fallo', async () => {
    claims.claimReminder.mockRejectedValue(new Error('conexión perdida'));

    await expect(useCase.execute(payload)).resolves.toBe('FAILED');
    expect(claims.markFailed).not.toHaveBeenCalled();
  });

  it('si también falla registrar el fallo, no lanza', async () => {
    emailService.sendDocumentSignatureReminderNotification.mockRejectedValue(
      new Error('SendGrid caído'),
    );
    claims.markFailed.mockRejectedValue(new Error('conexión perdida'));

    await expect(useCase.execute(payload)).resolves.toBe('FAILED');
  });

  it('los logs no llevan el correo del firmante', async () => {
    await useCase.execute(payload);
    emailService.sendDocumentSignatureReminderNotification.mockRejectedValue(
      new Error('x'),
    );
    await useCase.execute(payload);

    const logged = [
      ...(Logger.prototype.log as jest.Mock).mock.calls,
      ...(Logger.prototype.error as jest.Mock).mock.calls,
    ]
      .flat()
      .join(' ');
    expect(logged).not.toContain('firmante@correo.com');
  });
});
