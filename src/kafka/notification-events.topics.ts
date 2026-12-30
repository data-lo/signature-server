export enum NOTIFICATION_KAFKA_TOPICS {
  CREATED = 'notification.created',
  /** Un recordatorio de firma reservado por `ProcessDueRemindersUseCase`, listo para enviarse. */
  SIGNATURE_REMINDER = 'notification.signature-reminder',
}

/**
 * Metadata técnica de la notificación (fila real de `notifications`), no el contenido del
 * correo en sí — los workers consumidores (ej. de envío de correo) resuelven el resto (a quién,
 * qué documento, qué plantilla) a partir de `collaboratorId`/`documentId`.
 */
export interface NotificationEventPayload {
  notificationId: string;
  documentId: string;
  collaboratorId: string;
  actorType: string;
  notificationChannelSource: string;
  timestamp: string;
}

/**
 * Mensaje de `notification.signature-reminder`: un recordatorio de firma reservado.
 *
 * `eventId`, `occurredAt` y `version` los pone el sobre de `OutboxService` al publicar (con
 * `actorUserId: null`, porque lo dispara el proceso programado y no una persona); el resto sale de
 * `NotificationEventsProducer.buildReminderPayload`.
 *
 * `leaseToken` es el de la reserva que generó el evento: el consumidor sólo debe enviar y
 * registrar el resultado si la programación sigue reservada con ese mismo token.
 */
export interface SignatureReminderPayload {
  eventId: string;
  documentId: string;
  collaboratorId: string;
  leaseToken: string;
  occurredAt: string;
  version: number;
}
