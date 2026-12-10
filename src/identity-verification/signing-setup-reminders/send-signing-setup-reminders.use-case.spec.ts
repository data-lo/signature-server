import { SIGNING_CREDENTIAL_STATUS_ENUM } from 'src/user/enums/signing-credential-status.enum';
import { USER_LIFECYCLE_STATUS_ENUM } from 'src/user/enums/user-lifecycle-status.enum';

import { ClaimedSigningSetupReminder } from './signing-setup-reminder-claims.service';
import { SendSigningSetupRemindersUseCase } from './send-signing-setup-reminders.use-case';
import { SIGNING_SETUP_PATH } from './signing-setup-url.util';

const pendingUser = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  email: `${id}@example.com`,
  firstName: `Nombre ${id}`,
  isActive: true,
  isDeleted: false,
  isEmailVerified: true,
  lifecycleStatus: USER_LIFECYCLE_STATUS_ENUM.ACTIVE,
  signingCredentialStatus: SIGNING_CREDENTIAL_STATUS_ENUM.SIGNATURE_PENDING,
  ...overrides,
});

const claim = (userId: string): ClaimedSigningSetupReminder => ({
  userId,
  leaseToken: `lease-${userId}`,
});

/**
 * Arma el caso de uso con un servicio de reclamos simulado que entrega `queue` en orden, un
 * repositorio de usuarios sobre `users` y un `EmailService` simulado.
 */
function setup(
  queue: ClaimedSigningSetupReminder[],
  users: Record<string, ReturnType<typeof pendingUser>>,
) {
  const pending = [...queue];
  const claims = {
    createMissingReminders: jest.fn().mockResolvedValue(0),
    claimNext: jest.fn(async () => pending.shift() ?? null),
    markSent: jest.fn().mockResolvedValue(true),
    markFailed: jest.fn().mockResolvedValue(true),
    release: jest.fn().mockResolvedValue(true),
  };
  const userRepository = {
    findOne: jest.fn(
      async ({ where }: { where: { id: string } }) => users[where.id] ?? null,
    ),
  };
  const emailService = {
    sendSigningSetupReminderNotification: jest
      .fn()
      .mockResolvedValue(undefined),
  };
  const useCase = new SendSigningSetupRemindersUseCase(
    claims as never,
    userRepository as never,
    emailService as never,
  );
  return { useCase, claims, userRepository, emailService };
}

describe('SendSigningSetupRemindersUseCase', () => {
  it('envía el recordatorio con el enlace a la configuración y guarda el envío', async () => {
    const { useCase, claims, emailService } = setup([claim('u1')], {
      u1: pendingUser('u1'),
    });

    const summary = await useCase.execute(50);

    expect(
      emailService.sendSigningSetupReminderNotification,
    ).toHaveBeenCalledWith(
      'u1@example.com',
      'Nombre u1',
      'SIGNATURE',
      expect.stringMatching(new RegExp(`${SIGNING_SETUP_PATH}$`)),
    );
    expect(claims.markSent).toHaveBeenCalledWith(claim('u1'));
    expect(claims.markFailed).not.toHaveBeenCalled();
    expect(summary).toMatchObject({
      claimed: 1,
      sent: 1,
      failed: 0,
      skipped: 0,
    });
  });

  it('a quien falta la identidad le pide verificarla', async () => {
    const { useCase, emailService } = setup([claim('u1')], {
      u1: pendingUser('u1', {
        signingCredentialStatus:
          SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_REQUIRED,
      }),
    });

    await useCase.execute(50);

    expect(
      emailService.sendSigningSetupReminderNotification.mock.calls[0][2],
    ).toBe('IDENTITY');
  });

  describe('configuración completada', () => {
    it.each([
      [
        'completó la configuración',
        { signingCredentialStatus: SIGNING_CREDENTIAL_STATUS_ENUM.CONFIGURED },
      ],
      [
        'quedó en revisión de Didit',
        {
          signingCredentialStatus:
            SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_IN_REVIEW,
        },
      ],
      ['se dio de baja', { isDeleted: true }],
    ])(
      'si entre el reclamo y el envío %s, libera el reclamo sin enviar ni guardar fecha',
      async (_case, change) => {
        const { useCase, claims, emailService } = setup([claim('u1')], {
          u1: pendingUser('u1', change),
        });

        const summary = await useCase.execute(50);

        expect(
          emailService.sendSigningSetupReminderNotification,
        ).not.toHaveBeenCalled();
        expect(claims.release).toHaveBeenCalledWith(claim('u1'));
        expect(claims.markSent).not.toHaveBeenCalled();
        expect(claims.markFailed).not.toHaveBeenCalled();
        expect(summary).toMatchObject({ claimed: 1, sent: 0, skipped: 1 });
      },
    );

    it('si el usuario ya no existe, libera el reclamo', async () => {
      const { useCase, claims, emailService } = setup([claim('ghost')], {});

      await useCase.execute(50);

      expect(
        emailService.sendSigningSetupReminderNotification,
      ).not.toHaveBeenCalled();
      expect(claims.release).toHaveBeenCalledWith(claim('ghost'));
    });
  });

  describe('fallos de envío', () => {
    it('si el correo falla registra el fallo y NO guarda la fecha del envío', async () => {
      const { useCase, claims, emailService } = setup([claim('u1')], {
        u1: pendingUser('u1'),
      });
      emailService.sendSigningSetupReminderNotification.mockRejectedValue(
        new Error('SendGrid 503'),
      );

      const summary = await useCase.execute(50);

      expect(claims.markFailed).toHaveBeenCalledWith(claim('u1'));
      expect(claims.markSent).not.toHaveBeenCalled();
      expect(summary).toMatchObject({ claimed: 1, sent: 0, failed: 1 });
    });

    it('un fallo no detiene la pasada: el siguiente recordatorio sí se envía', async () => {
      const { useCase, claims, emailService } = setup(
        [claim('u1'), claim('u2')],
        { u1: pendingUser('u1'), u2: pendingUser('u2') },
      );
      emailService.sendSigningSetupReminderNotification
        .mockRejectedValueOnce(new Error('SendGrid 503'))
        .mockResolvedValueOnce(undefined);

      const summary = await useCase.execute(50);

      expect(claims.markFailed).toHaveBeenCalledWith(claim('u1'));
      expect(claims.markSent).toHaveBeenCalledWith(claim('u2'));
      expect(summary).toMatchObject({ claimed: 2, sent: 1, failed: 1 });
    });

    it('si la base falla al leer al usuario, no envía y sigue con el siguiente', async () => {
      const { useCase, userRepository, emailService } = setup(
        [claim('u1'), claim('u2')],
        { u2: pendingUser('u2') },
      );
      userRepository.findOne.mockRejectedValueOnce(
        new Error('connection lost'),
      );

      const summary = await useCase.execute(50);

      expect(
        emailService.sendSigningSetupReminderNotification,
      ).toHaveBeenCalledTimes(1);
      expect(summary).toMatchObject({ claimed: 2, sent: 1, failed: 1 });
    });

    it('si el reclamo ya no era suyo al registrar el envío, lo informa como leaseLost', async () => {
      const { useCase, claims } = setup([claim('u1')], {
        u1: pendingUser('u1'),
      });
      claims.markSent.mockResolvedValue(false);

      const summary = await useCase.execute(50);

      expect(summary).toMatchObject({ sent: 0, leaseLost: 1 });
    });
  });

  describe('lote', () => {
    it('reclama como máximo batchSize recordatorios por pasada', async () => {
      const { useCase, claims, emailService } = setup(
        [claim('u1'), claim('u2'), claim('u3')],
        { u1: pendingUser('u1'), u2: pendingUser('u2'), u3: pendingUser('u3') },
      );

      const summary = await useCase.execute(2);

      expect(claims.claimNext).toHaveBeenCalledTimes(2);
      expect(
        emailService.sendSigningSetupReminderNotification,
      ).toHaveBeenCalledTimes(2);
      expect(summary.claimed).toBe(2);
    });

    it('crea las filas que faltan antes de reclamar y termina cuando no quedan pendientes', async () => {
      const { useCase, claims } = setup([], {});
      claims.createMissingReminders.mockResolvedValue(4);

      const summary = await useCase.execute(50);

      expect(claims.createMissingReminders).toHaveBeenCalledTimes(1);
      expect(claims.claimNext).toHaveBeenCalledTimes(1);
      expect(summary).toEqual({
        created: 4,
        claimed: 0,
        sent: 0,
        failed: 0,
        skipped: 0,
        leaseLost: 0,
      });
    });
  });
});
