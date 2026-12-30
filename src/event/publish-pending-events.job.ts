import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { OutboxService, PENDING_PUBLICATION_BATCH } from './outbox.service';

/**
 * Lotes como máximo por pasada. Con 20 eventos por lote son hasta 200 por minuto e instancia: de
 * sobra para ponerse al día tras una caída de Kafka sin que una pasada se alargue sin límite.
 */
export const PUBLISH_PENDING_EVENTS_MAX_ROUNDS = 10;

/**
 * Recuperación programada de la outbox: cada minuto publica los eventos que quedaron pendientes
 * (`OutboxService.flush`), haya o no peticiones HTTP.
 *
 * - **Sin solapes dentro de una instancia**: `waitForCompletion` no arranca una pasada mientras la
 *   anterior sigue.
 * - **Lotes**: repite `flush` mientras un lote salga completo, hasta
 *   `PUBLISH_PENDING_EVENTS_MAX_ROUNDS`. Un lote incompleto significa que no queda más o que algo
 *   falló; en los dos casos se espera al siguiente minuto.
 *
 * `ScheduleModule.forRoot()` vive en `WebhooksModule` y descubre este `@Cron` en cualquier módulo.
 */
@Injectable()
export class PublishPendingEventsJob {
  private readonly logger = new Logger(PublishPendingEventsJob.name);

  constructor(private readonly outbox: OutboxService) {}

  /**
   * Pasada programada. Registra cuántos eventos publicó (sólo si publicó alguno) y nunca lanza: un
   * fallo se registra y no tumba el scheduler.
   *
   * @returns Cuántos eventos se publicaron en la pasada.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * await job.run(); // 3
   * ```
   */
  @Cron(CronExpression.EVERY_MINUTE, {
    name: 'publish-pending-events',
    waitForCompletion: true,
  })
  async run(): Promise<number> {
    let published = 0;
    let rounds = 0;
    try {
      while (rounds < PUBLISH_PENDING_EVENTS_MAX_ROUNDS) {
        rounds += 1;
        const count = await this.outbox.flush();
        published += count;
        if (count < PENDING_PUBLICATION_BATCH) break;
      }
      if (published > 0) {
        this.logger.log(
          JSON.stringify({ event: 'outbox.recovery.run', published, rounds }),
        );
      }
    } catch (error) {
      this.logger.error(
        JSON.stringify({
          event: 'outbox.recovery.run_failed',
          published,
          rounds,
          error: error instanceof Error ? error.name : 'Error',
        }),
        error instanceof Error ? error.stack : undefined,
      );
    }
    return published;
  }
}
