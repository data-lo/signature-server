import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In } from 'typeorm';

import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DocumentEntity } from '../entities/document.entity';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import {
  DueReminder,
  ReminderClaimsService,
  ReminderReservation,
} from './reminder-claims.service';
import { ReminderPolicyService } from './reminder-policy.service';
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
}

/** El firmante y lo que la política necesita para evaluarlo. */
interface ReminderCandidate {
  reminder: DueReminder;
  collaborator: CollaboratorEntity | null;
  document: DocumentEntity | null;
  signers: CollaboratorEntity[];
}

/**
 * Pasada del proceso de recordatorios de firma: consulta los vencidos, los valida contra
 * `ReminderPolicyService`, reserva los elegibles y (en RF-03) crea su evento de envío.
 *
 * Todo ocurre en una transacción por lote: `findDueReminders` bloquea las filas con
 * `FOR UPDATE SKIP LOCKED`, y la reserva queda escrita antes del commit, así que otra instancia
 * nunca toma las mismas filas.
 *
 * Un recordatorio que ya no admite envíos (el firmante firmó o rechazó, el documento salió de
 * firma, se apagaron sus recordatorios) se termina (`next_attempt_at = NULL`): si se dejara, sería
 * siempre el más atrasado y ocuparía el lote en todas las pasadas. Ese estado no tiene regreso —un
 * firmante programado ya estaba en turno, y el turno sólo avanza—, así que terminar es seguro.
 */
@Injectable()
export class ProcessDueRemindersUseCase {
  private readonly logger = new Logger(ProcessDueRemindersUseCase.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: SignatureRemindersConfig,
    private readonly claims: ReminderClaimsService,
    private readonly policy: ReminderPolicyService,
  ) {}

  /**
   * Orquesta el procesamiento de un lote. Con el proceso desactivado no consulta la base.
   *
   * @returns El resumen de la pasada (todo en cero si está desactivado o no hay vencidos).
   *
   * @throws {QueryFailedError} Si falla la base; la transacción del lote se revierte entera y las
   *   filas quedan disponibles para la siguiente pasada.
   *
   * @example
   * ```ts
   * const summary = await useCase.execute(); // { enabled: true, found: 3, reserved: 2, finished: 1 }
   * ```
   */
  async execute(): Promise<ProcessDueRemindersSummary> {
    if (!this.config.isEnabled()) {
      return { enabled: false, found: 0, reserved: 0, finished: 0 };
    }
    return this.processBatch(this.config.getSettings().batchSize);
  }

  /**
   * Procesa los recordatorios vencidos dentro de una transacción: los bloquea, los valida y
   * reserva o termina cada uno.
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
        found: due.length,
        reserved: 0,
        finished: 0,
      };
      if (due.length === 0) return summary;

      for (const candidate of await this.loadCandidates(manager, due)) {
        const { reminder, collaborator, document, signers } = candidate;
        const eligible =
          !!collaborator &&
          !!document &&
          this.policy.canRemind(document, collaborator, signers);

        if (!eligible) {
          await this.claims.finishSchedule(manager, reminder.collaboratorId);
          summary.finished += 1;
          continue;
        }

        if (await this.reserveAndEnqueue(manager, reminder)) {
          summary.reserved += 1;
        }
      }
      return summary;
    });
  }

  /**
   * Coordina la reserva del recordatorio y la creación de su evento de envío.
   *
   * Por ahora sólo reserva: la creación del evento se completa en RF-03. Mientras tanto la
   * reserva vence sola a los `DOCUMENT_SIGNATURE_REMINDERS_LEASE_MINUTES` y el recordatorio vuelve
   * a estar disponible.
   *
   * @param manager - `EntityManager` de la transacción del lote.
   * @param reminder - Recordatorio vencido, ya validado y bloqueado.
   * @returns La reserva, o `null` si la fila ya no estaba disponible.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * const reservation = await this.reserveAndEnqueue(manager, reminder);
   * ```
   */
  async reserveAndEnqueue(
    manager: EntityManager,
    reminder: DueReminder,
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
    }
    return reservation;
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
