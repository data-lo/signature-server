import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { ProcessDueRemindersUseCase } from './process-due-reminders.use-case';

/**
 * Proceso programado de recordatorios de firma: cada diez minutos procesa un lote de
 * recordatorios vencidos (`ProcessDueRemindersUseCase`).
 *
 * - **Sin solapes dentro de una instancia**: `waitForCompletion` no arranca una pasada mientras la
 *   anterior sigue. **Entre instancias** lo resuelve Postgres con `FOR UPDATE SKIP LOCKED` y la
 *   reserva de cada recordatorio (`ReminderClaimsService`).
 * - **`DOCUMENT_SIGNATURE_REMINDERS_ENABLED=false`** (por omisión): el caso de uso no consulta
 *   nada; los vencidos se retoman al activarlo.
 *
 * `ScheduleModule.forRoot()` vive en `WebhooksModule` y descubre este `@Cron` en cualquier módulo.
 */
@Injectable()
export class SignatureRemindersJob {
  private readonly logger = new Logger(SignatureRemindersJob.name);

  constructor(
    private readonly processDueReminders: ProcessDueRemindersUseCase,
  ) {}

  /**
   * Pasada programada. Nunca lanza: un fallo se registra y no tumba el scheduler.
   *
   * @returns Nada.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * await job.run();
   * ```
   */
  @Cron(CronExpression.EVERY_10_MINUTES, {
    name: 'signature-reminders',
    waitForCompletion: true,
  })
  async run(): Promise<void> {
    try {
      const summary = await this.processDueReminders.execute();
      if (summary.found > 0 || summary.recovery.found > 0) {
        this.logger.log(
          JSON.stringify({ event: 'signature_reminders.run', ...summary }),
        );
      }
    } catch (error) {
      this.logger.error(
        JSON.stringify({
          event: 'signature_reminders.run_failed',
          error: error instanceof Error ? error.name : 'Error',
        }),
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
