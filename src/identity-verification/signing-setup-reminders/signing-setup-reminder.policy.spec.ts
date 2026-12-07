import { SIGNING_CREDENTIAL_STATUS_ENUM } from 'src/user/enums/signing-credential-status.enum';
import { USER_LIFECYCLE_STATUS_ENUM } from 'src/user/enums/user-lifecycle-status.enum';

import {
  hasSigningSetupRemindersLeft,
  isSigningSetupReminderDue,
  isSigningSetupReminderEligible,
  pendingSigningSetupStep,
  SIGNING_SETUP_REMINDER_MAX_SENDS,
  SigningSetupReminderCandidate,
} from './signing-setup-reminder.policy';

const S = SIGNING_CREDENTIAL_STATUS_ENUM;

const pendingUser: SigningSetupReminderCandidate = {
  isActive: true,
  isDeleted: false,
  isEmailVerified: true,
  lifecycleStatus: USER_LIFECYCLE_STATUS_ENUM.ACTIVE,
  signingCredentialStatus: S.SIGNATURE_PENDING,
};

describe('isSigningSetupReminderEligible', () => {
  it.each([
    [S.IDENTITY_VERIFICATION_REQUIRED, true],
    [S.IDENTITY_VERIFICATION_PENDING, true],
    [S.IDENTITY_VERIFICATION_IN_PROGRESS, true],
    [S.IDENTITY_VERIFICATION_RETRY_REQUIRED, true],
    [S.SIGNATURE_PENDING, true],
    [S.CONFIGURED, false],
    [S.IDENTITY_VERIFICATION_IN_REVIEW, false],
    [S.IDENTITY_VERIFICATION_FAILED, false],
    [S.IDENTITY_VERIFICATION_MAX_ATTEMPTS_EXCEEDED, false],
  ])('credencial en %s → %p', (signingCredentialStatus, expected) => {
    expect(
      isSigningSetupReminderEligible({
        ...pendingUser,
        signingCredentialStatus,
      }),
    ).toBe(expected);
  });

  it.each([
    ['inactivo', { isActive: false }],
    ['borrado', { isDeleted: true }],
    ['sin correo verificado', { isEmailVerified: false }],
    [
      'aprovisionado por una integración',
      { lifecycleStatus: USER_LIFECYCLE_STATUS_ENUM.PROVISIONED },
    ],
  ])('un usuario %s no recibe recordatorios', (_case, change) => {
    expect(isSigningSetupReminderEligible({ ...pendingUser, ...change })).toBe(
      false,
    );
  });
});

describe('isSigningSetupReminderDue', () => {
  const createdAt = new Date('2026-11-01T00:00:00.000Z');
  const lastSentAt = new Date('2026-12-01T10:00:00.000Z');
  const hoursAfter = (date: Date, hours: number, extraMs = 0) =>
    new Date(date.getTime() + hours * 3_600_000 + extraMs);

  it('el siguiente toca al cumplirse 48 horas desde el último envío exitoso, no antes', () => {
    expect(
      isSigningSetupReminderDue(
        lastSentAt,
        createdAt,
        hoursAfter(lastSentAt, 48, -1),
      ),
    ).toBe(false);
    expect(
      isSigningSetupReminderDue(
        lastSentAt,
        createdAt,
        hoursAfter(lastSentAt, 48),
      ),
    ).toBe(true);
    expect(
      isSigningSetupReminderDue(
        lastSentAt,
        createdAt,
        hoursAfter(lastSentAt, 100),
      ),
    ).toBe(true);
  });

  it('sin envíos previos, el inicial se cuenta desde el alta del usuario', () => {
    const justRegistered = new Date('2026-12-01T09:00:00.000Z');

    expect(
      isSigningSetupReminderDue(
        null,
        justRegistered,
        hoursAfter(justRegistered, 47),
      ),
    ).toBe(false);
    expect(
      isSigningSetupReminderDue(
        null,
        justRegistered,
        hoursAfter(justRegistered, 48),
      ),
    ).toBe(true);
  });

  it('con envíos previos ignora el alta aunque sea antigua', () => {
    expect(
      isSigningSetupReminderDue(
        lastSentAt,
        createdAt,
        hoursAfter(lastSentAt, 1),
      ),
    ).toBe(false);
  });
});

describe('pendingSigningSetupStep', () => {
  it('con la identidad aprobada sólo falta la firma', () => {
    expect(pendingSigningSetupStep(S.SIGNATURE_PENDING)).toBe('SIGNATURE');
  });

  it.each([
    S.IDENTITY_VERIFICATION_REQUIRED,
    S.IDENTITY_VERIFICATION_RETRY_REQUIRED,
  ])('en %s falta la identidad', (status) => {
    expect(pendingSigningSetupStep(status)).toBe('IDENTITY');
  });
});

describe('hasSigningSetupRemindersLeft', () => {
  it('el tope es de tres recordatorios exitosos por persona', () => {
    expect(SIGNING_SETUP_REMINDER_MAX_SENDS).toBe(3);
  });

  /** El primero cuenta: con 0 enviados quedan tres; con 3, ninguno. */
  it.each([
    [0, true],
    [1, true],
    [2, true],
    [3, false],
    [4, false],
  ])('con %i enviados le quedan recordatorios: %p', (sentCount, expected) => {
    expect(hasSigningSetupRemindersLeft(sentCount)).toBe(expected);
  });
});
