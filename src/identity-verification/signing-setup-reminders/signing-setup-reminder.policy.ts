import { SIGNING_CREDENTIAL_STATUS_ENUM } from 'src/user/enums/signing-credential-status.enum';
import { USER_LIFECYCLE_STATUS_ENUM } from 'src/user/enums/user-lifecycle-status.enum';

/** Horas mínimas entre dos recordatorios, y entre el alta y el primero. */
export const SIGNING_SETUP_REMINDER_INTERVAL_HOURS = 48;

/** Lo mismo en milisegundos. */
export const SIGNING_SETUP_REMINDER_INTERVAL_MS =
  SIGNING_SETUP_REMINDER_INTERVAL_HOURS * 60 * 60 * 1000;

/**
 * Recordatorios exitosos como máximo por persona, contando el primero. Al llegar a este número
 * (`signing_setup_reminders.sent_count`) no se envían más, aunque la configuración siga pendiente.
 * Los envíos fallidos no cuentan.
 */
export const SIGNING_SETUP_REMINDER_MAX_SENDS = 3;

/**
 * Estados de la credencial de firma en los que se recuerda configurarla: los que el usuario puede
 * hacer avanzar por su cuenta.
 *
 * Quedan fuera `CONFIGURED` (ya terminó), `IDENTITY_VERIFICATION_IN_REVIEW` (espera la decisión de
 * Didit, no algo que haga el usuario) y `IDENTITY_VERIFICATION_FAILED` /
 * `IDENTITY_VERIFICATION_MAX_ATTEMPTS_EXCEEDED` (no puede reintentar solo: el correo lo mandaría a
 * una pantalla bloqueada).
 */
export const SIGNING_SETUP_REMINDER_STATUSES: readonly SIGNING_CREDENTIAL_STATUS_ENUM[] =
  [
    SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_REQUIRED,
    SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_PENDING,
    SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_IN_PROGRESS,
    SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_RETRY_REQUIRED,
    SIGNING_CREDENTIAL_STATUS_ENUM.SIGNATURE_PENDING,
  ];

/** Lo que hace falta de un usuario para decidir si recibe recordatorios. */
export interface SigningSetupReminderCandidate {
  isActive: boolean;
  isDeleted: boolean;
  isEmailVerified: boolean;
  lifecycleStatus: USER_LIFECYCLE_STATUS_ENUM;
  signingCredentialStatus: SIGNING_CREDENTIAL_STATUS_ENUM;
}

/** Qué le falta configurar al usuario: cambia el texto del correo. */
export type SigningSetupPendingStep = 'IDENTITY' | 'SIGNATURE';

/**
 * Decide si un usuario debe recibir recordatorios de configuración de firma.
 *
 * Tiene que ser una cuenta en uso (`isActive`, no borrada), con correo verificado (el recordatorio
 * va a ese correo) y dada de alta por el propio usuario (`ACTIVE`): un `PROVISIONED` no tiene
 * contraseña y no podría entrar a la pantalla del enlace. Además, su credencial tiene que estar en
 * uno de los `SIGNING_SETUP_REMINDER_STATUSES`.
 *
 * Es la misma regla que aplica en SQL `SigningSetupReminderClaimsService`; las dos se prueban con
 * los mismos casos.
 *
 * @param user - Estado actual del usuario.
 * @returns `true` si la configuración sigue pendiente y debe recordarse.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * isSigningSetupReminderEligible({
 *   isActive: true,
 *   isDeleted: false,
 *   isEmailVerified: true,
 *   lifecycleStatus: USER_LIFECYCLE_STATUS_ENUM.ACTIVE,
 *   signingCredentialStatus: SIGNING_CREDENTIAL_STATUS_ENUM.SIGNATURE_PENDING,
 * }); // true
 * ```
 */
export function isSigningSetupReminderEligible(
  user: SigningSetupReminderCandidate,
): boolean {
  return (
    user.isActive &&
    !user.isDeleted &&
    user.isEmailVerified &&
    user.lifecycleStatus === USER_LIFECYCLE_STATUS_ENUM.ACTIVE &&
    SIGNING_SETUP_REMINDER_STATUSES.includes(user.signingCredentialStatus)
  );
}

/**
 * Decide si ya toca el siguiente recordatorio: han pasado al menos 48 horas desde el último envío
 * exitoso o, si nunca se envió ninguno, desde el alta del usuario.
 *
 * El primero se cuenta desde el alta para no escribirle a alguien que acaba de registrarse y
 * probablemente sigue configurando su firma.
 *
 * @param lastSentAt - Último envío exitoso, o `null` si no hubo ninguno.
 * @param userCreatedAt - Alta del usuario.
 * @param now - Momento de la evaluación.
 * @returns `true` si ya transcurrió el intervalo.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * isSigningSetupReminderDue(null, new Date('2026-12-01T10:00:00Z'), new Date('2026-12-03T10:00:00Z')); // true
 * isSigningSetupReminderDue(new Date('2026-12-02T10:00:00Z'), new Date('2026-11-01T00:00:00Z'), new Date('2026-12-04T09:59:59Z')); // false
 * ```
 */
export function isSigningSetupReminderDue(
  lastSentAt: Date | null,
  userCreatedAt: Date,
  now: Date,
): boolean {
  const reference = lastSentAt ?? userCreatedAt;
  return (
    now.getTime() - reference.getTime() >= SIGNING_SETUP_REMINDER_INTERVAL_MS
  );
}

/**
 * Qué le falta al usuario: registrar su firma (identidad ya aprobada) o verificar su identidad.
 *
 * @param status - Estado de la credencial de firma.
 * @returns `SIGNATURE` en `SIGNATURE_PENDING`; `IDENTITY` en el resto.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * pendingSigningSetupStep(SIGNING_CREDENTIAL_STATUS_ENUM.SIGNATURE_PENDING); // 'SIGNATURE'
 * ```
 */
export function pendingSigningSetupStep(
  status: SIGNING_CREDENTIAL_STATUS_ENUM,
): SigningSetupPendingStep {
  return status === SIGNING_CREDENTIAL_STATUS_ENUM.SIGNATURE_PENDING
    ? 'SIGNATURE'
    : 'IDENTITY';
}

/**
 * Si a la persona todavía le quedan recordatorios por recibir.
 *
 * Es la regla que aplica en SQL `SigningSetupReminderClaimsService` (`claimNext` y `markSent`);
 * aquí queda escrita para leerla y probarla sin base.
 *
 * @param sentCount - Recordatorios enviados con éxito hasta ahora.
 * @returns `true` mientras `sentCount` sea menor que `SIGNING_SETUP_REMINDER_MAX_SENDS`.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * hasSigningSetupRemindersLeft(2); // true: falta el tercero
 * hasSigningSetupRemindersLeft(3); // false: límite alcanzado
 * ```
 */
export function hasSigningSetupRemindersLeft(sentCount: number): boolean {
  return sentCount < SIGNING_SETUP_REMINDER_MAX_SENDS;
}
