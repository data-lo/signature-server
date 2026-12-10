import { In } from 'typeorm';

import { DocumentEntity } from '../../entities/document.entity';
import { DOCUMENT_STATUS_ENUM } from '../../enum/document-status.enum';
import { DEFAULT_SEALING_WORKER_SETTINGS } from '../config/sealing-worker.config';
import { SEALING_JOB_STATUS_ENUM } from '../enums/sealing-job-status.enum';
import { SealingJobLeaseService } from './sealing-job-lease.service';

describe('SealingJobLeaseService.startHeartbeat', () => {
  let service: SealingJobLeaseService;
  let renew: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    service = new SealingJobLeaseService(
      {} as never,
      {
        settings: { ...DEFAULT_SEALING_WORKER_SETTINGS, heartbeatSeconds: 30 },
      } as never,
    );
    renew = jest.spyOn(service, 'renew');
  });

  afterEach(() => jest.useRealTimers());

  /** Avanza el reloj y deja correr las promesas de la renovación. */
  async function tick(ms: number) {
    await jest.advanceTimersByTimeAsync(ms);
  }

  it('renueva cada 30 s mientras el trabajo sigue siendo suyo', async () => {
    renew.mockResolvedValue(true);
    const heartbeat = service.startHeartbeat('job-1', 'lease-1');

    await tick(29_000);
    expect(renew).not.toHaveBeenCalled();
    await tick(1_000);
    await tick(30_000);

    expect(renew).toHaveBeenCalledTimes(2);
    expect(renew).toHaveBeenCalledWith('job-1', 'lease-1');
    expect(heartbeat.signal.aborted).toBe(false);
    heartbeat.stop();
  });

  it('si la renovación no encuentra el trabajo, aborta la señal y deja de renovar', async () => {
    renew.mockResolvedValue(false);
    const heartbeat = service.startHeartbeat('job-1', 'lease-1');

    await tick(30_000);
    await tick(60_000);

    expect(heartbeat.signal.aborted).toBe(true);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('un fallo de la base al renovar no aborta: lo intenta en el siguiente latido', async () => {
    renew.mockRejectedValueOnce(new Error('db')).mockResolvedValue(true);
    const heartbeat = service.startHeartbeat('job-1', 'lease-1');

    await tick(60_000);

    expect(heartbeat.signal.aborted).toBe(false);
    expect(renew).toHaveBeenCalledTimes(2);
    heartbeat.stop();
  });

  it('stop detiene las renovaciones', async () => {
    renew.mockResolvedValue(true);
    service.startHeartbeat('job-1', 'lease-1').stop();

    await tick(90_000);

    expect(renew).not.toHaveBeenCalled();
  });
});

describe('SealingJobLeaseService.recordFailure', () => {
  /** Transacción simulada: el UPDATE del trabajo devuelve `affected` y la fila con su documento. */
  function build(affected: number) {
    const execute = jest.fn().mockResolvedValue({
      affected,
      raw: affected ? [{ document_id: 'doc-1' }] : [],
    });
    const builder = {
      update: () => builder,
      set: () => builder,
      where: () => builder,
      andWhere: () => builder,
      returning: () => builder,
      execute,
    };
    const manager = {
      createQueryBuilder: () => builder,
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const repository = {
      manager: {
        transaction: jest.fn(async (work: (m: unknown) => unknown) =>
          work(manager),
        ),
      },
    };
    const service = new SealingJobLeaseService(
      repository as never,
      { settings: DEFAULT_SEALING_WORKER_SETTINGS } as never,
    );
    return { service, manager };
  }

  const failure = {
    kind: 'RETRYABLE',
    code: 'SEAL_SERVICE_UNAVAILABLE',
    message: 'Seal Service no respondió.',
    phase: 'GENERATING_SEAL',
    upstreamStatus: 503,
  } as never;

  it.each([
    [
      SEALING_JOB_STATUS_ENUM.RETRY_SCHEDULED,
      DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
    ],
    [SEALING_JOB_STATUS_ENUM.DEAD, DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED],
    [
      SEALING_JOB_STATUS_ENUM.RECONCILIATION_REQUIRED,
      DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED,
    ],
  ])(
    'un trabajo que queda en %s deja el documento en %s, en la misma transacción',
    async (jobStatus, documentStatus) => {
      const { service, manager } = build(1);

      const recorded = await service.recordFailure(
        'job-1',
        'lease-1',
        { status: jobStatus, nextAttemptAt: null, exhausted: false } as never,
        failure,
      );

      expect(recorded).toBe(true);
      expect(manager.update).toHaveBeenCalledWith(
        DocumentEntity,
        expect.objectContaining({ id: In(['doc-1']) }),
        { status: documentStatus },
      );
    },
  );

  it('si el trabajo ya era de otro worker, no toca el documento', async () => {
    const { service, manager } = build(0);

    const recorded = await service.recordFailure(
      'job-1',
      'lease-1',
      {
        status: SEALING_JOB_STATUS_ENUM.DEAD,
        nextAttemptAt: null,
        exhausted: true,
      } as never,
      failure,
    );

    expect(recorded).toBe(false);
    expect(manager.update).not.toHaveBeenCalled();
  });
});
