import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NEVER, Subject, TimeoutError, of, throwError } from 'rxjs';
import { IsNull } from 'typeorm';

import { KafkaProducerService } from 'src/kafka/kafka-producer.service';

import { EventEntity } from './entities/event.entity';
import { ProcessedEventEntity } from './entities/processed-event.entity';
import { EVENT_TYPE_ENUM } from './enums/event-type.enum';
import { IdempotencyService } from './idempotency.service';
import {
  EVENT_CONTRACT_VERSION,
  OUTBOX_PUBLISH_TIMEOUT_MS,
  OutboxService,
} from './outbox.service';

/**
 * Historia "Implementar flujo de aprobación previo al proceso de firma": la outbox transaccional
 * y la idempotencia son una sola decisión —la primera garantiza entrega *al menos una vez*, y la
 * segunda es lo que hace que eso sea seguro— así que se prueban juntas.
 */
describe('outbox transaccional', () => {
  let outbox: OutboxService;
  let idempotency: IdempotencyService;

  let eventRepository: Record<string, jest.Mock>;
  let processedEventRepository: Record<string, jest.Mock>;
  let kafkaProducer: Record<string, jest.Mock>;
  let managedEventRepository: Record<string, jest.Mock>;
  let insertBuilder: Record<string, jest.Mock>;

  /** `EntityManager` de la transacción del llamador, reducido a lo que la outbox usa. */
  const manager = {
    getRepository: () => managedEventRepository,
  } as never;

  function givenPendingEvent(overrides: Partial<EventEntity> = {}) {
    return {
      id: 'event-1',
      eventType: EVENT_TYPE_ENUM.DOCUMENT_APPROVED,
      metadata: {
        topic: 'document.approved',
        documentId: 'doc-1',
        collaboratorId: 'collab-reviewer',
      },
      from: 'user-reviewer',
      version: 1,
      publishedAt: null,
      createdAt: new Date('2026-09-19T10:00:00.000Z'),
      ...overrides,
    } as EventEntity;
  }

  beforeEach(async () => {
    managedEventRepository = {
      create: jest.fn((data: unknown) => data),
      save: jest.fn(async (data: unknown) => ({
        id: 'event-1',
        ...(data as object),
      })),
    };
    eventRepository = {
      find: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    insertBuilder = {
      insert: jest.fn(() => insertBuilder),
      into: jest.fn(() => insertBuilder),
      values: jest.fn(() => insertBuilder),
      orIgnore: jest.fn(() => insertBuilder),
      execute: jest.fn().mockResolvedValue({ raw: [{ event_id: 'event-1' }] }),
    };
    processedEventRepository = {
      createQueryBuilder: jest.fn(() => insertBuilder),
    };
    // `ClientKafka.emit` devuelve un observable que completa con la confirmación de Kafka.
    kafkaProducer = { emit: jest.fn(() => of([{ topicName: 'topic' }])) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OutboxService,
        IdempotencyService,
        { provide: getRepositoryToken(EventEntity), useValue: eventRepository },
        {
          provide: getRepositoryToken(ProcessedEventEntity),
          useValue: processedEventRepository,
        },
        { provide: KafkaProducerService, useValue: kafkaProducer },
      ],
    }).compile();

    outbox = module.get(OutboxService);
    idempotency = module.get(IdempotencyService);
  });

  describe('enqueue', () => {
    /**
     * Lo que hace transaccional a la outbox: la fila se escribe con el repositorio del manager que
     * le pasan, no con el suyo. Si esa transacción revierte, el evento se va con ella.
     */
    it('escribe con el repositorio de la transacción del llamador, no con el propio', async () => {
      await outbox.enqueue(manager, {
        eventType: EVENT_TYPE_ENUM.DOCUMENT_APPROVED,
        topic: 'document.approved',
        body: { documentId: 'doc-1' },
        from: 'user-1',
      });

      expect(managedEventRepository.save).toHaveBeenCalled();
      expect(eventRepository.update).not.toHaveBeenCalled();
    });

    it('nace sin publicar y con la versión del contrato', async () => {
      await outbox.enqueue(manager, {
        eventType: EVENT_TYPE_ENUM.DOCUMENT_APPROVED,
        topic: 'document.approved',
        body: { documentId: 'doc-1' },
      });

      expect(managedEventRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          publishedAt: null,
          version: EVENT_CONTRACT_VERSION,
        }),
      );
    });

    /** Republicar no puede depender de reconstruir el sobre: se guarda entero, tópico incluido. */
    it('guarda el sobre completo, con el tópico dentro', async () => {
      await outbox.enqueue(manager, {
        eventType: EVENT_TYPE_ENUM.DOCUMENT_APPROVED,
        topic: 'document.approved',
        body: { documentId: 'doc-1', collaboratorId: 'collab-1' },
      });

      expect(managedEventRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: {
            topic: 'document.approved',
            documentId: 'doc-1',
            collaboratorId: 'collab-1',
          },
        }),
      );
    });
    /**
     * `document.index` es un contrato externo exacto: el cuerpo se guarda anidado en `payload`
     * para que ninguna de sus claves choque con las de control (`topic`, `envelope`).
     */
    it('sin sobre: guarda el cuerpo anidado, marcado como envelope:false', async () => {
      await outbox.enqueue(manager, {
        eventType: EVENT_TYPE_ENUM.DOCUMENT_INDEX,
        topic: 'document.index',
        body: { clientDocumentId: 'doc-1', metadata: { signedAt: null } },
        from: 'user-1',
        envelope: false,
      });

      expect(managedEventRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: EVENT_TYPE_ENUM.DOCUMENT_INDEX,
          metadata: {
            topic: 'document.index',
            envelope: false,
            payload: {
              clientDocumentId: 'doc-1',
              metadata: { signedAt: null },
            },
          },
          from: 'user-1',
          publishedAt: null,
        }),
      );
    });
  });

  describe('flush', () => {
    it('publica lo pendiente con su sobre y lo marca como publicado', async () => {
      eventRepository.find.mockResolvedValue([givenPendingEvent()]);

      const published = await outbox.flush();

      expect(kafkaProducer.emit).toHaveBeenCalledWith(
        'document.approved',
        expect.objectContaining({
          eventId: 'event-1',
          occurredAt: '2026-09-19T10:00:00.000Z',
          version: 1,
          actorUserId: 'user-reviewer',
          documentId: 'doc-1',
          collaboratorId: 'collab-reviewer',
        }),
      );
      expect(eventRepository.update).toHaveBeenCalledWith(
        { id: 'event-1', publishedAt: IsNull() },
        { publishedAt: expect.any(Date) },
      );
      expect(published).toBe(1);
    });

    /**
     * Lo que hace reintentable la publicación: si Kafka falla, la fila se queda sin marcar y el
     * siguiente `flush` vuelve por ella. Y no se propaga el error, porque el cambio de estado que
     * originó el evento ya está confirmado.
     */
    it('si la publicación falla, deja el evento pendiente y no lanza', async () => {
      eventRepository.find.mockResolvedValue([givenPendingEvent()]);
      kafkaProducer.emit.mockImplementation(() => {
        throw new Error('Kafka caído');
      });

      const published = await outbox.flush();

      expect(published).toBe(0);
      expect(eventRepository.update).not.toHaveBeenCalled();
    });

    /**
     * Filas anteriores a la outbox: se registraban después de publicar y sin tópico. No hay nada
     * que republicar, y dejarlas pendientes haría que cada `flush` las volviera a leer para
     * siempre.
     */
    it('descarta las filas antiguas sin tópico marcándolas como publicadas', async () => {
      eventRepository.find.mockResolvedValue([
        givenPendingEvent({ metadata: { documentId: 'doc-viejo' } }),
      ]);

      const published = await outbox.flush();

      expect(kafkaProducer.emit).not.toHaveBeenCalled();
      expect(eventRepository.update).toHaveBeenCalledWith(
        { id: 'event-1', publishedAt: IsNull() },
        { publishedAt: expect.any(Date) },
      );
      expect(published).toBe(0);
    });
    it('sin sobre: publica exactamente el cuerpo registrado, sin eventId ni actor', async () => {
      const payload = {
        organization: null,
        clientDocumentId: 'doc-1',
        metadata: { organizationId: null, signedAt: null },
      };
      eventRepository.find.mockResolvedValue([
        givenPendingEvent({
          eventType: EVENT_TYPE_ENUM.DOCUMENT_INDEX,
          metadata: { topic: 'document.index', envelope: false, payload },
        }),
      ]);

      const published = await outbox.flush();

      expect(kafkaProducer.emit).toHaveBeenCalledWith(
        'document.index',
        payload,
      );
      expect(kafkaProducer.emit.mock.calls[0][1]).toStrictEqual(payload);
      expect(eventRepository.update).toHaveBeenCalledWith(
        { id: 'event-1', publishedAt: IsNull() },
        { publishedAt: expect.any(Date) },
      );
      expect(published).toBe(1);
    });
  });

  /**
   * Historia "Implementar publicación automática y recuperación del Outbox": el evento se marca
   * publicado sólo con la confirmación de Kafka.
   */
  describe('confirmación de Kafka', () => {
    it('marca publicado sólo después de que Kafka confirma', async () => {
      const ack = new Subject<unknown>();
      kafkaProducer.emit.mockReturnValue(ack.asObservable());
      eventRepository.find.mockResolvedValue([givenPendingEvent()]);

      const flushing = outbox.flush();
      await new Promise((resolve) => setImmediate(resolve));
      expect(kafkaProducer.emit).toHaveBeenCalled();
      expect(eventRepository.update).not.toHaveBeenCalled();

      ack.next([{ topicName: 'document.approved' }]);
      ack.complete();

      await expect(flushing).resolves.toBe(1);
      expect(eventRepository.update).toHaveBeenCalledTimes(1);
    });

    it('Kafka rechaza: published_at sigue en NULL y flush no lanza', async () => {
      kafkaProducer.emit.mockReturnValue(
        throwError(() => new Error('NOT_LEADER_FOR_PARTITION')),
      );
      eventRepository.find.mockResolvedValue([givenPendingEvent()]);

      await expect(outbox.flush()).resolves.toBe(0);
      expect(eventRepository.update).not.toHaveBeenCalled();
    });

    it('tiempo de espera agotado: el evento queda pendiente', async () => {
      jest.useFakeTimers();
      try {
        kafkaProducer.emit.mockReturnValue(NEVER);
        eventRepository.find.mockResolvedValue([givenPendingEvent()]);

        const flushing = outbox.flush();
        await jest.advanceTimersByTimeAsync(OUTBOX_PUBLISH_TIMEOUT_MS + 1);

        await expect(flushing).resolves.toBe(0);
        expect(eventRepository.update).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('publishAndConfirm propaga el TimeoutError', async () => {
      jest.useFakeTimers();
      try {
        kafkaProducer.emit.mockReturnValue(NEVER);

        const publishing = outbox.publishAndConfirm('document.approved', {});
        const assertion =
          expect(publishing).rejects.toBeInstanceOf(TimeoutError);
        await jest.advanceTimersByTimeAsync(OUTBOX_PUBLISH_TIMEOUT_MS + 1);
        await assertion;
      } finally {
        jest.useRealTimers();
      }
    });

    it('un observable que completa sin valor también confirma', async () => {
      kafkaProducer.emit.mockReturnValue(of());

      await expect(
        outbox.publishAndConfirm('document.approved', {}),
      ).resolves.toBeUndefined();
    });

    it('recuperación: el siguiente flush republica con el mismo eventId', async () => {
      eventRepository.find.mockResolvedValue([givenPendingEvent()]);
      kafkaProducer.emit
        .mockReturnValueOnce(throwError(() => new Error('broker caído')))
        .mockReturnValueOnce(of([{}]));

      await expect(outbox.flush()).resolves.toBe(0);
      await expect(outbox.flush()).resolves.toBe(1);

      const [first, second] = kafkaProducer.emit.mock.calls;
      expect(first[1].eventId).toBe('event-1');
      expect(second).toEqual(first);
    });

    it('un fallo no impide publicar el resto del lote', async () => {
      eventRepository.find.mockResolvedValue([
        givenPendingEvent({ id: 'event-1' }),
        givenPendingEvent({ id: 'event-2' }),
      ]);
      kafkaProducer.emit
        .mockReturnValueOnce(throwError(() => new Error('rechazado')))
        .mockReturnValueOnce(of([{}]));

      await expect(outbox.flush()).resolves.toBe(1);
      expect(eventRepository.update).toHaveBeenCalledTimes(1);
      expect(eventRepository.update).toHaveBeenCalledWith(
        { id: 'event-2', publishedAt: IsNull() },
        { publishedAt: expect.any(Date) },
      );
    });

    it('envía el lote en orden de creación antes de esperar las confirmaciones', async () => {
      const acks = [new Subject<unknown>(), new Subject<unknown>()];
      kafkaProducer.emit
        .mockReturnValueOnce(acks[0].asObservable())
        .mockReturnValueOnce(acks[1].asObservable());
      eventRepository.find.mockResolvedValue([
        givenPendingEvent({ id: 'event-1' }),
        givenPendingEvent({ id: 'event-2' }),
      ]);

      const flushing = outbox.flush();
      await new Promise((resolve) => setImmediate(resolve));
      expect(
        kafkaProducer.emit.mock.calls.map(([, message]) => message.eventId),
      ).toEqual(['event-1', 'event-2']);

      acks.forEach((ack) => ack.complete());
      await expect(flushing).resolves.toBe(2);
    });

    it('si marcar falla tras publicar, no lanza y no lo cuenta', async () => {
      eventRepository.find.mockResolvedValue([givenPendingEvent()]);
      eventRepository.update.mockRejectedValue(new Error('conexión perdida'));

      await expect(outbox.flush()).resolves.toBe(0);
    });

    it('markAsPublished no pisa una fila que otro flush ya marcó', async () => {
      eventRepository.update.mockResolvedValue({ affected: 0 });

      await expect(outbox.markAsPublished(givenPendingEvent())).resolves.toBe(
        false,
      );
    });

    it('si no puede leer los pendientes, no lanza', async () => {
      eventRepository.find.mockRejectedValue(new Error('conexión perdida'));

      await expect(outbox.flush()).resolves.toBe(0);
    });
  });

  describe('idempotencia del consumo', () => {
    it('reclama el evento la primera vez', async () => {
      await expect(
        idempotency.claim('event-1', 'document-events'),
      ).resolves.toBe(true);
    });

    /** La reentrega del mismo evento no inserta nada, y eso es lo que la delata. */
    it('descarta la reentrega del mismo evento para el mismo consumidor', async () => {
      insertBuilder.execute.mockResolvedValue({ raw: [] });

      await expect(
        idempotency.claim('event-1', 'document-events'),
      ).resolves.toBe(false);
    });

    /**
     * Un evento sin `eventId` —publicado por el camino directo, o anterior a la outbox— no se
     * puede deduplicar. Dejarlo pasar arriesga un duplicado; bloquearlo garantizaría perderlo.
     */
    it('deja pasar un evento sin eventId', async () => {
      await expect(
        idempotency.claim(undefined, 'document-events'),
      ).resolves.toBe(true);
      expect(
        processedEventRepository.createQueryBuilder,
      ).not.toHaveBeenCalled();
    });

    it('ante un fallo de base, procesa igual antes que perder el evento', async () => {
      insertBuilder.execute.mockRejectedValue(new Error('base caída'));

      await expect(
        idempotency.claim('event-1', 'document-events'),
      ).resolves.toBe(true);
    });
  });
});
