import { Logger } from '@nestjs/common';

import { DocumentEventsConsumer } from './document-events.controller';
import {
  ensureKafkaTopics,
  KafkaAdminFactory,
  SUBSCRIBED_KAFKA_TOPICS,
} from './ensure-kafka-topics';
import { KafkaTestController } from './kafka-test.controller';
import { NotificationEventsConsumer } from './notification-events.controller';
import { OrganizationInvitationEventsConsumer } from './organization-invitation-events.controller';
import { OrganizationMemberEventsConsumer } from './organization-member-events.controller';

/** Patrones `@EventPattern` declarados en los métodos de un controlador. */
function patternsOf(controller: { prototype: object }): string[] {
  const prototype = controller.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(prototype).flatMap((name) => {
    const patterns: unknown = Reflect.getMetadata(
      'microservices:pattern',
      prototype[name] as object,
    );
    return Array.isArray(patterns) ? (patterns as string[]) : [];
  });
}

describe('ensureKafkaTopics', () => {
  let admin: Record<string, jest.Mock>;
  let createAdmin: jest.Mock;

  beforeEach(() => {
    admin = {
      connect: jest.fn().mockResolvedValue(undefined),
      disconnect: jest.fn().mockResolvedValue(undefined),
      listTopics: jest.fn().mockResolvedValue(['notification.created']),
      createTopics: jest.fn().mockResolvedValue(true),
    };
    createAdmin = jest.fn(() => admin);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('la lista cubre todos los @EventPattern de los controladores de Kafka', () => {
    const subscribed = [
      DocumentEventsConsumer,
      KafkaTestController,
      NotificationEventsConsumer,
      OrganizationInvitationEventsConsumer,
      OrganizationMemberEventsConsumer,
    ].flatMap(patternsOf);

    expect(subscribed).toContain('notification.signature-reminder');
    expect([...SUBSCRIBED_KAFKA_TOPICS].sort()).toEqual(
      [...new Set(subscribed)].sort(),
    );
  });

  it('crea sólo los que faltan y espera a que tengan líder', async () => {
    const created = await ensureKafkaTopics(
      { clientId: 'signature-server', brokers: ['localhost:9094'] },
      ['notification.created', 'notification.signature-reminder'],
      createAdmin as unknown as KafkaAdminFactory,
    );

    expect(created).toEqual(['notification.signature-reminder']);
    expect(admin.createTopics).toHaveBeenCalledWith(
      expect.objectContaining({
        waitForLeaders: true,
        topics: [{ topic: 'notification.signature-reminder' }],
      }),
    );
    expect(createAdmin).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: 'signature-server-admin',
        brokers: ['localhost:9094'],
      }),
    );
    expect(admin.disconnect).toHaveBeenCalled();
  });

  it('si ya existen todos, no crea nada', async () => {
    admin.listTopics.mockResolvedValue([...SUBSCRIBED_KAFKA_TOPICS]);

    await expect(
      ensureKafkaTopics(
        { brokers: ['localhost:9094'] },
        undefined,
        createAdmin as unknown as KafkaAdminFactory,
      ),
    ).resolves.toEqual([]);
    expect(admin.createTopics).not.toHaveBeenCalled();
  });

  it('si el broker no deja crear tópicos, no lanza y desconecta', async () => {
    admin.createTopics.mockRejectedValue(
      new Error('TOPIC_AUTHORIZATION_FAILED'),
    );

    await expect(
      ensureKafkaTopics(
        { brokers: ['localhost:9094'] },
        ['nuevo'],
        createAdmin as unknown as KafkaAdminFactory,
      ),
    ).resolves.toEqual([]);
    expect(Logger.prototype.warn).toHaveBeenCalled();
    expect(admin.disconnect).toHaveBeenCalled();
  });

  it('si no puede conectar, no lanza', async () => {
    admin.connect.mockRejectedValue(new Error('ECONNREFUSED'));
    admin.disconnect.mockRejectedValue(new Error('no conectado'));

    await expect(
      ensureKafkaTopics(
        { brokers: ['localhost:9094'] },
        ['nuevo'],
        createAdmin as unknown as KafkaAdminFactory,
      ),
    ).resolves.toEqual([]);
  });
});
