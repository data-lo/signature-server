import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { BiometricSignatureAttemptEntity } from '../entities/biometric-signature-attempt.entity';
import {
  ACTIVE_BIOMETRIC_SIGNATURE_ATTEMPT_STATUSES,
  BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM,
} from '../enums/biometric-signature-attempt-status.enum';
import { BiometricSignatureSession } from '../interfaces/biometric-signature-session.interface';

/**
 * Cuánto se sigue esperando el veredicto de Didit después de que vence la sesión de un intento que
 * Didit ya reportó en curso (IN_PROGRESS: el firmante abrió la liga, o la sesión está en revisión).
 *
 * El firmante pudo terminar la captura justo antes del vencimiento y el veredicto llegar después:
 * durante esta ventana la pantalla muestra "en proceso" en lugar de dar la liga por caducada y
 * generar otra (que cerraría este intento y haría ignorar su aprobación tardía). Pasada la
 * ventana sin respuesta, se presenta como EXPIRED para que nunca quede esperando para siempre.
 */
export const BIOMETRIC_IN_PROGRESS_VERDICT_GRACE_MS = 15 * 60 * 1000;

/**
 * Lecturas y reglas de `biometric_signature_attempts` que comparten iniciar, consultar y el
 * webhook: cuál es el intento abierto de un colaborador, si su URL todavía sirve y cómo se presenta
 * al frontend. No escribe estados ni habla con Didit.
 */
@Injectable()
export class BiometricSignatureAttemptService {
  constructor(
    @InjectRepository(BiometricSignatureAttemptEntity)
    private readonly attemptRepository: Repository<BiometricSignatureAttemptEntity>,
  ) {}

  /**
   * Busca el intento abierto (PENDING o IN_PROGRESS) de un colaborador, sobre cualquier versión del
   * PDF. Con el índice único parcial hay a lo sumo uno por hash; se toma el más reciente.
   *
   * @param collaboratorId - Colaborador firmante.
   * @returns El intento abierto más reciente, o `null`.
   *
   * @example
   * ```ts
   * const active = await attempts.findActive('c-1');
   * ```
   */
  findActive(
    collaboratorId: string,
  ): Promise<BiometricSignatureAttemptEntity | null> {
    return this.attemptRepository.findOne({
      where: {
        collaboratorId,
        status: In([...ACTIVE_BIOMETRIC_SIGNATURE_ATTEMPT_STATUSES]),
      },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Busca el intento más reciente de un colaborador, esté abierto o no.
   *
   * @param collaboratorId - Colaborador firmante.
   * @returns El último intento, o `null` si nunca inició uno.
   *
   * @example
   * ```ts
   * const latest = await attempts.findLatest('c-1');
   * ```
   */
  findLatest(
    collaboratorId: string,
  ): Promise<BiometricSignatureAttemptEntity | null> {
    return this.attemptRepository.findOne({
      where: { collaboratorId },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Busca el intento de una sesión de Didit. Es lo que usa el dispatcher del webhook para decidir
   * si la entrega es de una firma biométrica o de una verificación de identidad.
   *
   * @param providerSessionId - `session_id` del webhook.
   * @returns El intento de esa sesión, o `null` si no es de una firma biométrica.
   *
   * @example
   * ```ts
   * const attempt = await attempts.findBySession('didit-session-1');
   * ```
   */
  findBySession(
    providerSessionId: string,
  ): Promise<BiometricSignatureAttemptEntity | null> {
    return this.attemptRepository.findOne({ where: { providerSessionId } });
  }

  /**
   * Indica si un intento no ha vencido según el `expires_at` de Didit. Sin vencimiento informado
   * se considera vigente: Didit cierra la sesión por webhook cuando la da por vencida.
   *
   * @param attempt - Intento a evaluar.
   * @param now - Instante de referencia; por defecto, el actual.
   * @returns `true` si no tiene vencimiento o todavía no llega.
   *
   * @example
   * ```ts
   * attempts.isUnexpired(attempt); // true
   * ```
   */
  isUnexpired(
    attempt: BiometricSignatureAttemptEntity,
    now: Date = new Date(),
  ): boolean {
    return !attempt.expiresAt || attempt.expiresAt.getTime() > now.getTime();
  }

  /**
   * Indica si la sesión de un intento abierto se le puede devolver al firmante para continuar:
   * mismo PDF, vigente y con URL hospedada.
   *
   * @param attempt - Intento abierto del colaborador.
   * @param currentDocumentHash - `original_hash` vigente del documento.
   * @returns `true` si la URL sigue sirviendo para esta firma.
   *
   * @example
   * ```ts
   * attempts.isResumable(active, document.originalHash);
   * ```
   */
  isResumable(
    attempt: BiometricSignatureAttemptEntity,
    currentDocumentHash: string,
  ): boolean {
    return (
      ACTIVE_BIOMETRIC_SIGNATURE_ATTEMPT_STATUSES.includes(attempt.status) &&
      attempt.documentHash === currentDocumentHash &&
      this.isUnexpired(attempt) &&
      this.hostedUrl(attempt) !== null
    );
  }

  /**
   * Arma la respuesta para el frontend. La URL sólo se entrega mientras el intento está abierto y
   * vigente; el veredicto nunca.
   *
   * Un intento abierto cuyo `expires_at` ya pasó se presenta como EXPIRED aunque la fila siga
   * abierta (ver `presentedStatus`): si el webhook de vencimiento de Didit no llegaba, la pantalla
   * recibía un intento "pendiente" sin URL, mostraba un spinner sin salida y seguía consultando
   * para siempre. La fila no se toca aquí (es una lectura): la cierra en EXPIRED el siguiente
   * `POST session` (ver `closeUnusable` del lanzador), que es lo que hace la pantalla al generar
   * la liga nueva.
   *
   * @param attempt - Intento a presentar.
   * @param options.reused - Si se devolvió una sesión existente en vez de crear otra.
   * @param options.signatureCompleted - Si el colaborador ya quedó firmado.
   * @param options.documentCompleted - Si el documento quedó firmado por todos; por defecto `false`.
   * @returns La sesión lista para serializar.
   *
   * @example
   * ```ts
   * attempts.toSession(attempt, { reused: false, signatureCompleted: false });
   * ```
   */
  toSession(
    attempt: BiometricSignatureAttemptEntity,
    options: {
      reused: boolean;
      signatureCompleted: boolean;
      documentCompleted?: boolean;
    },
  ): BiometricSignatureSession {
    const status = this.presentedStatus(attempt);
    // Un IN_PROGRESS dentro de la ventana de gracia ya no tiene liga utilizable: sólo espera.
    const canOpen =
      ACTIVE_BIOMETRIC_SIGNATURE_ATTEMPT_STATUSES.includes(status) &&
      this.isUnexpired(attempt);

    return {
      attemptId: attempt.id,
      status,
      url: canOpen ? this.hostedUrl(attempt) : null,
      expiresAt: attempt.expiresAt,
      reused: options.reused,
      signatureCompleted: options.signatureCompleted,
      documentCompleted: options.documentCompleted ?? false,
    };
  }

  /**
   * Estado con el que se le presenta un intento al firmante (ver `toSession`):
   *
   * - PENDING con la sesión vencida → EXPIRED: la liga caducó sin usarse.
   * - IN_PROGRESS con la sesión vencida → sigue IN_PROGRESS ("en proceso", sin URL) durante
   *   `BIOMETRIC_IN_PROGRESS_VERDICT_GRACE_MS`, esperando el veredicto; después, EXPIRED.
   * - Cualquier otro caso → el estado guardado.
   *
   * @param attempt - Intento a presentar.
   * @param now - Instante de referencia; por defecto, el actual.
   * @returns El estado a mostrar.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * // PENDING con expires_at de hace un minuto
   * attempts.presentedStatus(attempt); // EXPIRED
   * // IN_PROGRESS con expires_at de hace un minuto
   * attempts.presentedStatus(attempt); // IN_PROGRESS
   * ```
   */
  presentedStatus(
    attempt: BiometricSignatureAttemptEntity,
    now: Date = new Date(),
  ): BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM {
    if (
      !ACTIVE_BIOMETRIC_SIGNATURE_ATTEMPT_STATUSES.includes(attempt.status) ||
      this.isUnexpired(attempt, now)
    ) {
      return attempt.status;
    }

    const awaitingVerdict =
      attempt.status === BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.IN_PROGRESS &&
      attempt.expiresAt!.getTime() + BIOMETRIC_IN_PROGRESS_VERDICT_GRACE_MS >
        now.getTime();

    return awaitingVerdict
      ? BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.IN_PROGRESS
      : BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.EXPIRED;
  }

  /**
   * Indica si un estado es terminal: el intento ya no cambia por sí solo.
   *
   * @param status - Estado del intento.
   * @returns `true` para APPROVED, DECLINED, EXPIRED y FAILED.
   *
   * @example
   * ```ts
   * attempts.isTerminal(BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.DECLINED); // true
   * ```
   */
  isTerminal(status: BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM): boolean {
    return !ACTIVE_BIOMETRIC_SIGNATURE_ATTEMPT_STATUSES.includes(status);
  }

  /**
   * URL hospedada de Didit guardada en el intento.
   *
   * @param attempt - Intento.
   * @returns La URL, o `null` si no hay.
   *
   * @example
   * ```ts
   * this.hostedUrl(attempt); // 'https://verify.didit.me/…'
   * ```
   */
  private hostedUrl(attempt: BiometricSignatureAttemptEntity): string | null {
    const url = attempt.providerMetadata?.hostedUrl;
    return typeof url === 'string' && url.length > 0 ? url : null;
  }
}
