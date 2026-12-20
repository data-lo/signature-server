import { Logger } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

import { PENDING_PUBLICATION_BATCH } from './outbox.service';
import {
  PUBLISH_PENDING_EVENTS_MAX_ROUNDS,
  PublishPendingEventsJob,
} from './publish-pending-events.job';

describe('PublishPendingEventsJob', () => {
  let flush: jest.Mock;
  let job: PublishPendingEventsJob;

  beforeEach(() => {
    flush = jest.fn().mockResolvedValue(0);
    job = new PublishPendingEventsJob({ flush } as never);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('se programa cada minuto, sin solapes, como publish-pending-events', () => {
    expect(
      Reflect.getMetadata(
        SCHEDULE_CRON_OPTIONS,
        PublishPendingEventsJob.prototype.run,
      ),
    ).toMatchObject({
      cronTime: CronExpression.EVERY_MINUTE,
      name: 'publish-pending-events',
      waitForCompletion: true,
    });
  });

  it('sin pendientes: una sola ronda y no registra nada', async () => {
    await expect(job.run()).resolves.toBe(0);

    expect(flush).toHaveBeenCalledTimes(1);
    expect(Logger.prototype.log).not.toHaveBeenCalled();
  });

  it('repite mientras los lotes salgan completos y registra el resultado', async () => {
    flush
      .mockResolvedValueOnce(PENDING_PUBLICATION_BATCH)
      .mockResolvedValueOnce(3);

    await expect(job.run()).resolves.toBe(PENDING_PUBLICATION_BATCH + 3);

    expect(flush).toHaveBeenCalledTimes(2);
    expect(Logger.prototype.log).toHaveBeenCalledWith(
      JSON.stringify({
        event: 'outbox.recovery.run',
        published: PENDING_PUBLICATION_BATCH + 3,
        rounds: 2,
      }),
    );
  });

  it('no pasa del tope de rondas', async () => {
    flush.mockResolvedValue(PENDING_PUBLICATION_BATCH);

    await job.run();

    expect(flush).toHaveBeenCalledTimes(PUBLISH_PENDING_EVENTS_MAX_ROUNDS);
  });

  it('no lanza si flush falla: lo registra', async () => {
    flush.mockRejectedValue(new Error('inesperado'));
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(job.run()).resolves.toBe(0);
    expect(error).toHaveBeenCalled();
  });
});
