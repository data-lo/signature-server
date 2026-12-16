/**
 * Modalidad con la que firmó el colaborador (`collaborators.signing_mode`): con su cuenta o como
 * invitado sin cuenta.
 *
 * Es evidencia del acto de firma, no un estado: se escribe una sola vez, al registrar la firma, y
 * no guarda ningún secreto (ni el código, ni el token, ni la llave). Hace falta guardarla porque
 * derivarla de `account_id` deja de ser cierto si el invitado vincula una cuenta después: esa
 * vinculación no la toca, y la firma conserva la modalidad con la que se hizo.
 *
 * Hasta la migración `RenameSigningAuthorizationToSigningMode` se llamaba `signing_authorization`
 * con los valores `ACCOUNT_SESSION` (hoy `WITH_ACCOUNT`) y `GUEST_EMAIL_OTP` (hoy
 * `WITHOUT_ACCOUNT`). Los eventos de auditoría anteriores conservan el nombre y los valores
 * viejos (ver `AuditDocument.signingAuthorization`).
 */
export enum SIGNING_MODE_ENUM {
  /** Firmó con sesión iniciada en su cuenta (dashboard privado). */
  WITH_ACCOUNT = 'WITH_ACCOUNT',
  /** Firmó sin cuenta, con un acceso temporal emitido tras validar un código en su correo. */
  WITHOUT_ACCOUNT = 'WITHOUT_ACCOUNT',
}
