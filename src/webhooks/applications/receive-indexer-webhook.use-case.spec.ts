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
const COMPLETED_PAYLOAD = {
  jobId: 'job_01JBX7K2N3',
  documentId: '3f2c9a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b',
  clientDocumentId: '7f0e2a8c-1111-4a2b-9c3d-000000000001',
  organization: 'data-lo',
  origin: 'FIRMALO',
  originType: 'DIGITAL_NATIVE',
  originReference: 'created-documents/2026/10/contrato-0045.pdf',
  state: 'INDEXED',
  totalPages: 12,
  indexedPages: 12,
  failedPages: 0,
};
const COMPLETED_EVENT = {
  schemaVersion: '1.0',
  eventId: '5d1f0c3a-8e2b-4b7a-9c6d-1e2f3a4b5c6d',
  eventType: 'INDEXING_COMPLETED',
  emittedAt: '2026-10-30T12:03:10.000Z',
  source: 'document-indexer',
  payload: COMPLETED_PAYLOAD,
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

  describe('INDEXING_COMPLETED', () => {
    it('entrega al dominio el estado INDEXED con origen y conteos de páginas, localizando por clientDocumentId', async () => {
      const result = await useCase.execute({
        rawBody: bodyOf(COMPLETED_EVENT),
        ...HEADERS,
      });

      expect(processNotification.execute).toHaveBeenCalledWith({
        jobId: COMPLETED_PAYLOAD.jobId,
        externalDocumentId: COMPLETED_PAYLOAD.documentId,
        clientDocumentId: COMPLETED_PAYLOAD.clientDocumentId,
        state: 'INDEXED',
        eventId: COMPLETED_EVENT.eventId,
        emittedAt: COMPLETED_EVENT.emittedAt,
        result: {
          organization: 'data-lo',
          origin: 'FIRMALO',
          originType: 'DIGITAL_NATIVE',
          originReference: 'created-documents/2026/10/contrato-0045.pdf',
          totalPages: 12,
          indexedPages: 12,
          failedPages: 0,
        },
      });
      expect(register.register).toHaveBeenCalledWith({
        provider: WEBHOOK_PROVIDER_ENUM.INDEXER,
        providerEventId: COMPLETED_EVENT.eventId,
        providerResourceId: COMPLETED_PAYLOAD.jobId,
        eventType: 'INDEXING_COMPLETED',
        payload: COMPLETED_EVENT,
      });
      expect(register.markProcessed).toHaveBeenCalledWith('evt-row-1');
      expect(result).toEqual({ received: true, duplicate: false });
      expect(warn).not.toHaveBeenCalled();
    });

    it('el mismo eventId ya procesado responde 200 sin volver a tocar el dominio', async () => {
      register.register.mockResolvedValue({
        event: { id: 'evt-row-1' },
        alreadyProcessed: true,
      });

      await expect(
        useCase.execute({ rawBody: bodyOf(COMPLETED_EVENT), ...HEADERS }),
      ).resolves.toEqual({ received: true, duplicate: true });

      expect(processNotification.execute).not.toHaveBeenCalled();
      expect(register.markProcessed).not.toHaveBeenCalled();
    });

    it('avisa en el log cuando quedaron páginas sin indexar', async () => {
      await useCase.execute({
        rawBody: bodyOf({
          ...COMPLETED_EVENT,
          payload: { ...COMPLETED_PAYLOAD, indexedPages: 10, failedPages: 2 },
        }),
        ...HEADERS,
      });

      const [logged] = warn.mock.calls[0];
      expect(JSON.parse(logged)).toMatchObject({
        event: 'indexer_webhook.partial_indexing',
        eventId: COMPLETED_EVENT.eventId,
        clientDocumentId: COMPLETED_PAYLOAD.clientDocumentId,
        failedPages: 2,
      });
    });

    it('no avisa de páginas fallidas si el dominio ignoró la entrega', async () => {
      processNotification.execute.mockResolvedValue(false);

      await useCase.execute({
        rawBody: bodyOf({
          ...COMPLETED_EVENT,
          payload: { ...COMPLETED_PAYLOAD, indexedPages: 10, failedPages: 2 },
        }),
        ...HEADERS,
      });

      expect(warn).not.toHaveBeenCalled();
    });

    it.each([
      ['un state que no corresponde', { state: 'RECEIVED' }],
      ['sin datos de origen', { originReference: '' }],
      ['conteos inválidos', { totalPages: -1 }],
    ])('responde 400 y audita ante %s', async (_, changes) => {
      await expect(
        useCase.execute({
          rawBody: bodyOf({
            ...COMPLETED_EVENT,
            payload: { ...COMPLETED_PAYLOAD, ...changes },
          }),
          ...HEADERS,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(register.recordRejectedDelivery).toHaveBeenCalledWith(
        WEBHOOK_PROVIDER_ENUM.INDEXER,
        expect.stringContaining('Payload del indexador inválido: '),
        { signatureValid: true, eventType: 'invalid_payload' },
      );
      expect(processNotification.execute).not.toHaveBeenCalled();
    });

    it('sin documento asociado marca FAILED, registra los identificadores y propaga el 404', async () => {
      const notFound = new NotFoundException('sin job');
      processNotification.execute.mockRejectedValue(notFound);

      await expect(
        useCase.execute({ rawBody: bodyOf(COMPLETED_EVENT), ...HEADERS }),
      ).rejects.toBe(notFound);

      expect(register.markFailed).toHaveBeenCalledWith('evt-row-1', notFound);
      const [logged] = warn.mock.calls[0];
      expect(JSON.parse(logged)).toMatchObject({
        event: 'indexer_webhook.document_not_found',
        eventType: 'INDEXING_COMPLETED',
        eventId: COMPLETED_EVENT.eventId,
        jobId: COMPLETED_PAYLOAD.jobId,
        clientDocumentId: COMPLETED_PAYLOAD.clientDocumentId,
      });
    });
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
