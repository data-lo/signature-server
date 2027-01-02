import { of } from 'rxjs';

import { EventEntity } from 'src/event/entities/event.entity';
import { EVENT_TYPE_ENUM } from 'src/event/enums/event-type.enum';
import { OutboxService } from 'src/event/outbox.service';

import { NotificationEventsProducer } from './notification-events.producer';
import {
  NOTIFICATION_KAFKA_TOPICS,
  type NotificationEventPayload,
  type SignatureReminderPayload,
} from './notification-events.topics';

/**
 * `enqueueCreated` se prueba con una `OutboxService` REAL sobre una tabla `events` en memoria: lo
 * que importa no es que llame a `enqueue`, sino que lo que deja en la outbox sea exactamente lo
 * que `flush` publica y lo que `NotificationEventsConsumer` sabe leer.
 */
describe('NotificationEventsProducer.enqueueCreated', () => {
  let rows: EventEntity[];
  let transactionRepository: Record<string, jest.Mock>;
  let manager: { getRepository: jest.Mock };
  let kafkaProducer: { emit: jest.Mock };
  let outbox: OutboxService;
  let producer: NotificationEventsProducer;

  const params = {
    notificationId: 'notification-1',
    documentId: 'doc-1',
    collaboratorId: 'collaborator-1',
    actorType: 'WATCHER',
    notificationChannelSource: 'EMAIL',
    actorUserId: 'creator-1',
  };

  beforeEach(() => {
    rows = [];
    transactionRepository = {
      create: jest.fn((data: Partial<EventEntity>) => data),
      save: jest.fn(async (data: Partial<EventEntity>) => {
        const row = {
          ...data,
          id: `event-${rows.length + 1}`,
          createdAt: new Date('2026-10-07T12:00:00.000Z'),
        } as EventEntity;
        rows.push(row);
        return row;
      }),
    };
    manager = { getRepository: jest.fn(() => transactionRepository) };

    const eventRepository = {
      find: jest.fn(async () => rows.filter((row) => !row.publishedAt)),
      update: jest.fn(
        async (
          criteria: { id: string; publishedAt?: unknown },
          changes: Partial<EventEntity>,
        ) => {
          const row = rows.find(
            (candidate) =>
              candidate.id === criteria.id && !candidate.publishedAt,
          );
          if (row) Object.assign(row, changes);
          return { affected: row ? 1 : 0 };
        },
      ),
    };
    // `ClientKafka.emit` devuelve un observable que completa con la confirmación de Kafka.
    kafkaProducer = { emit: jest.fn(() => of([{ topicName: 'topic' }])) };
    outbox = new OutboxService(
      eventRepository as never,
      kafkaProducer as never,
    );
    producer = new NotificationEventsProducer(
      { emit: jest.fn() } as never,
      { create: jest.fn() } as never,
      outbox,
    );
  });

  it('escribe la fila con el manager de la transacción y sin publicarla todavía', async () => {
    await producer.enqueueCreated(manager as never, params);

    expect(manager.getRepository).toHaveBeenCalledWith(EventEntity);
    expect(rows).toEqual([
      expect.objectContaining({
        eventType: EVENT_TYPE_ENUM.NOTIFICATION_CREATED,
        from: 'creator-1',
        publishedAt: null,
      }),
    ]);
    expect(kafkaProducer.emit).not.toHaveBeenCalled();
  });

  it('tras el commit, flush publica en notification.created el cuerpo que lee el consumidor', async () => {
    await producer.enqueueCreated(manager as never, params);

    await outbox.flush();

    expect(kafkaProducer.emit).toHaveBeenCalledTimes(1);
    const [topic, message] = kafkaProducer.emit.mock.calls[0];
    expect(topic).toBe(NOTIFICATION_KAFKA_TOPICS.CREATED);
    const payload: NotificationEventPayload = message;
    expect(payload).toMatchObject({
      notificationId: 'notification-1',
      documentId: 'doc-1',
      collaboratorId: 'collaborator-1',
      actorType: 'WATCHER',
      notificationChannelSource: 'EMAIL',
      timestamp: expect.any(String),
    });
    expect(message).toMatchObject({
      eventId: 'event-1',
      actorUserId: 'creator-1',
    });
    // El tópico viaja dentro de la fila para poder republicar, pero no dentro del mensaje.
    expect(message).not.toHaveProperty('topic');
    expect(rows[0].publishedAt).toBeInstanceOf(Date);
  });

  it('un segundo flush no vuelve a publicar lo ya publicado', async () => {
    await producer.enqueueCreated(manager as never, params);

    await outbox.flush();
    await outbox.flush();

    expect(kafkaProducer.emit).toHaveBeenCalledTimes(1);
  });

  it('si escribir la fila falla, propaga el error para revertir la transacción del llamador', async () => {
    transactionRepository.save.mockRejectedValue(new Error('events caída'));

    await expect(
      producer.enqueueCreated(manager as never, params),
    ).rejects.toThrow('events caída');
  });
});

/**
 * Recordatorios de firma: misma outbox real en memoria. Lo que importa es que la fila quede
 * pendiente dentro de la transacción y que `flush` publique exactamente `SignatureReminderPayload`.
 */
describe('NotificationEventsProducer: recordatorio de firma', () => {
  let rows: EventEntity[];
  let transactionRepository: Record<string, jest.Mock>;
  let manager: { getRepository: jest.Mock };
  let kafkaProducer: { emit: jest.Mock };
  let outbox: OutboxService;
  let producer: NotificationEventsProducer;

  const params = {
    documentId: 'doc-1',
    collaboratorId: 'collaborator-1',
    leaseToken: 'lease-1',
  };

  beforeEach(() => {
    rows = [];
    transactionRepository = {
      create: jest.fn((data: Partial<EventEntity>) => data),
      save: jest.fn(async (data: Partial<EventEntity>) => {
        const row = {
          ...data,
          id: `event-${rows.length + 1}`,
          createdAt: new Date('2026-10-07T12:00:00.000Z'),
        } as EventEntity;
        rows.push(row);
        return row;
      }),
    };
    manager = { getRepository: jest.fn(() => transactionRepository) };

    const eventRepository = {
      find: jest.fn(async () => rows.filter((row) => !row.publishedAt)),
      update: jest.fn(
        async (
          criteria: { id: string; publishedAt?: unknown },
          changes: Partial<EventEntity>,
        ) => {
          const row = rows.find(
            (candidate) =>
              candidate.id === criteria.id && !candidate.publishedAt,
          );
          if (row) Object.assign(row, changes);
          return { affected: row ? 1 : 0 };
        },
      ),
    };
    // `ClientKafka.emit` devuelve un observable que completa con la confirmación de Kafka.
    kafkaProducer = { emit: jest.fn(() => of([{ topicName: 'topic' }])) };
    outbox = new OutboxService(
      eventRepository as never,
      kafkaProducer as never,
    );
    producer = new NotificationEventsProducer(
      { emit: jest.fn() } as never,
      { create: jest.fn() } as never,
      outbox,
    );
  });

  it('buildReminderPayload sólo lleva identificadores', () => {
    expect(producer.buildReminderPayload(params)).toEqual({
      documentId: 'doc-1',
      collaboratorId: 'collaborator-1',
      leaseToken: 'lease-1',
    });
  });

  it('enqueueSignatureReminder deja la fila pendiente (published_at NULL) con el manager de la transacción', async () => {
    const event = await producer.enqueueSignatureReminder(
      manager as never,
      params,
    );

    expect(manager.getRepository).toHaveBeenCalledWith(EventEntity);
    expect(event.id).toBe('event-1');
    expect(rows).toEqual([
      expect.objectContaining({
        eventType: EVENT_TYPE_ENUM.SIGNATURE_REMINDER,
        from: null,
        publishedAt: null,
        metadata: {
          documentId: 'doc-1',
          collaboratorId: 'collaborator-1',
          leaseToken: 'lease-1',
          topic: NOTIFICATION_KAFKA_TOPICS.SIGNATURE_REMINDER,
        },
      }),
    ]);
    expect(kafkaProducer.emit).not.toHaveBeenCalled();
  });

  it('flushOutbox publica en notification.signature-reminder el SignatureReminderPayload', async () => {
    await producer.enqueueSignatureReminder(manager as never, params);

    await expect(producer.flushOutbox()).resolves.toBe(1);

    const expected: SignatureReminderPayload & { actorUserId: null } = {
      eventId: 'event-1',
      documentId: 'doc-1',
      collaboratorId: 'collaborator-1',
      leaseToken: 'lease-1',
      occurredAt: '2026-10-07T12:00:00.000Z',
      version: 1,
      actorUserId: null,
    };
    expect(kafkaProducer.emit).toHaveBeenCalledWith(
      NOTIFICATION_KAFKA_TOPICS.SIGNATURE_REMINDER,
      expected,
    );
    expect(rows[0].publishedAt).toBeInstanceOf(Date);
  });

  it('si escribir la fila falla, propaga el error para revertir la reserva', async () => {
    transactionRepository.save.mockRejectedValue(new Error('enum sin valor'));

    await expect(
      producer.enqueueSignatureReminder(manager as never, params),
    ).rejects.toThrow('enum sin valor');
  });
});
