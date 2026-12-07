import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { EmailService } from 'src/common/email/email.service';
import { UserEntity } from 'src/user/entities/user.entity';

import {
  ClaimedSigningSetupReminder,
  SigningSetupReminderClaimsService,
} from './signing-setup-reminder-claims.service';
import {
  isSigningSetupReminderEligible,
  pendingSigningSetupStep,
} from './signing-setup-reminder.policy';
import { buildSigningSetupUrl } from './signing-setup-url.util';

/** Resultado de una pasada. */
export interface SigningSetupRemindersRunSummary {
  /** Filas nuevas en `signing_setup_reminders`. */
  created: number;
  /** Recordatorios reclamados. */
  claimed: number;
  /** Enviados con éxito (con su fecha guardada). */
  sent: number;
  /** Fallidos: se reintentan en la siguiente pasada tras la espera. */
  failed: number;
  /** Descartados porque el usuario completó la configuración (o dejó de ser elegible). */
  skipped: number;
  /** Enviados, pero el reclamo ya no era de esta instancia al registrar el resultado. */
  leaseLost: number;
}

type ReminderOutcome = 'sent' | 'failed' | 'skipped' | 'leaseLost';

/**
 * Una pasada de recordatorios de configuración de firma: envía el recordatorio inicial o el
 * siguiente a quienes llevan 48 horas o más sin recibirlo y siguen con la configuración pendiente,
 * hasta tres recordatorios exitosos por persona (el tope lo aplica el reclamo, ver
 * `SigningSetupReminderClaimsService`).
 *
 * 1. Crea la fila de los usuarios elegibles que todavía no tienen una.
 * 2. Reclama los recordatorios de uno en uno (`SigningSetupReminderClaimsService.claimNext`),
 *    hasta `batchSize`. De uno en uno para que el reclamo no venza esperando turno en un lote.
 * 3. Por cada uno vuelve a leer al usuario y comprueba que la configuración siga pendiente; si ya
 *    no lo está, libera el reclamo sin enviar.
 * 4. Envía el correo. Si sale, guarda la fecha y hora del envío y suma uno al contador de
 *    enviados; si falla, NO toca ni la fecha ni el contador, suma el fallo y lo deja para
 *    reintentar dentro de una hora.
 *
 * Nunca lanza por un recordatorio concreto: un fallo se registra y la pasada sigue con el
 * siguiente. Sí lanza si falla la base al crear filas o al reclamar.
 */
@Injectable()
export class SendSigningSetupRemindersUseCase {
  private readonly logger = new Logger(SendSigningSetupRemindersUseCase.name);

  constructor(
    private readonly claims: SigningSetupReminderClaimsService,
    @InjectRepository(UserEntity)
    private readonly userRepository: Repository<UserEntity>,
    private readonly emailService: EmailService,
  ) {}

  /**
   * Ejecuta una pasada.
   *
   * @param batchSize - Recordatorios como máximo en esta pasada.
   * @returns Cuántos se crearon, reclamaron, enviaron, fallaron o descartaron.
   *
   * @throws {QueryFailedError} Si falla la base al crear filas o al reclamar.
   *
   * @example
   * ```ts
   * const { sent, failed } = await useCase.execute(50);
   * ```
   */
  async execute(batchSize: number): Promise<SigningSetupRemindersRunSummary> {
    const summary: SigningSetupRemindersRunSummary = {
      created: await this.claims.createMissingReminders(),
      claimed: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
      leaseLost: 0,
    };

    while (summary.claimed < batchSize) {
      const claimed = await this.claims.claimNext();
      if (!claimed) break;
      summary.claimed += 1;
      summary[await this.processOne(claimed)] += 1;
    }

    return summary;
  }

  /**
   * Comprueba, envía y registra un recordatorio reclamado.
   *
   * @param claimed - Recordatorio reclamado por esta instancia.
   * @returns Cómo terminó.
   *
   * @throws Nada: los fallos se registran.
   *
   * @example
   * ```ts
   * await this.processOne(claimed); // 'sent'
   * ```
   */
  private async processOne(
    claimed: ClaimedSigningSetupReminder,
  ): Promise<ReminderOutcome> {
    try {
      const user = await this.userRepository.findOne({
        where: { id: claimed.userId },
        select: {
          id: true,
          email: true,
          firstName: true,
          isActive: true,
          isDeleted: true,
          isEmailVerified: true,
          lifecycleStatus: true,
          signingCredentialStatus: true,
        },
      });

      if (!user || !isSigningSetupReminderEligible(user)) {
        await this.claims.release(claimed);
        this.log('skipped', claimed);
        return 'skipped';
      }

      try {
        await this.emailService.sendSigningSetupReminderNotification(
          user.email,
          user.firstName,
          pendingSigningSetupStep(user.signingCredentialStatus),
          buildSigningSetupUrl(),
        );
      } catch (error) {
        await this.claims.markFailed(claimed);
        this.log('failed', claimed, error);
        return 'failed';
      }

      if (!(await this.claims.markSent(claimed))) {
        this.log('leaseLost', claimed);
        return 'leaseLost';
      }
      this.log('sent', claimed);
      return 'sent';
    } catch (error) {
      // La base falló al leer o registrar: el reclamo vence solo y se reintenta.
      this.log('failed', claimed, error);
      return 'failed';
    }
  }

  /**
   * Registra el resultado de un recordatorio, sin el correo del usuario.
   *
   * @param outcome - Cómo terminó.
   * @param claimed - Recordatorio.
   * @param error - Error, si lo hubo.
   * @returns Nada.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * this.log('sent', claimed);
   * ```
   */
  private log(
    outcome: ReminderOutcome,
    claimed: ClaimedSigningSetupReminder,
    error?: unknown,
  ): void {
    const entry = JSON.stringify({
      event: `signing_setup_reminder.${outcome}`,
      userId: claimed.userId,
      ...(error
        ? { error: error instanceof Error ? error.name : 'Error' }
        : {}),
    });
    if (outcome === 'failed' || outcome === 'leaseLost')
      this.logger.warn(entry);
    else this.logger.log(entry);
  }
}
