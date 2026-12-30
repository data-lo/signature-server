import { ConflictException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ProcessIndexerNotificationUseCase } from './process-indexer-notification.use-case';
import { DocumentIndexingJobEntity } from '../entities/document-indexing-job.entity';
import { DOCUMENT_INDEXING_STATUS_ENUM } from '../enum/document-indexing-status.enum';

const DOCUMENT_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const JOB_ID = '9f2c4e1a7b3d5f60819a2b3c4d5e6f70';
const EXTERNAL_DOCUMENT_ID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
const REQUEST_METADATA = { originType: 'digital_native' };

function jobWith(
  overrides: Partial<DocumentIndexingJobEntity> = {},
): DocumentIndexingJobEntity {
  return {
    id: 'job-1',
    documentId: DOCUMENT_ID,
    status: DOCUMENT_INDEXING_STATUS_ENUM.PENDING,
    externalJobId: null,
    externalDocumentId: null,
    receivedAt: null,
    completedAt: null,
    error: null,
    metadata: REQUEST_METADATA,
    ...overrides,
  } as DocumentIndexingJobEntity;
}

const NOTIFICATION = {
  jobId: JOB_ID,
  externalDocumentId: EXTERNAL_DOCUMENT_ID,
  clientDocumentId: DOCUMENT_ID,
};

describe('ProcessIndexerNotificationUseCase', () => {
  let repository: { findOne: jest.Mock; save: jest.Mock };
  let useCase: ProcessIndexerNotificationUseCase;

  beforeEach(() => {
    repository = {
      findOne: jest.fn(),
      save: jest.fn(async (job: DocumentIndexingJobEntity) => job),
    };
    const manager = { getRepository: jest.fn(() => repository) };

    useCase = new ProcessIndexerNotificationUseCase({
      transaction: jest.fn(async (work) => work(manager)),
    } as unknown as DataSource);
  });

  it('localiza el job por clientDocumentId, bloqueado y en su versión más reciente', async () => {
    repository.findOne.mockResolvedValue(jobWith());

    await useCase.execute({ ...NOTIFICATION, state: 'RECEIVED' });

    expect(repository.findOne).toHaveBeenCalledWith({
      where: { documentId: DOCUMENT_ID },
      order: { createdAt: 'DESC' },
      lock: { mode: 'pessimistic_write' },
    });
  });

  it('RECEIVED: pasa a RECEIVED y guarda los identificadores externos', async () => {
    const job = jobWith();
    repository.findOne.mockResolvedValue(job);

    await expect(
      useCase.execute({ ...NOTIFICATION, state: 'RECEIVED', duplicate: false }),
    ).resolves.toBe(true);

    expect(repository.save).toHaveBeenCalledWith(job);
    expect(job.status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.RECEIVED);
    expect(job.externalJobId).toBe(JOB_ID);
    expect(job.externalDocumentId).toBe(EXTERNAL_DOCUMENT_ID);
    expect(job.receivedAt).toBeInstanceOf(Date);
    expect(job.completedAt).toBeNull();
  });

  it('conserva en metadata la solicitud original y agrega la respuesta', async () => {
    const job = jobWith();
    repository.findOne.mockResolvedValue(job);

    await useCase.execute({
      ...NOTIFICATION,
      state: 'RECEIVED',
      duplicate: true,
      eventId: '0b8e7d52-4f1a-4c3e-9a57-6d2f1e8c9b10',
      emittedAt: '2026-10-30T12:00:00.000Z',
    });

    expect(job.metadata).toEqual({
      ...REQUEST_METADATA,
      response: {
        providerState: 'RECEIVED',
        duplicate: true,
        eventId: '0b8e7d52-4f1a-4c3e-9a57-6d2f1e8c9b10',
        emittedAt: '2026-10-30T12:00:00.000Z',
        receivedAt: job.receivedAt.toISOString(),
      },
    });
  });

  it('duplicate: true se procesa normalmente, sin error ni job nuevo', async () => {
    const job = jobWith();
    repository.findOne.mockResolvedValue(job);

    await useCase.execute({
      ...NOTIFICATION,
      state: 'RECEIVED',
      duplicate: true,
    });

    expect(repository.save).toHaveBeenCalledTimes(1);
    expect(repository.save.mock.calls[0][0].id).toBe('job-1');
    expect(job.status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.RECEIVED);
    expect(job.error).toBeNull();
  });

  it('INDEXED: pasa a INDEXED, cierra el job y limpia el error', async () => {
    const receivedAt = new Date('2026-10-31T12:00:00.000Z');
    const job = jobWith({
      status: DOCUMENT_INDEXING_STATUS_ENUM.RECEIVED,
      externalJobId: JOB_ID,
      externalDocumentId: EXTERNAL_DOCUMENT_ID,
      receivedAt,
      error: 'previo',
      metadata: {
        ...REQUEST_METADATA,
        response: { providerState: 'RECEIVED', duplicate: true },
      },
    });
    repository.findOne.mockResolvedValue(job);

    await expect(
      useCase.execute({ ...NOTIFICATION, state: 'INDEXED' }),
    ).resolves.toBe(true);

    expect(job.status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.INDEXED);
    expect(job.completedAt).toBeInstanceOf(Date);
    expect(job.error).toBeNull();
    expect(job.receivedAt).toBe(receivedAt);
    // Sin `duplicate` en esta entrega se conserva lo que dijo la anterior.
    expect(job.metadata.response).toEqual({
      providerState: 'INDEXED',
      duplicate: true,
      eventId: null,
      emittedAt: null,
      receivedAt: job.completedAt.toISOString(),
    });
  });

  it('INDEXED con resultado: guarda origen y conteos de páginas en metadata.result', async () => {
    const job = jobWith({
      status: DOCUMENT_INDEXING_STATUS_ENUM.RECEIVED,
    });
    repository.findOne.mockResolvedValue(job);
    const result = {
      organization: 'data-lo',
      origin: 'FIRMALO',
      originType: 'DIGITAL_NATIVE',
      originReference: 'created-documents/2026/10/contrato-0045.pdf',
      totalPages: 12,
      indexedPages: 11,
      failedPages: 1,
    };

    await expect(
      useCase.execute({
        ...NOTIFICATION,
        state: 'INDEXED',
        eventId: '5d1f0c3a-8e2b-4b7a-9c6d-1e2f3a4b5c6d',
        emittedAt: '2026-10-30T12:03:10.000Z',
        result,
      }),
    ).resolves.toBe(true);

    expect(job.status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.INDEXED);
    expect(job.completedAt).toBeInstanceOf(Date);
    expect(job.metadata).toMatchObject({
      ...REQUEST_METADATA,
      response: {
        providerState: 'INDEXED',
        eventId: '5d1f0c3a-8e2b-4b7a-9c6d-1e2f3a4b5c6d',
        emittedAt: '2026-10-30T12:03:10.000Z',
      },
      result,
    });
  });

  it('sin resultado no agrega metadata.result', async () => {
    const job = jobWith();
    repository.findOne.mockResolvedValue(job);

    await useCase.execute({ ...NOTIFICATION, state: 'RECEIVED' });

    expect(job.metadata).not.toHaveProperty('result');
  });

  it('FAILED: pasa a FAILED, cierra el job y guarda el detalle', async () => {
    const job = jobWith({
      status: DOCUMENT_INDEXING_STATUS_ENUM.RECEIVED,
      externalJobId: JOB_ID,
    });
    repository.findOne.mockResolvedValue(job);

    await useCase.execute({
      ...NOTIFICATION,
      state: 'FAILED',
      error: 'PDF ilegible',
    });

    expect(job.status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.FAILED);
    expect(job.completedAt).toBeInstanceOf(Date);
    expect(job.error).toBe('PDF ilegible');
  });

  it.each([[undefined], [''], [{ code: 500 }]])(
    'failed: sin un detalle legible (%j) guarda un mensaje genérico',
    async (error) => {
      const job = jobWith();
      repository.findOne.mockResolvedValue(job);

      await useCase.execute({ ...NOTIFICATION, state: 'FAILED', error });

      expect(job.error).toBe('El indexador reportó un fallo sin detalle');
    },
  );

  it('un resultado final sin RECEIVED previo identifica igual el job', async () => {
    const job = jobWith();
    repository.findOne.mockResolvedValue(job);

    await useCase.execute({ ...NOTIFICATION, state: 'INDEXED' });

    expect(job.status).toBe(DOCUMENT_INDEXING_STATUS_ENUM.INDEXED);
    expect(job.externalJobId).toBe(JOB_ID);
    expect(job.externalDocumentId).toBe(EXTERNAL_DOCUMENT_ID);
    expect(job.receivedAt).toBeNull();
  });

  it.each([
    [DOCUMENT_INDEXING_STATUS_ENUM.RECEIVED, 'RECEIVED'],
    [DOCUMENT_INDEXING_STATUS_ENUM.INDEXED, 'RECEIVED'],
    [DOCUMENT_INDEXING_STATUS_ENUM.INDEXED, 'INDEXED'],
    [DOCUMENT_INDEXING_STATUS_ENUM.INDEXED, 'FAILED'],
    [DOCUMENT_INDEXING_STATUS_ENUM.FAILED, 'RECEIVED'],
    [DOCUMENT_INDEXING_STATUS_ENUM.FAILED, 'INDEXED'],
    [DOCUMENT_INDEXING_STATUS_ENUM.FAILED, 'FAILED'],
  ] as const)(
    'un job en %s ignora una notificación %s sin modificarse',
    async (status, state) => {
      const job = jobWith({ status, externalJobId: JOB_ID });
      const before = { ...job };
      repository.findOne.mockResolvedValue(job);

      await expect(useCase.execute({ ...NOTIFICATION, state })).resolves.toBe(
        false,
      );

      expect(repository.save).not.toHaveBeenCalled();
      expect(job).toEqual(before);
    },
  );

  it('sin job para el documento lanza NotFoundException', async () => {
    repository.findOne.mockResolvedValue(null);

    await expect(
      useCase.execute({ ...NOTIFICATION, state: 'RECEIVED' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(repository.save).not.toHaveBeenCalled();
  });

  it('un jobId distinto al del job lanza ConflictException sin modificarlo', async () => {
    repository.findOne.mockResolvedValue(
      jobWith({
        status: DOCUMENT_INDEXING_STATUS_ENUM.RECEIVED,
        externalJobId: 'otro-job',
      }),
    );

    await expect(
      useCase.execute({ ...NOTIFICATION, state: 'INDEXED' }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(repository.save).not.toHaveBeenCalled();
  });
});
