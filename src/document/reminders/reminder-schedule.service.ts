import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DocumentEntity } from '../entities/document.entity';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import { ReminderPolicyService } from './reminder-policy.service';
import { ReminderScheduleEntity } from './reminder-schedule.entity';

/** Horas entre la invitación aceptada y el primer recordatorio. */
export const FIRST_SIGNATURE_REMINDER_DELAY_HOURS = 24;

/** Lo mismo en milisegundos. */
export const FIRST_SIGNATURE_REMINDER_DELAY_MS =
  FIRST_SIGNATURE_REMINDER_DELAY_HOURS * 60 * 60 * 1000;

/** Invitación que se acaba de enviar con éxito. */
export interface ReminderInvitation {
  /** Documento de la invitación. */
  documentId: string;
  /** Colaborador invitado. */
  collaboratorId: string;
  /** Momento en que se aceptó el envío; por omisión, ahora. */
  invitedAt?: Date;
}

/**
 * Administra en PostgreSQL la programación de los recordatorios de firma
 * (`ReminderScheduleEntity`, una fila por colaborador).
 *
 * Esta pieza sólo registra el PRIMER recordatorio, al invitar; el envío y la reprogramación
 * quedan para el proceso que consuma `next_attempt_at`.
 */
@Injectable()
export class ReminderScheduleService {
  private readonly logger = new Logger(ReminderScheduleService.name);

  constructor(
    @InjectRepository(ReminderScheduleEntity)
    private readonly reminderScheduleRepository: Repository<ReminderScheduleEntity>,
    @InjectRepository(DocumentEntity)
    private readonly documentRepository: Repository<DocumentEntity>,
    @InjectRepository(CollaboratorEntity)
    private readonly collaboratorRepository: Repository<CollaboratorEntity>,
    private readonly policy: ReminderPolicyService,
  ) {}

  /**
   * Inicia la programación después de una invitación exitosa.
   *
   * Lee el documento, el colaborador y los firmantes del documento, evalúa
   * `ReminderPolicyService.canRemind` y, si aplica, crea la fila con el primer recordatorio a 24 h
   * de `invitedAt`. Llamarla otra vez para el mismo colaborador no hace nada (ver
   * `createScheduleIfMissing`).
   *
   * **No lanza.** La invitación ya salió: un fallo al programar se registra en el log y no debe
   * deshacer ni marcar como fallido el envío que la precedió.
   *
   * @param invitation - Documento, colaborador y momento del envío aceptado.
   * @returns `true` si se creó la programación; `false` si no aplica, ya existía o falló.
   *
   * @throws Nada: los errores se registran y se devuelve `false`.
   *
   * @example
   * ```ts
   * await emailService.sendDocumentPendingNotification(...);
   * await reminderSchedules.scheduleAfterInvitation({
   *   documentId: document.id,
   *   collaboratorId: signer.id,
   * });
   * ```
   */
  async scheduleAfterInvitation(
    invitation: ReminderInvitation,
  ): Promise<boolean> {
    const { documentId, collaboratorId } = invitation;
    const invitedAt = invitation.invitedAt ?? new Date();

    try {
      const document = await this.documentRepository.findOne({
        where: { id: documentId },
      });
      if (!document || !this.policy.isDocumentEligible(document)) {
        return false;
      }

      const signers = await this.collaboratorRepository.find({
        where: { documentId, colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER },
        relations: { account: { user: true } },
      });
      const collaborator = signers.find(({ id }) => id === collaboratorId);
      if (
        !collaborator ||
        !this.policy.canRemind(document, collaborator, signers)
      ) {
        return false;
      }

      return await this.createScheduleIfMissing(collaboratorId, invitedAt);
    } catch (error: any) {
      this.logger.error(
        `No se pudo programar el recordatorio del colaborador ${collaboratorId} (documento ${documentId}): ${error?.message || error}`,
        error?.stack,
      );
      return false;
    }
  }

  /**
   * Inserta la programación del colaborador si todavía no tiene una.
   *
   * `INSERT ... ON CONFLICT DO NOTHING` sobre la llave primaria `collaborator_id`: dos invitaciones
   * simultáneas (Kafka reentregando el evento, o la aprobación y el consumidor a la vez) dejan una
   * sola fila, y la existente conserva su `invited_at` original.
   *
   * @param collaboratorId - Colaborador dueño de la programación.
   * @param invitedAt - Momento de la invitación aceptada.
   * @returns `true` si insertó la fila; `false` si ya existía.
   *
   * @throws {QueryFailedError} Si la inserción falla por otro motivo (p. ej. el colaborador no
   *   existe y la llave foránea lo rechaza).
   *
   * @example
   * ```ts
   * const created = await service.createScheduleIfMissing('collab-1', new Date());
   * ```
   */
  async createScheduleIfMissing(
    collaboratorId: string,
    invitedAt: Date,
  ): Promise<boolean> {
    const result = await this.reminderScheduleRepository
      .createQueryBuilder()
      .insert()
      .into(ReminderScheduleEntity)
      .values({
        collaboratorId,
        invitedAt,
        nextAttemptAt: this.calculateNextAttempt(invitedAt),
      })
      .orIgnore()
      .returning(['collaboratorId'])
      .execute();

    const created = Array.isArray(result.raw) && result.raw.length > 0;
    if (created) {
      this.logger.log(
        `Recordatorio de firma programado para el colaborador ${collaboratorId}`,
      );
    }
    return created;
  }

  /**
   * Calcula la siguiente fecha de ejecución: 24 h después de la referencia.
   *
   * @param from - Momento de referencia (la invitación aceptada).
   * @returns `from` + `FIRST_SIGNATURE_REMINDER_DELAY_MS`, como una fecha nueva.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * service.calculateNextAttempt(new Date('2026-12-19T10:00:00Z'));
   * // 2026-12-20T10:00:00.000Z
   * ```
   */
  calculateNextAttempt(from: Date): Date {
    return new Date(from.getTime() + FIRST_SIGNATURE_REMINDER_DELAY_MS);
  }
}
