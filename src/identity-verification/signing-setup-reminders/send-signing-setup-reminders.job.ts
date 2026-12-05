import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { SigningSetupRemindersConfig } from './signing-setup-reminders.config';
import { SendSigningSetupRemindersUseCase } from './send-signing-setup-reminders.use-case';

/**
 * Proceso programado de recordatorios de configuración de firma: cada diez minutos revisa los
 * pendientes y envía los que ya cumplieron 48 horas (`SendSigningSetupRemindersUseCase`).
 *
 * - **Sin solapes dentro de una instancia**: `waitForCompletion` no arranca una pasada mientras la
 *   anterior sigue. **Entre instancias** lo resuelve Postgres con el reclamo de cada recordatorio
 *   (`SigningSetupReminderClaimsService`).
 * - **`SIGNING_SETUP_REMINDERS_ENABLED=false`** (por omisión) no envía nada; los pendientes se
 *   retoman al activarlo.
 *
 * `ScheduleModule.forRoot()` vive en `WebhooksModule` y descubre este `@Cron` en cualquier módulo.
 */
@Injectable()
export class SendSigningSetupRemindersJob {
  private readonly logger = new Logger(SendSigningSetupRemindersJob.name);

  constructor(
    private readonly config: SigningSetupRemindersConfig,
    private readonly sendReminders: SendSigningSetupRemindersUseCase,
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
    name: 'send-signing-setup-reminders',
    waitForCompletion: true,
  })
  async run(): Promise<void> {
    if (!this.config.settings.enabled) return;

    try {
      const summary = await this.sendReminders.execute(
        this.config.settings.batchSize,
      );
      if (summary.claimed > 0 || summary.created > 0) {
        this.logger.log(
          JSON.stringify({ event: 'signing_setup_reminders.run', ...summary }),
        );
      }
    } catch (error) {
      this.logger.error(
        JSON.stringify({
          event: 'signing_setup_reminders.run_failed',
          error: error instanceof Error ? error.name : 'Error',
        }),
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
