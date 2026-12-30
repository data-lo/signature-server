import { InternalServerErrorException, Logger } from '@nestjs/common';

import { CollaboratorEntity } from 'src/document/entities/collaborator.entity';
import { DocumentEntity } from 'src/document/entities/document.entity';
import { COLABORATOR_TYPE_ENUM } from 'src/document/enum/colaborator-type.enum';
import { COLLABORATOR_STATUS_ENUM } from 'src/document/enum/collaborator-status.enum';
import { DOCUMENT_STATUS_ENUM } from 'src/document/enum/document-status.enum';
import { UNCERTAIN_DELIVERY_ALERT } from 'src/document/reminders/reminder-delivery';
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

/** Lo que lanza `EmailService.sendEmail` cuando SendGrid responde con un error HTTP. */
function sendGridRejection(status = 400) {
  return new InternalServerErrorException('Failed to send email', {
    cause: Object.assign(new Error('Bad Request'), {
      code: status,
      response: { body: { errors: [{ message: 'invalid' }] } },
    }),
  });
}

/** Lo que lanza `EmailService.sendEmail` cuando la petición se cortó sin respuesta. */
function networkFailure(code: string) {
  return new InternalServerErrorException('Failed to send email', {
    cause: Object.assign(new Error('socket hang up'), { code }),
  });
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
  let schedules: Record<string, jest.Mock>;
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
    };
    schedules = {
      markAsSent: jest.fn().mockResolvedValue(true),
      markAsFailed: jest.fn().mockResolvedValue(true),
      finishReminder: jest.fn().mockResolvedValue(true),
      deferReminder: jest.fn().mockResolvedValue(true),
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
      schedules as never,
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
    expect(schedules.markAsSent).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: CONSUMER_TOKEN }),
    );
    expect(schedules.markAsFailed).not.toHaveBeenCalled();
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
    expect(schedules.markAsSent).not.toHaveBeenCalled();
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

  it('si ya firmó, omite el correo y finaliza la programación (finishReminder)', async () => {
    collaboratorRepository.findOne.mockResolvedValue(
      buildSigner({ status: COLLABORATOR_STATUS_ENUM.SIGNED }),
    );

    await expect(useCase.execute(payload)).resolves.toBe('FINISHED');

    expect(
      emailService.sendDocumentSignatureReminderNotification,
    ).not.toHaveBeenCalled();
    expect(schedules.finishReminder).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: CONSUMER_TOKEN }),
    );
    expect(schedules.markAsSent).not.toHaveBeenCalled();
    expect(schedules.deferReminder).not.toHaveBeenCalled();
  });

  it.each([
    ['cancelado', { status: DOCUMENT_STATUS_ENUM.CANCELLED }],
    ['completado', { status: DOCUMENT_STATUS_ENUM.COMPLETED }],
    ['con recordatorios apagados', { remindersEnabled: false }],
    ['de integración', { createdViaApiKeyId: 'api-key-1' }],
  ])('documento %s: sin correo y finalizada', async (_case, overrides) => {
    documentRepository.findOne.mockResolvedValue(buildDocument(overrides));

    await expect(useCase.execute(payload)).resolves.toBe('FINISHED');
    expect(schedules.finishReminder).toHaveBeenCalled();
    expect(
      emailService.sendDocumentSignatureReminderNotification,
    ).not.toHaveBeenCalled();
  });

  it('el documento ya no existe: sin correo', async () => {
    documentRepository.findOne.mockResolvedValue(null);

    await expect(useCase.execute(payload)).resolves.toBe('FINISHED');
    expect(collaboratorRepository.findOne).not.toHaveBeenCalled();
  });

  it('busca al colaborador dentro del documento del evento', async () => {
    await useCase.execute(payload);

    expect(collaboratorRepository.findOne).toHaveBeenCalledWith({
      where: { id: COLLABORATOR_ID, documentId: 'doc-1' },
      relations: { account: { user: true } },
    });
  });

  it('firma secuencial: si no es su turno, sin correo y aplazada (deferReminder)', async () => {
    collaboratorRepository.find.mockResolvedValue([
      buildSigner({ id: OTHER_SIGNER_ID, signingOrder: 0 }),
      buildSigner(),
    ]);

    await expect(useCase.execute(payload)).resolves.toBe('DEFERRED');
    expect(schedules.deferReminder).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: CONSUMER_TOKEN }),
    );
    expect(schedules.finishReminder).not.toHaveBeenCalled();
    expect(
      emailService.sendDocumentSignatureReminderNotification,
    ).not.toHaveBeenCalled();
  });

  it('documento aún en aprobación: aplazado, no finalizado', async () => {
    documentRepository.findOne.mockResolvedValue(
      buildDocument({ status: DOCUMENT_STATUS_ENUM.PENDING_APPROVAL }),
    );

    await expect(useCase.execute(payload)).resolves.toBe('DEFERRED');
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

  describe('resultado del envío', () => {
    it('fallo confirmado (SendGrid respondió 4xx/5xx): markAsFailed, sin tocar el contador', async () => {
      emailService.sendDocumentSignatureReminderNotification.mockRejectedValue(
        sendGridRejection(400),
      );

      await expect(useCase.execute(payload)).resolves.toBe('FAILED');

      expect(schedules.markAsFailed).toHaveBeenCalledWith(
        expect.objectContaining({ leaseToken: CONSUMER_TOKEN }),
      );
      expect(schedules.markAsSent).not.toHaveBeenCalled();
      expect(schedules.deferReminder).not.toHaveBeenCalled();
    });

    it('fallos consecutivos: cada entrega registra su propio fallo', async () => {
      emailService.sendDocumentSignatureReminderNotification.mockRejectedValue(
        sendGridRejection(503),
      );

      await useCase.execute(payload);
      await useCase.execute(payload);

      expect(schedules.markAsFailed).toHaveBeenCalledTimes(2);
    });

    it('sin conexión con SendGrid (ECONNREFUSED): el correo no salió, fallo confirmado', async () => {
      emailService.sendDocumentSignatureReminderNotification.mockRejectedValue(
        networkFailure('ECONNREFUSED'),
      );

      await expect(useCase.execute(payload)).resolves.toBe('FAILED');
    });

    it('falla el enlace antes de enviar: fallo confirmado', async () => {
      documentRepository.findOne.mockResolvedValue(
        buildDocument({ isSequential: false }),
      );
      jest
        .spyOn(SigningLinkService.prototype, 'signerLink')
        .mockRejectedValue(new Error('base caída'));

      await expect(useCase.execute(payload)).resolves.toBe('FAILED');
      expect(schedules.markAsFailed).toHaveBeenCalled();
    });

    it.each(['ETIMEDOUT', 'ECONNRESET', 'ECONNABORTED'])(
      'resultado incierto (%s): no reenvía de inmediato, aplaza un intervalo y alerta',
      async (code) => {
        emailService.sendDocumentSignatureReminderNotification.mockRejectedValue(
          networkFailure(code),
        );

        await expect(useCase.execute(payload)).resolves.toBe('UNCERTAIN');

        expect(schedules.deferReminder).toHaveBeenCalledWith(
          expect.objectContaining({ leaseToken: CONSUMER_TOKEN }),
        );
        expect(schedules.markAsFailed).not.toHaveBeenCalled();
        expect(schedules.markAsSent).not.toHaveBeenCalled();
        const alerts = (Logger.prototype.warn as jest.Mock).mock.calls
          .map(([message]) => String(message))
          .filter((message) => message.includes(UNCERTAIN_DELIVERY_ALERT));
        expect(alerts).toHaveLength(1);
        expect(JSON.parse(alerts[0])).toEqual({
          event: UNCERTAIN_DELIVERY_ALERT,
          collaboratorId: COLLABORATOR_ID,
          documentId: 'doc-1',
          eventId: 'event-1',
          source: 'consumer',
          reason: code,
        });
      },
    );

    it('error sin forma conocida de SendGrid: incierto', async () => {
      emailService.sendDocumentSignatureReminderNotification.mockRejectedValue(
        new Error('algo raro'),
      );

      await expect(useCase.execute(payload)).resolves.toBe('UNCERTAIN');
    });

    it('enviado pero falla registrar el éxito: incierto, nunca markAsFailed (evita duplicar)', async () => {
      schedules.markAsSent.mockRejectedValue(new Error('conexión perdida'));

      await expect(useCase.execute(payload)).resolves.toBe('UNCERTAIN');

      expect(schedules.markAsFailed).not.toHaveBeenCalled();
      expect(schedules.deferReminder).toHaveBeenCalled();
    });

    it('token viejo al registrar el éxito: no sobrescribe ni lanza', async () => {
      schedules.markAsSent.mockResolvedValue(false);

      await expect(useCase.execute(payload)).resolves.toBe('SENT');
      expect(schedules.markAsFailed).not.toHaveBeenCalled();
      expect(schedules.deferReminder).not.toHaveBeenCalled();
    });

    it('si falla el reclamo, no lanza ni registra resultado', async () => {
      claims.claimReminder.mockRejectedValue(new Error('conexión perdida'));

      await expect(useCase.execute(payload)).resolves.toBe('FAILED');
      expect(schedules.markAsFailed).not.toHaveBeenCalled();
      expect(schedules.deferReminder).not.toHaveBeenCalled();
    });

    it('si también falla registrar el resultado, no lanza', async () => {
      emailService.sendDocumentSignatureReminderNotification.mockRejectedValue(
        sendGridRejection(400),
      );
      schedules.markAsFailed.mockRejectedValue(new Error('conexión perdida'));

      await expect(useCase.execute(payload)).resolves.toBe('FAILED');
    });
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
