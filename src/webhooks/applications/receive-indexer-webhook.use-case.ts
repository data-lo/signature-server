import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProcessIndexerNotificationUseCase } from 'src/document/applications/process-indexer-notification.use-case';
import { IndexerWebhookSignatureVerifierService } from '../indexer/indexer-webhook-signature-verifier.service';
import {
  INDEXER_EVENT_TYPE_ENUM,
  IndexerEventContract,
  IndexerWebhookEvent,
  validateIndexerWebhookEvent,
} from '../indexer/indexer-webhook-payload.schema';
import { IndexerNotification } from 'src/document/applications/process-indexer-notification.use-case';
import { RegisterWebhookEventUseCase } from './register-webhook-event.use-case';
import { WEBHOOK_PROVIDER_ENUM } from '../enums/webhook-provider.enum';
import { WebhookReceptionResult } from '../interfaces/webhook-reception-result.interface';

interface ReceiveIndexerWebhookInput {
  rawBody: Buffer | undefined;
  signature: string | undefined;
  timestamp: string | undefined;
}

/** Variables con los valores del contrato del indexador que se comparan contra cada sobre. */
export const INDEXER_EVENT_SCHEMA_VERSION_ENV = 'INDEXER_EVENT_SCHEMA_VERSION';
export const INDEXER_EVENT_SOURCE_ENV = 'INDEXER_EVENT_SOURCE';

/**
 * Orquesta una entrega del indexador: autenticar → validar el sobre contra el contrato → registrar
 * → delegar → cerrar el estado. Lo que significa cada estado vive en
 * `ProcessIndexerNotificationUseCase`.
 */
@Injectable()
export class ReceiveIndexerWebhookUseCase {
  private readonly logger = new Logger(ReceiveIndexerWebhookUseCase.name);

  constructor(
    private readonly signatureVerifier: IndexerWebhookSignatureVerifierService,
    private readonly registerWebhookEvent: RegisterWebhookEventUseCase,
    private readonly processIndexerNotification: ProcessIndexerNotificationUseCase,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Procesa una entrega y deja constancia en `webhook_events`, incluso si se rechaza.
   *
   * La entrega se deduplica por `eventId`: una reentrega del mismo evento ya procesado responde
   * 200 sin tocar el dominio. El documento se localiza por `payload.clientDocumentId`, y al trabajo
   * de indexación se le guardan `jobId`, el `documentId` del indexador y el estado; además
   * `duplicate` en `INDEXING_ENQUEUED`, y los datos de origen y los conteos de páginas en
   * `INDEXING_COMPLETED`.
   *
   * @param input - Cuerpo crudo y cabeceras de firma.
   * @returns `duplicate: true` si la entrega ya estaba aplicada y no cambió nada.
   *
   * @throws {UnauthorizedException} (401) Si la firma es inválida, falta o expiró.
   * @throws {ServiceUnavailableException} (503) Si faltan `INDEXER_EVENT_SCHEMA_VERSION` o
   *   `INDEXER_EVENT_SOURCE`: sin ellas no se puede validar el contrato.
   * @throws {BadRequestException} (400) Si el cuerpo auténtico no cumple el contrato.
   * @throws {NotFoundException} (404) Si el documento no tiene un trabajo de indexación con el que
   *   correlacionar.
   * @throws {ConflictException} (409) Si el trabajo ya está asociado a otro `jobId`.
   *
   * @example
   * ```ts
   * await useCase.execute({ rawBody, signature, timestamp });
   * // { received: true, duplicate: false }
   * ```
   */
  async execute(
    input: ReceiveIndexerWebhookInput,
  ): Promise<WebhookReceptionResult> {
    // Primero la firma: un POST falso no puede mover un job ni sembrar datos en `webhook_events`.
    const isAuthentic = this.signatureVerifier.verify(
      input.rawBody,
      input.signature,
      input.timestamp,
    );

    if (!isAuthentic) {
      await this.registerWebhookEvent.recordRejectedDelivery(
        WEBHOOK_PROVIDER_ENUM.INDEXER,
        'Firma HMAC del indexador inválida, ausente o expirada',
      );
      throw new UnauthorizedException('Firma del indexador inválida');
    }

    const contract = this.readContract();

    if (!contract) {
      await this.registerWebhookEvent.recordRejectedDelivery(
        WEBHOOK_PROVIDER_ENUM.INDEXER,
        `Falta ${INDEXER_EVENT_SCHEMA_VERSION_ENV} o ${INDEXER_EVENT_SOURCE_ENV}: no se puede validar el contrato del indexador`,
        { signatureValid: true, eventType: 'contract_not_configured' },
      );
      this.logger.error(
        `${INDEXER_EVENT_SCHEMA_VERSION_ENV} o ${INDEXER_EVENT_SOURCE_ENV} no están configuradas: se rechazan los webhooks del indexador.`,
      );
      throw new ServiceUnavailableException(
        'La recepción de webhooks del indexador no está configurada',
      );
    }

    const validation = validateIndexerWebhookEvent(
      this.parse(input.rawBody),
      contract,
    );

    if (validation.reason) {
      await this.registerWebhookEvent.recordRejectedDelivery(
        WEBHOOK_PROVIDER_ENUM.INDEXER,
        `Payload del indexador inválido: ${validation.reason}`,
        { signatureValid: true, eventType: 'invalid_payload' },
      );
      this.logger.warn(
        JSON.stringify({
          event: 'indexer_webhook.invalid_payload',
          reason: validation.reason,
        }),
      );
      throw new BadRequestException(
        'Payload de webhook del indexador inválido',
      );
    }

    const { event: indexerEvent } = validation;
    const { payload } = indexerEvent;

    const { event, alreadyProcessed } =
      await this.registerWebhookEvent.register({
        provider: WEBHOOK_PROVIDER_ENUM.INDEXER,
        providerEventId: indexerEvent.eventId,
        providerResourceId: payload.jobId,
        eventType: indexerEvent.eventType,
        payload: indexerEvent,
      });

    if (alreadyProcessed) {
      return { received: true, duplicate: true };
    }

    try {
      const applied = await this.processIndexerNotification.execute(
        this.toNotification(indexerEvent),
      );

      await this.registerWebhookEvent.markProcessed(event.id);
      this.reportPartialIndexing(indexerEvent, applied);
      return { received: true, duplicate: !applied };
    } catch (error) {
      await this.registerWebhookEvent.markFailed(event.id, error);

      // Sólo identificadores: ni el cuerpo ni datos del documento llegan al log.
      const context = JSON.stringify({
        event:
          error instanceof NotFoundException
            ? 'indexer_webhook.document_not_found'
            : 'indexer_webhook.processing_failed',
        webhookEventId: event.id,
        eventId: indexerEvent.eventId,
        eventType: indexerEvent.eventType,
        jobId: payload.jobId,
        clientDocumentId: payload.clientDocumentId,
        message: error instanceof Error ? error.message : String(error),
      });

      if (error instanceof NotFoundException) {
        this.logger.warn(context);
      } else {
        this.logger.error(
          context,
          error instanceof Error ? error.stack : undefined,
        );
      }
      // Se propaga para que el indexador vea el error; una reentrega vuelve a intentarlo porque la
      // fila queda en FAILED, no en PROCESSED.
      throw error;
    }
  }

  /**
   * Traduce un evento del indexador a la notificación que aplica el dominio: los identificadores y
   * el estado siempre; `duplicate` en `INDEXING_ENQUEUED`; origen y conteos de páginas en
   * `INDEXING_COMPLETED`.
   *
   * @param indexerEvent - Evento ya validado.
   * @returns La notificación para `ProcessIndexerNotificationUseCase`.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * this.toNotification(completedEvent).result; // { totalPages: 12, indexedPages: 12, … }
   * ```
   */
  private toNotification(
    indexerEvent: IndexerWebhookEvent,
  ): IndexerNotification {
    const base = {
      jobId: indexerEvent.payload.jobId,
      externalDocumentId: indexerEvent.payload.documentId,
      clientDocumentId: indexerEvent.payload.clientDocumentId,
      state: indexerEvent.payload.state,
      eventId: indexerEvent.eventId,
      emittedAt: indexerEvent.emittedAt,
    };

    if (indexerEvent.eventType === INDEXER_EVENT_TYPE_ENUM.INDEXING_COMPLETED) {
      const { payload } = indexerEvent;
      return {
        ...base,
        result: {
          organization: payload.organization,
          origin: payload.origin,
          originType: payload.originType,
          originReference: payload.originReference,
          totalPages: payload.totalPages,
          indexedPages: payload.indexedPages,
          failedPages: payload.failedPages,
        },
      };
    }

    return { ...base, duplicate: indexerEvent.payload.duplicate };
  }

  /**
   * Deja un aviso cuando una indexación aplicada terminó con páginas que no se pudieron indexar,
   * para que no pase inadvertido aunque el trabajo quede en `INDEXED`.
   *
   * @param indexerEvent - Evento ya aplicado.
   * @param applied - Si el dominio cambió el trabajo; una entrega ignorada no avisa.
   * @returns Nada.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * this.reportPartialIndexing(completedEvent, true); // warn si failedPages > 0
   * ```
   */
  private reportPartialIndexing(
    indexerEvent: IndexerWebhookEvent,
    applied: boolean,
  ): void {
    if (
      !applied ||
      indexerEvent.eventType !== INDEXER_EVENT_TYPE_ENUM.INDEXING_COMPLETED ||
      indexerEvent.payload.failedPages === 0
    ) {
      return;
    }

    const { payload } = indexerEvent;
    this.logger.warn(
      JSON.stringify({
        event: 'indexer_webhook.partial_indexing',
        eventId: indexerEvent.eventId,
        jobId: payload.jobId,
        clientDocumentId: payload.clientDocumentId,
        totalPages: payload.totalPages,
        indexedPages: payload.indexedPages,
        failedPages: payload.failedPages,
      }),
    );
  }

  /**
   * Lee la versión del esquema y el origen que se esperan en cada sobre.
   *
   * @returns Los dos valores recortados, o `null` si falta alguno.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * this.readContract(); // { schemaVersion: '1.0', source: 'indexer' }
   * ```
   */
  private readContract(): IndexerEventContract | null {
    const schemaVersion = this.configService
      .get<string>(INDEXER_EVENT_SCHEMA_VERSION_ENV)
      ?.trim();
    const source = this.configService
      .get<string>(INDEXER_EVENT_SOURCE_ENV)
      ?.trim();

    return schemaVersion && source ? { schemaVersion, source } : null;
  }

  /** Un cuerpo que no es JSON devuelve `null` para que el validador lo rechace y quede auditado. */
  private parse(rawBody: Buffer): unknown {
    try {
      return JSON.parse(rawBody.toString('utf8')) as unknown;
    } catch {
      return null;
    }
  }
}
