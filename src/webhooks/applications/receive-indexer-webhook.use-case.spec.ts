import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { ReceiveIndexerWebhookUseCase } from './receive-indexer-webhook.use-case';
import { WEBHOOK_PROVIDER_ENUM } from '../enums/webhook-provider.enum';

const CONTRACT_ENV: Record<string, string> = {
  INDEXER_EVENT_SCHEMA_VERSION: '1.0',
  INDEXER_EVENT_SOURCE: 'document-indexer',
};

const PAYLOAD = {
  jobId: 'job_01JBX7K2N3',
  documentId: '3f2c9a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b',
  clientDocumentId: '7f0e2a8c-1111-4a2b-9c3d-000000000001',
  state: 'RECEIVED',
  duplicate: false,
};
const EVENT = {
  schemaVersion: '1.0',
  eventId: '0b8e7d52-4f1a-4c3e-9a57-6d2f1e8c9b10',
  eventType: 'INDEXING_ENQUEUED',
  emittedAt: '2026-10-30T12:00:00.000Z',
  source: 'document-indexer',
  payload: PAYLOAD,
};
const HEADERS = { signature: 'firma', timestamp: '1700000000' };

function bodyOf(body: unknown): Buffer {
  return Buffer.from(JSON.stringify(body));
}

describe('ReceiveIndexerWebhookUseCase', () => {
  let useCase: ReceiveIndexerWebhookUseCase;
  let verifier: { verify: jest.Mock };
  let register: {
    register: jest.Mock;
    recordRejectedDelivery: jest.Mock;
    markProcessed: jest.Mock;
    markFailed: jest.Mock;
  };
  let processNotification: { execute: jest.Mock };
  let env: Record<string, string>;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    verifier = { verify: jest.fn().mockReturnValue(true) };
    register = {
      register: jest.fn().mockResolvedValue({
        event: { id: 'evt-row-1' },
        alreadyProcessed: false,
      }),
      recordRejectedDelivery: jest.fn().mockResolvedValue(undefined),
      markProcessed: jest.fn().mockResolvedValue(undefined),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    processNotification = { execute: jest.fn().mockResolvedValue(true) };
    env = { ...CONTRACT_ENV };
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    useCase = new ReceiveIndexerWebhookUseCase(
      verifier as never,
      register as never,
      processNotification as never,
      { get: (key: string) => env[key] } as never,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  describe('recepción válida', () => {
    it('entrega al dominio jobId, documentId, estado y duplicate, localizando por clientDocumentId', async () => {
      const result = await useCase.execute({
        rawBody: bodyOf(EVENT),
        ...HEADERS,
      });

      expect(processNotification.execute).toHaveBeenCalledWith({
        jobId: PAYLOAD.jobId,
        externalDocumentId: PAYLOAD.documentId,
        clientDocumentId: PAYLOAD.clientDocumentId,
        state: 'RECEIVED',
        duplicate: false,
        eventId: EVENT.eventId,
        emittedAt: EVENT.emittedAt,
      });
      expect(register.markProcessed).toHaveBeenCalledWith('evt-row-1');
      expect(result).toEqual({ received: true, duplicate: false });
    });

    it('registra el sobre completo bajo INDEXER, deduplicado por eventId', async () => {
      await useCase.execute({ rawBody: bodyOf(EVENT), ...HEADERS });

      expect(register.register).toHaveBeenCalledWith({
        provider: WEBHOOK_PROVIDER_ENUM.INDEXER,
        providerEventId: EVENT.eventId,
        providerResourceId: PAYLOAD.jobId,
        eventType: 'INDEXING_ENQUEUED',
        payload: EVENT,
      });
    });

    it('duplicate: true del indexador se procesa igual y llega al dominio', async () => {
      await useCase.execute({
        rawBody: bodyOf({ ...EVENT, payload: { ...PAYLOAD, duplicate: true } }),
        ...HEADERS,
      });

      expect(processNotification.execute).toHaveBeenCalledWith(
        expect.objectContaining({ duplicate: true, state: 'RECEIVED' }),
      );
      expect(register.markProcessed).toHaveBeenCalledWith('evt-row-1');
    });

    it('acepta el contrato configurado aunque la variable traiga espacios', async () => {
      env.INDEXER_EVENT_SOURCE = '  document-indexer ';

      await expect(
        useCase.execute({ rawBody: bodyOf(EVENT), ...HEADERS }),
      ).resolves.toEqual({ received: true, duplicate: false });
    });

    it('una reentrega ya procesada responde 200 sin tocar el dominio', async () => {
      register.register.mockResolvedValue({
        event: { id: 'evt-row-1' },
        alreadyProcessed: true,
      });

      await expect(
        useCase.execute({ rawBody: bodyOf(EVENT), ...HEADERS }),
      ).resolves.toEqual({ received: true, duplicate: true });

      expect(processNotification.execute).not.toHaveBeenCalled();
      expect(register.markProcessed).not.toHaveBeenCalled();
    });

    it('una notificación que el dominio ignora responde 200 como duplicada', async () => {
      processNotification.execute.mockResolvedValue(false);

      await expect(
        useCase.execute({ rawBody: bodyOf(EVENT), ...HEADERS }),
      ).resolves.toEqual({ received: true, duplicate: true });

      expect(register.markProcessed).toHaveBeenCalledWith('evt-row-1');
    });
  });

  describe('firma inválida', () => {
    beforeEach(() => verifier.verify.mockReturnValue(false));

    it('responde 401 y audita sin leer el cuerpo ni tocar el dominio', async () => {
      await expect(
        useCase.execute({ rawBody: bodyOf(EVENT), ...HEADERS }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(register.recordRejectedDelivery).toHaveBeenCalledWith(
        WEBHOOK_PROVIDER_ENUM.INDEXER,
        expect.any(String),
      );
      expect(register.register).not.toHaveBeenCalled();
      expect(processNotification.execute).not.toHaveBeenCalled();
    });
  });

  describe('contrato sin configurar', () => {
    it.each(['INDEXER_EVENT_SCHEMA_VERSION', 'INDEXER_EVENT_SOURCE'])(
      'sin %s responde 503, audita y lo registra como error',
      async (key) => {
        delete env[key];

        await expect(
          useCase.execute({ rawBody: bodyOf(EVENT), ...HEADERS }),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);

        expect(register.recordRejectedDelivery).toHaveBeenCalledWith(
          WEBHOOK_PROVIDER_ENUM.INDEXER,
          expect.stringContaining(key),
          { signatureValid: true, eventType: 'contract_not_configured' },
        );
        expect(error).toHaveBeenCalled();
        expect(processNotification.execute).not.toHaveBeenCalled();
      },
    );
  });

  describe('cuerpo inválido', () => {
    it.each([
      [
        'un state que no corresponde al evento',
        bodyOf({ ...EVENT, payload: { ...PAYLOAD, state: 'INDEXED' } }),
      ],
      ['otra versión del esquema', bodyOf({ ...EVENT, schemaVersion: '2.0' })],
      ['el cuerpo plano anterior', bodyOf({ ...PAYLOAD, state: 'received' })],
      ['un cuerpo que no es JSON', Buffer.from('no es json')],
    ])(
      'responde 400, audita el motivo y lo registra ante %s',
      async (_, rawBody) => {
        await expect(
          useCase.execute({ rawBody, ...HEADERS }),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(register.recordRejectedDelivery).toHaveBeenCalledWith(
          WEBHOOK_PROVIDER_ENUM.INDEXER,
          expect.stringContaining('Payload del indexador inválido: '),
          { signatureValid: true, eventType: 'invalid_payload' },
        );
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('indexer_webhook.invalid_payload'),
        );
        expect(register.register).not.toHaveBeenCalled();
        expect(processNotification.execute).not.toHaveBeenCalled();
      },
    );
  });

  describe('documento no encontrado', () => {
    it('marca el evento FAILED, registra los identificadores y propaga el 404', async () => {
      const notFound = new NotFoundException('sin job');
      processNotification.execute.mockRejectedValue(notFound);

      await expect(
        useCase.execute({ rawBody: bodyOf(EVENT), ...HEADERS }),
      ).rejects.toBe(notFound);

      expect(register.markFailed).toHaveBeenCalledWith('evt-row-1', notFound);
      expect(register.markProcessed).not.toHaveBeenCalled();
      const [logged] = warn.mock.calls[0];
      expect(JSON.parse(logged)).toMatchObject({
        event: 'indexer_webhook.document_not_found',
        eventId: EVENT.eventId,
        jobId: PAYLOAD.jobId,
        clientDocumentId: PAYLOAD.clientDocumentId,
      });
      expect(error).not.toHaveBeenCalled();
    });
  });

  it('otro fallo del dominio se registra como error y se propaga', async () => {
    const conflict = new ConflictException('otro jobId');
    processNotification.execute.mockRejectedValue(conflict);

    await expect(
      useCase.execute({ rawBody: bodyOf(EVENT), ...HEADERS }),
    ).rejects.toBe(conflict);

    expect(register.markFailed).toHaveBeenCalledWith('evt-row-1', conflict);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('indexer_webhook.processing_failed'),
      expect.any(String),
    );
  });
});
