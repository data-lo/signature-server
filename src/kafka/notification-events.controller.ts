import { Controller } from '@nestjs/common';
import { EventPattern, Payload } from '@nestjs/microservices';

import {
  NOTIFICATION_KAFKA_TOPICS,
  NotificationEventPayload,
  SignatureReminderPayload,
} from './notification-events.topics';
import { SendPendingSignatureNotificationUseCase } from './applications/send-pending-signature-notification.use-case';
import { SendSignatureReminderUseCase } from './applications/send-signature-reminder.use-case';

/** Adaptador de Kafka: delega en el caso de uso que decide y manda el correo. */
@Controller()
export class NotificationEventsConsumer {
  constructor(
    private readonly sendPendingSignatureNotification: SendPendingSignatureNotificationUseCase,
    private readonly sendSignatureReminder: SendSignatureReminderUseCase,
  ) {}

  @EventPattern(NOTIFICATION_KAFKA_TOPICS.CREATED)
  async handleCreated(@Payload() payload: NotificationEventPayload) {
    await this.sendPendingSignatureNotification.execute(payload);
  }

  /**
   * Recibe un recordatorio de firma reservado y ejecuta su envío.
   *
   * @param payload - Mensaje de `notification.signature-reminder`.
   * @returns Nada.
   *
   * @throws Nada: el caso de uso registra sus errores.
   *
   * @example
   * ```ts
   * await consumer.handleSignatureReminder(payload);
   * ```
   */
  @EventPattern(NOTIFICATION_KAFKA_TOPICS.SIGNATURE_REMINDER)
  async handleSignatureReminder(@Payload() payload: SignatureReminderPayload) {
    await this.sendSignatureReminder.execute(payload);
  }
}
