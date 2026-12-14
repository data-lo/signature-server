import { BiometricSignatureAttemptEntity } from '../entities/biometric-signature-attempt.entity';
import { BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM } from '../enums/biometric-signature-attempt-status.enum';
import {
  BIOMETRIC_IN_PROGRESS_VERDICT_GRACE_MS,
  BiometricSignatureAttemptService,
} from './biometric-signature-attempt.service';

describe('BiometricSignatureAttemptService', () => {
  const service = new BiometricSignatureAttemptService({} as never);
  const hostedUrl = 'https://verify.didit.me/session/s-1';

  /**
   * Arma un intento con lo mínimo que lee la presentación.
   *
   * @param status - Estado guardado del intento.
   * @param expiresAt - Vencimiento informado por Didit, o `null`.
   * @returns El intento.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * attemptWith(BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.PENDING, null);
   * ```
   */
  function attemptWith(
    status: BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM,
    expiresAt: Date | null,
  ): BiometricSignatureAttemptEntity {
    return {
      id: 'a-1',
      status,
      expiresAt,
      providerMetadata: { hostedUrl },
    } as unknown as BiometricSignatureAttemptEntity;
  }

  const past = () => new Date(Date.now() - 60_000);
  const future = () => new Date(Date.now() + 60_000);
  const options = { reused: true, signatureCompleted: false };

  it('presenta como EXPIRED y sin URL un PENDING con la liga vencida (el webhook nunca llegó)', () => {
    const session = service.toSession(
      attemptWith(BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.PENDING, past()),
      options,
    );

    expect(session.status).toBe(
      BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.EXPIRED,
    );
    expect(session.url).toBeNull();
  });

  it('mantiene "en proceso" y sin URL un IN_PROGRESS vencido dentro de la ventana de gracia', () => {
    const session = service.toSession(
      attemptWith(BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.IN_PROGRESS, past()),
      options,
    );

    expect(session.status).toBe(
      BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.IN_PROGRESS,
    );
    expect(session.url).toBeNull();
  });

  it('presenta como EXPIRED un IN_PROGRESS sin veredicto pasada la ventana de gracia', () => {
    const expiredLongAgo = new Date(
      Date.now() - BIOMETRIC_IN_PROGRESS_VERDICT_GRACE_MS - 1_000,
    );
    const session = service.toSession(
      attemptWith(
        BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.IN_PROGRESS,
        expiredLongAgo,
      ),
      options,
    );

    expect(session.status).toBe(
      BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.EXPIRED,
    );
    expect(session.url).toBeNull();
  });

  it('deja abierto y con URL un intento vigente', () => {
    const session = service.toSession(
      attemptWith(
        BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.IN_PROGRESS,
        future(),
      ),
      options,
    );

    expect(session.status).toBe(
      BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.IN_PROGRESS,
    );
    expect(session.url).toBe(hostedUrl);
  });

  it('considera vigente un intento abierto sin vencimiento informado', () => {
    const session = service.toSession(
      attemptWith(BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.PENDING, null),
      options,
    );

    expect(session.status).toBe(
      BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.PENDING,
    );
    expect(session.url).toBe(hostedUrl);
  });

  it.each([
    BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.APPROVED,
    BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.DECLINED,
    BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.FAILED,
  ])(
    'no reescribe un intento ya cerrado en %s aunque su sesión haya vencido',
    (status) => {
      const session = service.toSession(attemptWith(status, past()), options);

      expect(session.status).toBe(status);
      expect(session.url).toBeNull();
    },
  );
});
