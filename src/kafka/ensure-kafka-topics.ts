import { Logger } from '@nestjs/common';
import { Kafka, KafkaConfig } from 'kafkajs';

import { DOCUMENT_KAFKA_TOPICS } from './document-events.topics';
import { NOTIFICATION_KAFKA_TOPICS } from './notification-events.topics';
import { ORGANIZATION_INVITATION_KAFKA_TOPICS } from './organization-invitation.topics';
import { ORGANIZATION_MEMBER_KAFKA_TOPICS } from './organization-member.topics';

/**
 * Tópicos a los que se suscribe el microservicio (cada `@EventPattern` de `src/kafka`).
 * `ensure-kafka-topics.spec.ts` comprueba que la lista cubra todos los controladores.
 */
export const SUBSCRIBED_KAFKA_TOPICS: readonly string[] = [
  DOCUMENT_KAFKA_TOPICS.CREATED,
  DOCUMENT_KAFKA_TOPICS.SENT_TO_SIGN,
  DOCUMENT_KAFKA_TOPICS.COLLABORATOR_SIGNED,
  DOCUMENT_KAFKA_TOPICS.SIGNED,
  DOCUMENT_KAFKA_TOPICS.REJECTED,
  DOCUMENT_KAFKA_TOPICS.CANCELLATION_REQUESTED,
  DOCUMENT_KAFKA_TOPICS.CANCELLED,
  NOTIFICATION_KAFKA_TOPICS.CREATED,
  NOTIFICATION_KAFKA_TOPICS.SIGNATURE_REMINDER,
  ORGANIZATION_INVITATION_KAFKA_TOPICS.INVITED,
  ORGANIZATION_MEMBER_KAFKA_TOPICS.JOINED,
  'signature.test',
];

/** Espera máxima para crear los tópicos y que tengan líder. */
const ENSURE_TOPICS_TIMEOUT_MS = 15_000;

/** Lo mínimo de `kafkajs` que usa `ensureKafkaTopics`; permite probarla sin broker. */
export type KafkaAdminFactory = (config: KafkaConfig) => {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  listTopics(): Promise<string[]>;
  createTopics(options: {
    waitForLeaders?: boolean;
    timeout?: number;
    topics: { topic: string }[];
  }): Promise<boolean>;
};

/**
 * Crea los tópicos suscritos que todavía no existen y espera a que tengan líder, ANTES de que
 * arranque el microservicio.
 *
 * Sin esto, el primer arranque con una suscripción nueva (p. ej. `notification.signature-reminder`)
 * tumbaba el proceso: el consumidor autocreaba el tópico al pedir metadatos y la primera respuesta,
 * sin líder todavía, era `This server does not host this topic-partition`, que Nest no reintenta.
 *
 * Usa la configuración del broker para particiones y réplicas. Nunca lanza: si el broker no deja
 * crear tópicos (ACL, autocreación desactivada) o no responde, lo registra y el arranque sigue como
 * antes de esta función.
 *
 * @param config - `clientId` y `brokers` del microservicio.
 * @param topics - Tópicos a asegurar; por omisión, `SUBSCRIBED_KAFKA_TOPICS`.
 * @param createAdmin - Fábrica del cliente admin; por omisión, la de `kafkajs`.
 * @returns Los tópicos que se crearon (vacío si ya existían todos o si falló).
 *
 * @throws Nada: los errores se registran.
 *
 * @example
 * ```ts
 * await ensureKafkaTopics({ clientId: 'signature-server', brokers: ['localhost:9094'] });
 * await app.startAllMicroservices();
 * ```
 */
export async function ensureKafkaTopics(
  config: Pick<KafkaConfig, 'clientId' | 'brokers'>,
  topics: readonly string[] = SUBSCRIBED_KAFKA_TOPICS,
  createAdmin: KafkaAdminFactory = (kafkaConfig) =>
    new Kafka(kafkaConfig).admin(),
): Promise<string[]> {
  const logger = new Logger('EnsureKafkaTopics');
  const admin = createAdmin({
    ...config,
    clientId: `${config.clientId ?? 'signature-server'}-admin`,
    // Un broker caído no debe dejar el arranque esperando los reintentos por omisión.
    retry: { retries: 2 },
  });

  try {
    await admin.connect();
    const existing = new Set(await admin.listTopics());
    const missing = [...new Set(topics)].filter(
      (topic) => !existing.has(topic),
    );
    if (missing.length === 0) return [];

    await admin.createTopics({
      waitForLeaders: true,
      timeout: ENSURE_TOPICS_TIMEOUT_MS,
      topics: missing.map((topic) => ({ topic })),
    });
    logger.log(`Tópicos de Kafka creados: ${missing.join(', ')}`);
    return missing;
  } catch (error) {
    logger.warn(
      `No se pudieron asegurar los tópicos de Kafka; el consumidor arrancará igual: ${error instanceof Error ? error.message : error}`,
    );
    return [];
  } finally {
    await admin.disconnect().catch(() => undefined);
  }
}
