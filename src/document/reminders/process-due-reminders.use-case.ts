import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In } from 'typeorm';

import { PENDING_PUBLICATION_BATCH } from 'src/event/outbox.service';
import { NotificationEventsProducer } from 'src/kafka/notification-events.producer';

import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DocumentEntity } from '../entities/document.entity';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import {
  DueReminder,
  ReminderClaimsService,
  ReminderReservation,
  StaleReservationRecovery,
} from './reminder-claims.service';
import { ReminderPolicyService } from './reminder-policy.service';
import { ReminderScheduleService } from './reminder-schedule.service';
import { SignatureRemindersConfig } from './signature-reminders.config';

/** Resultado de una pasada, para el log del job. */
export interface ProcessDueRemindersSummary {
  /** `false` si `DOCUMENT_SIGNATURE_REMINDERS_ENABLED=false` y no se consultó nada. */
  enabled: boolean;
  /** Recordatorios vencidos y disponibles que se leyeron (y bloquearon). */
  found: number;
  /** Recordatorios reservados por esta instancia. */
  reserved: number;
  /** Programaciones terminadas porque ya no admiten recordatorios. */
  finished: number;
  /** Programaciones aplazadas porque el firmante espera su turno. */
  deferred: number;
  /** Elegibles que se saltaron porque su evento anterior sigue sin publicarse. */
  pendingEvent: number;
  /** Eventos que la outbox publicó tras el commit (de este lote o atrasados). */
  published: number;
  /** Reservas vencidas revisadas al inicio de la pasada (`recoverStaleReservations`). */
  recovery: StaleReservationRecovery;
}

/** Recuperación sin reservas vencidas. */
const EMPTY_RECOVERY: StaleReservationRecovery = {
  found: 0,
  released: 0,
  pendingEvent: 0,
  uncertain: 0,
};

/** Resumen de una pasada que no procesó nada. */
const EMPTY_SUMMARY: Omit<ProcessDueRemindersSummary, 'enabled'> = {
  found: 0,
  reserved: 0,
  finished: 0,
  deferred: 0,
  pendingEvent: 0,
  published: 0,
  recovery: EMPTY_RECOVERY,
};

/** El firmante y lo que la política necesita para evaluarlo. */
interface ReminderCandidate {
  reminder: DueReminder;
  collaborator: CollaboratorEntity | null;
  document: DocumentEntity | null;
  signers: CollaboratorEntity[];
}

/**
 * Pasada del proceso de recordatorios de firma: consulta los vencidos, los valida contra
 * `ReminderPolicyService`, reserva los elegibles y registra su evento
 * `notification.signature-reminder` en la outbox.
 *
 * Todo ocurre en una transacción por lote: `findDueReminders` bloquea las filas con
 * `FOR UPDATE SKIP LOCKED`, y la reserva y su evento quedan escritos antes del commit, así que
 * otra instancia nunca toma las mismas filas y no hay reserva sin evento ni evento sin reserva: si
 * algo falla, el lote entero se revierte. Los eventos se publican después del commit
 * (`flushOutbox`); lo que no se publique queda con `published_at = NULL` y, mientras tanto,
 * `hasPendingEvent` impide registrar otro para el mismo recordatorio.
 *
 * Registrar el evento no toca `sent_count`: el envío todavía no ocurrió.
 *
 * Cada pasada empieza recuperando las reservas vencidas (`recoverStaleReservations`, en su propia
 * transacción): una reserva vencida ya no se considera disponible, así que sólo vuelve a la cola
 * si se comprueba que no salió ningún correo.
 *
 * Según `ReminderPolicyService.evaluate`, un recordatorio cuya participación terminó (el firmante
 * firmó o rechazó, el documento salió de firma, se apagaron sus recordatorios) se termina
 * (`next_attempt_at = NULL`): si se dejara, sería siempre el más atrasado y ocuparía el lote en
 * todas las pasadas. Uno que espera su turno se reserva y se aplaza (`deferReminder`) sin evento.
 */
@Injectable()
export class ProcessDueRemindersUseCase {
  private readonly logger = new Logger(ProcessDueRemindersUseCase.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: SignatureRemindersConfig,
    private readonly claims: ReminderClaimsService,
    private readonly schedules: ReminderScheduleService,
    private readonly policy: ReminderPolicyService,
    private readonly notificationEvents: NotificationEventsProducer,
  ) {}

  /**
   * Orquesta el procesamiento de un lote y, tras el commit, publica los eventos registrados. Con el
   * proceso desactivado no consulta la base.
   *
   * La publicación es best-effort: si Kafka falla, los eventos quedan pendientes en la outbox y
   * el resumen no lo trata como error.
   *
   * @returns El resumen de la pasada (todo en cero si está desactivado o no hay vencidos).
   *
   * @throws {QueryFailedError} Si falla la base; la transacción del lote se revierte entera y las
   *   filas quedan disponibles para la siguiente pasada.
   *
   * @example
   * ```ts
   * const summary = await useCase.execute();
   * // { enabled: true, found: 3, reserved: 2, finished: 1, deferred: 0, pendingEvent: 0,
   * //   published: 2, recovery: { found: 0, released: 0, pendingEvent: 0, uncertain: 0 } }
   * ```
   */
  async execute(): Promise<ProcessDueRemindersSummary> {
    if (!this.config.isEnabled()) {
      return { enabled: false, ...EMPTY_SUMMARY };
    }
    const { batchSize } = this.config.getSettings();
    const recovery = await this.recoverStaleReservations(batchSize);
    const summary = await this.processBatch(batchSize);
    summary.recovery = recovery;
    if (summary.reserved > 0) {
      summary.published = await this.publishPending(summary.reserved);
    }
    return summary;
  }

  /**
   * Recupera las reservas vencidas antes de leer el lote, en su propia transacción: así las que se
   * liberan entran ya en esta pasada. Un fallo aquí no detiene la pasada; se registra y las
   * reservas esperan a la siguiente.
   *
   * @param limit - Máximo de reservas a revisar (el tamaño del lote).
   * @returns Qué se hizo con las reservas vencidas; todo en cero si la recuperación falló.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * const recovery = await this.recoverStaleReservations(100);
   * ```
   */
  private async recoverStaleReservations(
    limit: number,
  ): Promise<StaleReservationRecovery> {
    try {
      return await this.dataSource.transaction((manager) =>
        this.claims.recoverStaleReservations(manager, limit),
      );
    } catch (error) {
      this.logger.error(
        `No se pudieron recuperar las reservas vencidas de recordatorios: ${error instanceof Error ? error.message : error}`,
        error instanceof Error ? error.stack : undefined,
      );
      return { ...EMPTY_RECOVERY };
    }
  }

  /**
   * Procesa los recordatorios vencidos dentro de una transacción: los bloquea, los valida y,
   * según el caso, los termina, los aplaza (espera de turno), los salta (evento anterior sin
   * publicar) o los reserva con su evento.
   *
   * @param batchSize - Máximo de recordatorios del lote.
   * @returns El resumen del lote.
   *
   * @throws {QueryFailedError} Si falla la base (la transacción se revierte).
   *
   * @example
   * ```ts
   * await useCase.processBatch(100);
   * ```
   */
  async processBatch(batchSize: number): Promise<ProcessDueRemindersSummary> {
    return this.dataSource.transaction(async (manager) => {
      const due = await this.claims.findDueReminders(manager, batchSize);
      const summary: ProcessDueRemindersSummary = {
        enabled: true,
        ...EMPTY_SUMMARY,
        found: due.length,
      };
      if (due.length === 0) return summary;

      for (const candidate of await this.loadCandidates(manager, due)) {
        const { reminder, collaborator, document, signers } = candidate;
        const decision =
          collaborator && document
            ? this.policy.evaluate(document, collaborator, signers)
            : 'FINISHED';

        if (decision === 'FINISHED') {
          await this.claims.finishSchedule(manager, reminder.collaboratorId);
          summary.finished += 1;
          continue;
        }

        if (decision === 'WAIT_TURN') {
          if (await this.reserveAndDefer(manager, reminder)) {
            summary.deferred += 1;
          }
          continue;
        }

        if (
          await this.claims.hasPendingEvent(manager, reminder.collaboratorId)
        ) {
          summary.pendingEvent += 1;
          continue;
        }

        if (await this.reserveAndEnqueue(manager, reminder, document.id)) {
          summary.reserved += 1;
        }
      }
      return summary;
    });
  }

  /**
   * Reserva y aplaza en la misma transacción, sin evento: el firmante todavía no está en turno.
   * La reserva es la prueba de propiedad que exige `deferReminder`; el aplazamiento la libera.
   *
   * @param manager - `EntityManager` de la transacción del lote.
   * @param reminder - Recordatorio vencido y bloqueado.
   * @returns `true` si se aplazó.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await this.reserveAndDefer(manager, reminder);
   * ```
   */
  private async reserveAndDefer(
    manager: EntityManager,
    reminder: DueReminder,
  ): Promise<boolean> {
    const reservation = await this.claims.reserveReminder(
      manager,
      reminder.collaboratorId,
      this.config.getSettings().leaseMinutes,
    );
    if (!reservation) return false;
    return this.schedules.deferReminder(reservation, undefined, manager);
  }

  /**
   * Ejecuta la reserva y la creación del evento dentro de la misma transacción de PostgreSQL.
   *
   * El evento lleva el `leaseToken` de la reserva recién creada. Si la fila ya no estaba
   * disponible no se registra evento. Si el registro del evento falla, el error sube y revierte
   * la transacción del lote, reserva incluida.
   *
   * @param manager - `EntityManager` de la transacción del lote.
   * @param reminder - Recordatorio vencido, ya validado y bloqueado.
   * @param documentId - Documento del recordatorio, para el cuerpo del evento.
   * @returns La reserva, o `null` si la fila ya no estaba disponible.
   *
   * @throws {QueryFailedError} Si falla la reserva o el registro del evento.
   *
   * @example
   * ```ts
   * const reservation = await this.reserveAndEnqueue(manager, reminder, 'doc-1');
   * ```
   */
  async reserveAndEnqueue(
    manager: EntityManager,
    reminder: DueReminder,
    documentId: string,
  ): Promise<ReminderReservation | null> {
    const reservation = await this.claims.reserveReminder(
      manager,
      reminder.collaboratorId,
      this.config.getSettings().leaseMinutes,
    );
    if (!reservation) {
      this.logger.warn(
        `El recordatorio del colaborador ${reminder.collaboratorId} ya no estaba disponible al reservarlo`,
      );
      return null;
    }

    await this.notificationEvents.enqueueSignatureReminder(manager, {
      documentId,
      collaboratorId: reservation.collaboratorId,
      leaseToken: reservation.leaseToken,
    });
    return reservation;
  }

  /**
   * Publica lo pendiente de la outbox tras el commit. `flush` publica como mucho un lote de
   * `PENDING_PUBLICATION_BATCH`, así que se repite hasta cubrir lo reservado (más una ronda para
   * atrasados) o hasta que una ronda no publique nada (Kafka caído o nada pendiente).
   *
   * @param reserved - Eventos registrados por el lote.
   * @returns Cuántos eventos se publicaron.
   *
   * @throws Nada: un fallo se registra y los eventos quedan pendientes.
   *
   * @example
   * ```ts
   * const published = await this.publishPending(42);
   * ```
   */
  private async publishPending(reserved: number): Promise<number> {
    const maxRounds = Math.ceil(reserved / PENDING_PUBLICATION_BATCH) + 1;
    let published = 0;
    try {
      for (let round = 0; round < maxRounds; round += 1) {
        const count = await this.notificationEvents.flushOutbox();
        published += count;
        if (count === 0) break;
      }
    } catch (error) {
      this.logger.error(
        `No se pudo publicar la outbox tras reservar recordatorios; quedan pendientes: ${error}`,
      );
    }
    return published;
  }

  /**
   * Lee, en la transacción del lote, a cada colaborador con su documento y los firmantes de ese
   * documento (definen el turno). Dos consultas para todo el lote, no por fila.
   *
   * @param manager - `EntityManager` de la transacción del lote.
   * @param due - Recordatorios bloqueados.
   * @returns Un candidato por recordatorio, en el mismo orden; `collaborator`/`document` en
   *   `null` si ya no existen.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * const candidates = await this.loadCandidates(manager, due);
   * ```
   */
  private async loadCandidates(
    manager: EntityManager,
    due: DueReminder[],
  ): Promise<ReminderCandidate[]> {
    const collaborators = await manager.getRepository(CollaboratorEntity).find({
      where: { id: In(due.map(({ collaboratorId }) => collaboratorId)) },
      relations: { document: true, account: { user: true } },
    });
    const collaboratorsById = new Map(collaborators.map((c) => [c.id, c]));

    const documentIds = [...new Set(collaborators.map((c) => c.documentId))];
    const signers = documentIds.length
      ? await manager.getRepository(CollaboratorEntity).find({
          where: {
            documentId: In(documentIds),
            colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
          },
        })
      : [];

    return due.map((reminder) => {
      const collaborator = collaboratorsById.get(reminder.collaboratorId);
      return {
        reminder,
        collaborator: collaborator ?? null,
        document: collaborator?.document ?? null,
        signers: signers.filter(
          (signer) => signer.documentId === collaborator?.documentId,
        ),
      };
    });
  }
}
