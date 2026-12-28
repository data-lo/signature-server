import { createHmac } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import * as request from 'supertest';

import { applyGlobalApiPrefix } from './../src/common/constants/api-prefix.constants';
import { ProcessIndexerNotificationUseCase } from './../src/document/applications/process-indexer-notification.use-case';
import { DocumentIndexingJobEntity } from './../src/document/entities/document-indexing-job.entity';
import { DOCUMENT_INDEXING_STATUS_ENUM } from './../src/document/enum/document-indexing-status.enum';
import { IndexerWebhookController } from './../src/webhooks/indexer-webhook.controller';
import { ReceiveIndexerWebhookUseCase } from './../src/webhooks/applications/receive-indexer-webhook.use-case';
import { RegisterWebhookEventUseCase } from './../src/webhooks/applications/register-webhook-event.use-case';
import { IndexerWebhookSignatureVerifierService } from './../src/webhooks/indexer/indexer-webhook-signature-verifier.service';
import { WebhookEventEntity } from './../src/webhooks/entities/webhook-event.entity';
import { WEBHOOK_PROCESSING_STATUS_ENUM } from './../src/webhooks/enums/webhook-processing-status.enum';
import { WEBHOOK_PROVIDER_ENUM } from './../src/webhooks/enums/webhook-provider.enum';
import {
  createDataSourceStub,
  createInMemoryRepository,
  InMemoryRepository,
} from './billing-e2e-fixtures';

/** Secreto de esta prueba: la firma se genera acá mismo y la verificación es la real. */
const WEBHOOK_SECRET = 'secreto_de_pruebas_e2e';
const ENDPOINT = '/api/v1/webhooks/indexer';

const SCHEMA_VERSION = '1.0';
const SOURCE = 'document-indexer';
const DOCUMENT_ID = '7f0e2a8c-1111-4a2b-9c3d-000000000001';
const PAYLOAD = {
  jobId: 'job_01JBX7K2N3',
  documentId: '3f2c9a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b',
  clientDocumentId: DOCUMENT_ID,
  state: 'RECEIVED',
  duplicate: false,
};
/** El sobre de `INDEXING_ENQUEUED` del contrato del indexador. */
const EVENT = {
  schemaVersion: SCHEMA_VERSION,
  eventId: '0b8e7d52-4f1a-4c3e-9a57-6d2f1e8c9b10',
  eventType: 'INDEXING_ENQUEUED',
  emittedAt: '2026-10-30T12:00:00.000Z',
  source: SOURCE,
  payload: PAYLOAD,
};
const COMPLETED_PAYLOAD = {
  jobId: PAYLOAD.jobId,
  documentId: PAYLOAD.documentId,
  clientDocumentId: DOCUMENT_ID,
  organization: 'data-lo',
  origin: 'FIRMALO',
  originType: 'DIGITAL_NATIVE',
  originReference: 'created-documents/2026/10/contrato-0045.pdf',
  state: 'INDEXED',
  totalPages: 12,
  indexedPages: 12,
  failedPages: 0,
};
/** El sobre de `INDEXING_COMPLETED` del contrato del indexador. */
const COMPLETED_EVENT = {
  schemaVersion: SCHEMA_VERSION,
  eventId: '5d1f0c3a-8e2b-4b7a-9c6d-1e2f3a4b5c6d',
  eventType: 'INDEXING_COMPLETED',
  emittedAt: '2026-10-30T12:03:10.000Z',
  source: SOURCE,
  payload: COMPLETED_PAYLOAD,
};
const CONFIG: Record<string, string> = {
  INDEXER_WEBHOOK_SECRET: WEBHOOK_SECRET,
  INDEXER_EVENT_SCHEMA_VERSION: SCHEMA_VERSION,
  INDEXER_EVENT_SOURCE: SOURCE,
};

describe('POST /api/v1/webhooks/indexer (e2e)', () => {
  let app: INestApplication;
  let jobs: InMemoryRepository<DocumentIndexingJobEntity>;
  let events: InMemoryRepository<WebhookEventEntity>;

  /** Envía `body` tal cual, firmado salvo que se indique otra firma. */
  function deliver(body: unknown, signature?: string) {
    const rawBody = typeof body === 'string' ? body : JSON.stringify(body);

    return request(app.getHttpServer())
      .post(ENDPOINT)
      .set('content-type', 'application/json')
      .set(
        'x-signature',
        signature ??
          createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex'),
      )
      .set('x-timestamp', String(Math.floor(Date.now() / 1000)))
      .send(rawBody);
  }

  beforeEach(async () => {
    jobs = createInMemoryRepository<DocumentIndexingJobEntity>([
      {
        id: 'job-1',
        documentId: DOCUMENT_ID,
        status: DOCUMENT_INDEXING_STATUS_ENUM.PENDING,
        externalJobId: null,
        externalDocumentId: null,
        receivedAt: null,
        completedAt: null,
        error: null,
        metadata: { originType: 'digital_native' },
        createdAt: new Date('2026-10-31T12:00:00.000Z'),
      } as unknown as DocumentIndexingJobEntity,
    ]);
    events = createInMemoryRepository<WebhookEventEntity>();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [IndexerWebhookController],
      providers: [
        ReceiveIndexerWebhookUseCase,
        RegisterWebhookEventUseCase,
        IndexerWebhookSignatureVerifierService,
        ProcessIndexerNotificationUseCase,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) => CONFIG[key],
          },
        },
        {
          provide: getRepositoryToken(WebhookEventEntity),
          useValue: events,
        },
        {
          provide: getDataSourceToken(),
          useValue: createDataSourceStub(
            new Map<unknown, InMemoryRepository<never>>([
              [
                DocumentIndexingJobEntity,
                jobs as unknown as InMemoryRepository<never>,
              ],
            ]),
          ).dataSource,
        },
      ],
    }).compile();

    app = moduleFixture.createNestApplication({ rawBody: true });
    applyGlobalApiPrefix(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('INDEXING_ENQUEUED válido: localiza el job por clientDocumentId y guarda jobId, documentId y estado', async () => {
    await deliver(EVENT).expect(200, { received: true, duplicate: false });

    expect(jobs.rows).toHaveLength(1);
    expect(jobs.rows[0]).toMatchObject({
      status: DOCUMENT_INDEXING_STATUS_ENUM.RECEIVED,
      externalJobId: PAYLOAD.jobId,
      externalDocumentId: PAYLOAD.documentId,
      metadata: {
        originType: 'digital_native',
        response: {
          providerState: 'RECEIVED',
          duplicate: false,
          eventId: EVENT.eventId,
          emittedAt: EVENT.emittedAt,
        },
      },
    });
    expect(jobs.rows[0].receivedAt).toBeInstanceOf(Date);
    expect(events.rows[0]).toMatchObject({
      provider: WEBHOOK_PROVIDER_ENUM.INDEXER,
      providerEventId: EVENT.eventId,
      eventType: 'INDEXING_ENQUEUED',
      processingStatus: WEBHOOK_PROCESSING_STATUS_ENUM.PROCESSED,
    });
  });

  it('duplicate: true se guarda y el job queda RECEIVED igual', async () => {
    await deliver({
      ...EVENT,
      payload: { ...PAYLOAD, duplicate: true },
    }).expect(200, { received: true, duplicate: false });

    expect(jobs.rows[0]).toMatchObject({
      status: DOCUMENT_INDEXING_STATUS_ENUM.RECEIVED,
      externalJobId: PAYLOAD.jobId,
      metadata: { response: { duplicate: true } },
    });
  });

  it('una reentrega del mismo eventId responde 200 sin volver a aplicarse', async () => {
    await deliver(EVENT).expect(200);
    const receivedAt = jobs.rows[0].receivedAt;

    await deliver(EVENT).expect(200, { received: true, duplicate: true });

    expect(jobs.rows[0].receivedAt).toBe(receivedAt);
    expect(events.rows).toHaveLength(1);
  });

  it('un RECEIVED tardío no degrada un job INDEXED', async () => {
    jobs.rows[0].status = DOCUMENT_INDEXING_STATUS_ENUM.INDEXED;

    await deliver(EVENT).expect(200, { received: true, duplicate: true });

    expect(jobs.rows[0].status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.INDEXED);
    expect(jobs.rows[0].receivedAt).toBeNull();
  });

  it('una firma inválida responde 401, audita y no toca el job', async () => {
    await deliver(EVENT, 'firma-falsa').expect(401);

    expect(jobs.rows[0].status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.PENDING);
    expect(events.rows[0]).toMatchObject({
      provider: WEBHOOK_PROVIDER_ENUM.INDEXER,
      signatureValid: false,
      payload: null,
    });
  });

  it.each([
    [
      'un state que no corresponde al evento',
      { ...EVENT, payload: { ...PAYLOAD, state: 'PROCESSING' } },
    ],
    ['otra versión del esquema', { ...EVENT, schemaVersion: '2.0' }],
    ['otro origen', { ...EVENT, source: 'otro-servicio' }],
    ['un eventType desconocido', { ...EVENT, eventType: 'INDEXING_DONE' }],
    [
      'sin duplicate',
      { ...EVENT, payload: { ...PAYLOAD, duplicate: undefined } },
    ],
    ['el cuerpo plano anterior', { ...PAYLOAD, state: 'received' }],
    ['un cuerpo que no es objeto', '[]'],
  ])(
    '%s responde 400, deja el motivo en la bitácora y no toca el job',
    async (_, body) => {
      await deliver(body).expect(400);

      expect(jobs.rows[0].status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.PENDING);
      expect(events.rows[0]).toMatchObject({
        signatureValid: true,
        eventType: 'invalid_payload',
        error: expect.stringContaining('Payload del indexador inválido: '),
      });
    },
  );

  it('un documento sin trabajo de indexación responde 404 y deja el incidente en la bitácora', async () => {
    await deliver({
      ...EVENT,
      payload: {
        ...PAYLOAD,
        clientDocumentId: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed',
      },
    }).expect(404);

    expect(jobs.rows[0].status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.PENDING);
    expect(events.rows[0]).toMatchObject({
      provider: WEBHOOK_PROVIDER_ENUM.INDEXER,
      providerEventId: EVENT.eventId,
      processingStatus: WEBHOOK_PROCESSING_STATUS_ENUM.FAILED,
      error: expect.stringContaining('NotFoundException'),
    });
  });

  it('sin el contrato configurado responde 503 y no toca el job', async () => {
    delete CONFIG.INDEXER_EVENT_SOURCE;
    try {
      await deliver(EVENT).expect(503);
    } finally {
      CONFIG.INDEXER_EVENT_SOURCE = SOURCE;
    }

    expect(jobs.rows[0].status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.PENDING);
    expect(events.rows[0]).toMatchObject({
      eventType: 'contract_not_configured',
    });
  });

  describe('INDEXING_COMPLETED', () => {
    it('tras INDEXING_ENQUEUED deja el job INDEXED y guarda identificadores, origen y páginas', async () => {
      await deliver(EVENT).expect(200);

      await deliver(COMPLETED_EVENT).expect(200, {
        received: true,
        duplicate: false,
      });

      expect(jobs.rows).toHaveLength(1);
      expect(jobs.rows[0]).toMatchObject({
        status: DOCUMENT_INDEXING_STATUS_ENUM.INDEXED,
        externalJobId: COMPLETED_PAYLOAD.jobId,
        externalDocumentId: COMPLETED_PAYLOAD.documentId,
        error: null,
        metadata: {
          originType: 'digital_native',
          response: {
            providerState: 'INDEXED',
            eventId: COMPLETED_EVENT.eventId,
            emittedAt: COMPLETED_EVENT.emittedAt,
          },
          result: {
            organization: 'data-lo',
            origin: 'FIRMALO',
            originType: 'DIGITAL_NATIVE',
            originReference: COMPLETED_PAYLOAD.originReference,
            totalPages: 12,
            indexedPages: 12,
            failedPages: 0,
          },
        },
      });
      expect(jobs.rows[0].receivedAt).toBeInstanceOf(Date);
      expect(jobs.rows[0].completedAt).toBeInstanceOf(Date);
      expect(events.rows.map((row) => row.eventType)).toEqual([
        'INDEXING_ENQUEUED',
        'INDEXING_COMPLETED',
      ]);
      expect(events.rows[1]).toMatchObject({
        providerEventId: COMPLETED_EVENT.eventId,
        processingStatus: WEBHOOK_PROCESSING_STATUS_ENUM.PROCESSED,
      });
    });

    it('sin INDEXING_ENQUEUED previo identifica igual el job', async () => {
      await deliver(COMPLETED_EVENT).expect(200);

      expect(jobs.rows[0]).toMatchObject({
        status: DOCUMENT_INDEXING_STATUS_ENUM.INDEXED,
        externalJobId: COMPLETED_PAYLOAD.jobId,
      });
    });

    it('el mismo eventId repetido responde 200 sin otro registro ni otra actualización', async () => {
      await deliver(COMPLETED_EVENT).expect(200);
      const { completedAt, metadata } = jobs.rows[0];

      await deliver(COMPLETED_EVENT).expect(200, {
        received: true,
        duplicate: true,
      });

      expect(events.rows).toHaveLength(1);
      expect(jobs.rows[0].completedAt).toBe(completedAt);
      expect(jobs.rows[0].metadata).toEqual(metadata);
    });

    it('otro eventId sobre un job ya INDEXED no lo vuelve a actualizar', async () => {
      await deliver(COMPLETED_EVENT).expect(200);
      const { completedAt } = jobs.rows[0];

      await deliver({
        ...COMPLETED_EVENT,
        eventId: '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d',
        payload: { ...COMPLETED_PAYLOAD, indexedPages: 5 },
      }).expect(200, { received: true, duplicate: true });

      expect(jobs.rows[0].completedAt).toBe(completedAt);
      expect(jobs.rows[0].metadata.result).toMatchObject({ indexedPages: 12 });
    });

    it.each([
      ['un state que no corresponde', { state: 'RECEIVED' }],
      ['sin originReference', { originReference: undefined }],
      ['conteos inválidos', { totalPages: 2, indexedPages: 3 }],
      ['un clientDocumentId que no es UUID', { clientDocumentId: 'doc-1' }],
    ])(
      '%s responde 400, deja el motivo en la bitácora y no toca el job',
      async (_, changes) => {
        await deliver({
          ...COMPLETED_EVENT,
          payload: { ...COMPLETED_PAYLOAD, ...changes },
        }).expect(400);

        expect(jobs.rows[0].status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.PENDING);
        expect(events.rows[0]).toMatchObject({
          signatureValid: true,
          eventType: 'invalid_payload',
          error: expect.stringContaining('Payload del indexador inválido: '),
        });
      },
    );

    it('un documento sin trabajo de indexación responde 404 y deja el incidente en la bitácora', async () => {
      await deliver({
        ...COMPLETED_EVENT,
        payload: {
          ...COMPLETED_PAYLOAD,
          clientDocumentId: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed',
        },
      }).expect(404);

      expect(jobs.rows[0].status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.PENDING);
      expect(events.rows[0]).toMatchObject({
        providerEventId: COMPLETED_EVENT.eventId,
        eventType: 'INDEXING_COMPLETED',
        processingStatus: WEBHOOK_PROCESSING_STATUS_ENUM.FAILED,
        error: expect.stringContaining('NotFoundException'),
      });
    });
  });
});
