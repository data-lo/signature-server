import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Mensaje cuando el registro llega sin aceptar los términos. */
export const TERMS_NOT_ACCEPTED_MESSAGE =
  'Debes aceptar los términos y condiciones para crear tu cuenta';

/** Mensaje genérico cuando el servidor no tiene configurada la versión vigente de los términos. */
export const TERMS_UNAVAILABLE_MESSAGE =
  'No podemos registrar tu aceptación de los términos en este momento. Inténtalo más tarde.';

/** Lo que el backend guarda en el usuario al aceptar los términos. */
export interface TermsAcceptance {
  /** Momento de la aceptación: el de la petición de registro, fijado por el servidor. */
  acceptedAt: Date;
  /** Versión vigente de los términos según `TERMS_VERSION`. */
  version: string;
}

/**
 * Convierte la confirmación de aceptación que manda el formulario de registro en el registro que
 * se guarda en `users.terms_accepted_at` y `users.terms_version`.
 *
 * **El cliente sólo confirma; la fecha y la versión las pone el servidor.** Que el navegador
 * mandara la fecha o la versión permitiría registrar una aceptación con cualquier valor, y el
 * registro sirve justamente como evidencia de qué se aceptó y cuándo.
 *
 * **La versión vigente se configura con `TERMS_VERSION`** (ver `.env.example`). Se lee en cada
 * llamada y no en el constructor, igual que `TurnstileService`, para que una variable faltante no
 * tumbe el arranque. Falta → el registro se rechaza con 503 (falla cerrado): crear la cuenta sin
 * versión dejaría una aceptación que no dice qué se aceptó.
 */
@Injectable()
export class TermsAcceptanceService {
  private readonly logger = new Logger(TermsAcceptanceService.name);

  constructor(private readonly configService: ConfigService) {}

  /**
   * Comprueba la confirmación de aceptación y devuelve el registro que se guardará en el usuario.
   *
   * @param accepted - Confirmación que manda el formulario; sólo `true` cuenta como aceptación.
   * @param now - Momento de la aceptación; por omisión, el actual (parámetro para pruebas).
   * @returns La fecha de aceptación y la versión vigente de los términos.
   *
   * @throws {BadRequestException} (400) Si `accepted` no es exactamente `true`.
   * @throws {ServiceUnavailableException} (503) Si `TERMS_VERSION` no está configurada.
   *
   * @example
   * ```ts
   * const acceptance = termsAcceptance.accept(dto.acceptedTerms);
   * // { acceptedAt: 2026-12-02T15:30:00.000Z, version: '2026-12' }
   * ```
   */
  accept(accepted: unknown, now: Date = new Date()): TermsAcceptance {
    if (accepted !== true) {
      throw new BadRequestException(TERMS_NOT_ACCEPTED_MESSAGE);
    }

    return { acceptedAt: now, version: this.resolveCurrentVersion() };
  }

  /**
   * Versión vigente de los términos, sin espacios sobrantes.
   *
   * @returns El valor de `TERMS_VERSION`.
   *
   * @throws {ServiceUnavailableException} (503) Si la variable falta o está vacía.
   *
   * @example
   * ```ts
   * this.resolveCurrentVersion(); // '2026-12'
   * ```
   */
  private resolveCurrentVersion(): string {
    const version = this.configService.get<string>('TERMS_VERSION')?.trim();

    if (!version) {
      this.logger.error(
        'Falta TERMS_VERSION: no se puede registrar la aceptación de los términos y el registro queda bloqueado (ver .env.example).',
      );
      throw new ServiceUnavailableException(TERMS_UNAVAILABLE_MESSAGE);
    }

    return version;
  }
}
