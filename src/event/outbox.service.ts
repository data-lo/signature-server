import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { lastValueFrom, timeout } from 'rxjs';
import { EntityManager, IsNull, Repository } from 'typeorm';

import { KafkaProducerService } from 'src/kafka/kafka-producer.service';

import { EventEntity } from './entities/event.entity';
import { EVENT_TYPE_ENUM } from './enums/event-type.enum';

/** Versión del contrato de los eventos que se publican hoy. */
export const EVENT_CONTRACT_VERSION = 1;

/** Lo que el llamador aporta; el resto del sobre lo pone la outbox. */
export interface EnqueueEventParams {
  eventType: EVENT_TYPE_ENUM;
  /** Tópico de Kafka en el que se publicará. */
  topic: string;
  /** Cuerpo del evento, sin `eventId`/`occurredAt`/`version`. */
  body: Record<string, unknown>;
  /** Actor del evento (normalmente un `userId`). */
  from?: string | null;
  /**
   * `false` publica `body` tal cual, sin `eventId`/`occurredAt`/`version`/`actorUserId`. Es para
   * contratos de servicios externos que exigen un cuerpo exacto (`document.index`). Por omisión
   * `true`: los consumidores internos deduplican por `eventId`.
   */
  envelope?: boolean;
}

/**
 * Forma en que se guarda en `metadata` un evento sin sobre. El cuerpo va anidado en `payload`, y
 * no esparcido junto a `topic` como en los eventos con sobre, para que ninguna clave del contrato
 * externo pueda chocar con las de control.
 */
interface RawEventMetadata {
  topic: string;
  envelope: false;
  payload: Record<string, unknown>;
}

/**
 * Cuántos eventos atrasados se intentan publicar en cada oportunidad. Un tope bajo a propósito:
 * esto corre en el camino de una petición HTTP que ya terminó su trabajo, y no debe convertirse en
 * un barrido largo por haberse acumulado el histórico.
 */
export const PENDING_PUBLICATION_BATCH = 20;

/**
 * Espera máxima de la confirmación de Kafka por evento. Al vencer, el evento queda pendiente y se
 * reintenta (con el mismo `eventId`); si Kafka sí lo recibió, el consumidor lo deduplica.
 *
 * Corta a propósito: varios flujos HTTP esperan `flush` antes de responder, y como un lote se
 * publica en paralelo, esto es también lo más que un Kafka caído puede retrasar esa respuesta.
 */
export const OUTBOX_PUBLISH_TIMEOUT_MS = 5_000;

/** Un evento pendiente listo para publicarse: tópico y mensaje ya resueltos. */
interface PublishableEvent {
  event: EventEntity;
  topic: string;
  message: unknown;
}

/**
 * Outbox transaccional de los eventos de dominio (historia "Implementar flujo de aprobación previo
 * al proceso de firma").
 *
 * El problema que resuelve: hasta ahora el productor publicaba en Kafka y *después* registraba el
 * evento, fuera de la transacción que cambiaba el estado. Entre una cosa y la otra caben dos
 * fallos distintos —el documento se mueve y el evento no se publica, o se publica un evento de un
 * cambio que la transacción terminó deshaciendo— y ninguno de los dos deja rastro de que pasó.
 *
 * Con la outbox son dos pasos con una garantía cada uno:
 *
 *  1. `enqueue` escribe la fila **con el `manager` de la transacción del llamador**. Si esa
 *     transacción revierte, el evento desaparece con ella: nunca se anuncia algo que no ocurrió.
 *  2. `flush` publica lo pendiente **después** del commit. Si falla, la fila se queda con
 *     `published_at` en NULL y el siguiente `flush` la reintenta: nunca se pierde algo que sí
 *     ocurrió.
 *
 * Lo que esto garantiza es entrega *al menos una vez*, no exactamente una — un fallo entre el
 * publish y el marcado republica el evento. Por eso los consumidores son idempotentes por
 * `eventId` (ver `IdempotencyService`); las dos piezas son una sola decisión y no se pueden
 * adoptar por separado.
 *
 * **Confirmación de Kafka.** Un evento se marca publicado sólo después de que Kafka confirma la
 * escritura (`publishAndConfirm`); un rechazo o una espera agotada lo deja con `published_at` en
 * NULL.
 *
 * **Recuperación.** Cada `flush` arrastra los eventos viejos que quedaron sin publicar, y además
 * `PublishPendingEventsJob` llama a `flush` cada minuto: un evento pendiente se recupera aunque
 * nadie haga peticiones HTTP.
 */
@Injectable()
export class OutboxService {
  private readonly logger = new Logger(OutboxService.name);

  constructor(
    @InjectRepository(EventEntity)
    private readonly eventRepository: Repository<EventEntity>,
    private readonly kafkaProducer: KafkaProducerService,
  ) {}

  /**
   * Registra un evento dentro de la transacción del llamador, sin publicarlo todavía.
   *
   * @param manager - `EntityManager` de la transacción que está cambiando el estado. Es
   *   obligatorio a propósito: llamar a esto fuera de una transacción no tendría ninguna de las
   *   garantías por las que existe la outbox.
   * @param params - Tipo, tópico, cuerpo y actor del evento, y si se publica con sobre.
   * @returns La fila ya escrita, con su `id` — que es el `eventId` del sobre.
   *
   * @throws {QueryFailedError} Si la inserción falla; propaga y revierte la transacción del
   *   llamador, que es lo correcto: sin evento registrado, el cambio de estado no debe confirmarse.
   *
   * @example
   * ```ts
   * const event = await outbox.enqueue(manager, {
   *   eventType: EVENT_TYPE_ENUM.DOCUMENT_APPROVED,
   *   topic: DOCUMENT_KAFKA_TOPICS.APPROVED,
   *   body: { documentId, collaboratorId, fileName },
   *   from: actorUserId,
   * });
   * ```
   */
  async enqueue(
    manager: EntityManager,
    { eventType, topic, body, from, envelope = true }: EnqueueEventParams,
  ): Promise<EventEntity> {
    const repository = manager.getRepository(EventEntity);

    return repository.save(
      repository.create({
        eventType,
        /**
         * El sobre completo, no un resumen: republicar no puede depender de saber reconstruirlo,
         * porque quien republica es un `flush` posterior que ya no tiene el contexto del cambio.
         * `topic` viaja dentro por lo mismo.
         */
        metadata: envelope
          ? { ...body, topic }
          : ({
              topic,
              envelope: false,
              payload: body,
            } satisfies RawEventMetadata),
        from: from ?? null,
        version: EVENT_CONTRACT_VERSION,
        publishedAt: null,
      }),
    );
  }

  /**
   * Consulta los eventos pendientes (los más antiguos primero, un lote de
   * `PENDING_PUBLICATION_BATCH`), los publica y marca como publicados los que Kafka confirmó.
   *
   * Se llama DESPUÉS de confirmar la transacción, y cada minuto desde `PublishPendingEventsJob`.
   * Es best-effort por diseño: lo que no se consiga publicar se queda pendiente para el siguiente
   * `flush`, así que un Kafka caído no devuelve un error a quien acaba de aprobar un documento que
   * ya quedó aprobado.
   *
   * Los mensajes del lote se envían en orden de creación y se esperan juntos: la espera total es
   * la de un solo evento, no la suma.
   *
   * @returns Cuántos eventos se publicaron con confirmación de Kafka.
   *
   * @throws Nada: los fallos se registran en el log y dejan la fila pendiente.
   *
   * @example
   * ```ts
   * await outbox.flush(); // tras el commit de la transacción
   * ```
   */
  async flush(): Promise<number> {
    let pending: EventEntity[];
    try {
      pending = await this.eventRepository.find({
        where: { publishedAt: IsNull() },
        order: { createdAt: 'ASC' },
        take: PENDING_PUBLICATION_BATCH,
      });
    } catch (error) {
      this.logger.error(`No se pudieron leer los eventos pendientes: ${error}`);
      return 0;
    }

    const publishable: PublishableEvent[] = [];
    for (const event of pending) {
      const resolved = this.toPublishable(event);
      if (resolved) {
        publishable.push(resolved);
        continue;
      }
      /**
       * Filas anteriores a la outbox: se registraban después de publicar y sin `topic`. No hay
       * nada que republicar, y dejarlas pendientes para siempre haría que cada `flush` las
       * volviera a leer.
       */
      await this.markAsPublished(event);
    }

    // Se envían todos (en orden) antes de esperar ninguno: ver el docblock.
    const results = await Promise.allSettled(
      publishable.map(({ topic, message }) =>
        this.publishAndConfirm(topic, message),
      ),
    );

    let published = 0;
    for (const [index, result] of results.entries()) {
      const { event } = publishable[index];
      if (result.status === 'rejected') {
        this.logger.error(
          `Error publicando el evento ${event.id} (${event.eventType}); queda pendiente para el siguiente intento: ${result.reason}`,
        );
        continue;
      }
      if (await this.markAsPublished(event)) published += 1;
    }

    return published;
  }

  /**
   * Publica un mensaje y espera la confirmación de Kafka.
   *
   * `ClientKafka.emit` devuelve un observable que ya envió el mensaje y que completa cuando Kafka
   * confirma la escritura (o falla si la rechaza). Se espera con `lastValueFrom`, con un tope de
   * `OUTBOX_PUBLISH_TIMEOUT_MS`.
   *
   * @param topic - Tópico de Kafka.
   * @param message - Mensaje tal como se publica.
   * @returns Nada, una vez confirmado.
   *
   * @throws {Error} Si `emit` lanza o Kafka rechaza la escritura.
   * @throws {TimeoutError} Si Kafka no confirma dentro de `OUTBOX_PUBLISH_TIMEOUT_MS`.
   *
   * @example
   * ```ts
   * await outbox.publishAndConfirm('document.approved', { eventId: 'e-1', documentId: 'doc-1' });
   * ```
   */
  async publishAndConfirm(topic: string, message: unknown): Promise<void> {
    await lastValueFrom(
      this.kafkaProducer
        .emit(topic, message)
        .pipe(timeout({ first: OUTBOX_PUBLISH_TIMEOUT_MS })),
      // Un observable que completa sin valor también es una confirmación.
      { defaultValue: undefined },
    );
  }

  /**
   * Actualiza `published_at` después de una publicación exitosa. Sólo toca filas que siguen
   * pendientes: si otro `flush` la marcó a la vez, no se pisa su fecha.
   *
   * @param event - Evento publicado.
   * @returns `true` si esta llamada lo marcó; `false` si ya estaba marcado o falló la escritura (se
   *   registra; el evento se volverá a publicar con el mismo `eventId`).
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * await outbox.markAsPublished(event);
   * ```
   */
  async markAsPublished(event: EventEntity): Promise<boolean> {
    try {
      const result = await this.eventRepository.update(
        { id: event.id, publishedAt: IsNull() },
        { publishedAt: new Date() },
      );
      return (result.affected ?? 0) > 0;
    } catch (error) {
      this.logger.error(
        `El evento ${event.id} se publicó pero no se pudo marcar; se volverá a publicar con el mismo eventId: ${error}`,
      );
      return false;
    }
  }

  /**
   * Resuelve el tópico y el mensaje de un evento guardado. Con sobre, `eventId` es el `id` de la
   * fila, así que una republicación lleva siempre el mismo.
   *
   * @param event - Fila de `events`.
   * @returns El evento listo para publicarse, o `null` si es una fila antigua sin tópico.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * this.toPublishable(event); // { event, topic: 'document.approved', message: { eventId, ... } }
   * ```
   */
  private toPublishable(event: EventEntity): PublishableEvent | null {
    const { topic, ...body } = (event.metadata ?? {}) as Record<
      string,
      unknown
    > & { topic?: string };
    if (!topic) return null;

    if (body.envelope === false) {
      // Contrato externo: se publica exactamente lo que se registró (ver `RawEventMetadata`).
      return {
        event,
        topic,
        message: (body as Omit<RawEventMetadata, 'topic'>).payload,
      };
    }

    return {
      event,
      topic,
      message: {
        eventId: event.id,
        occurredAt: event.createdAt.toISOString(),
        version: event.version,
        actorUserId: event.from,
        ...body,
      },
    };
  }
}
