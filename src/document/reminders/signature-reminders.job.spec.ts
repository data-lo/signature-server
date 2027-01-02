import { Logger } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

import { SignatureRemindersJob } from './signature-reminders.job';

describe('SignatureRemindersJob', () => {
  let execute: jest.Mock;
  let job: SignatureRemindersJob;

  beforeEach(() => {
    execute = jest.fn().mockResolvedValue({
      enabled: true,
      found: 0,
      reserved: 0,
      finished: 0,
    });
    job = new SignatureRemindersJob({ execute } as never);
  });

  afterEach(() => jest.restoreAllMocks());

  it('se programa cada 10 minutos, sin solapes, como signature-reminders', () => {
    const options = Reflect.getMetadata(
      SCHEDULE_CRON_OPTIONS,
      SignatureRemindersJob.prototype.run,
    );

    expect(options).toMatchObject({
      cronTime: CronExpression.EVERY_10_MINUTES,
      name: 'signature-reminders',
      waitForCompletion: true,
    });
  });

  it('ejecuta el caso de uso', async () => {
    await job.run();

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('no lanza si el caso de uso falla: lo registra', async () => {
    execute.mockRejectedValue(new Error('conexión perdida'));
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(job.run()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
  });
});
