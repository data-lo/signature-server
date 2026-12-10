import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';

import { PasswordService } from 'src/common/password/password.service';
import {
  PasswordPolicyService,
  WEAK_PASSWORD_MESSAGE,
} from 'src/common/password/password-policy.service';
import { TurnstileService } from 'src/common/turnstile/turnstile.service';
import { UserService } from 'src/user/user.service';

import { RegisterUseCase } from './register.use-case';
import { TermsAcceptanceService } from '../terms-acceptance.service';

describe('RegisterUseCase', () => {
  let useCase: RegisterUseCase;
  let userService: { createFromSignup: jest.Mock };
  let passwordService: { hash: jest.Mock };
  let turnstileService: { verifyToken: jest.Mock };
  /** La política real: es la misma que usan el cambio y el restablecimiento. */
  let passwordPolicy: PasswordPolicyService;
  /** Configuración de la que `TermsAcceptanceService` (real) lee `TERMS_VERSION`. */
  let configValues: Record<string, string | undefined>;

  const dto = {
    firstName: 'Ana',
    lastName: 'Gómez',
    email: 'ana@empresa.com',
    nationalId: 'GOMA900101MDFRNN01',
    taxId: 'GOMA900101XYZ',
    password: 'mi gato duerme en la azotea',
    confirmPassword: 'mi gato duerme en la azotea',
    turnstileToken: '0.token-del-widget',
    acceptedTerms: true,
  };
  const pendingVerificationData = {
    userId: 'user-1',
    email: 'ana@empresa.com',
    maskedEmail: 'a***a@empresa.com',
    isNewPreRegistration: true,
  };

  beforeEach(async () => {
    userService = {
      createFromSignup: jest
        .fn()
        .mockResolvedValue({ success: true, data: pendingVerificationData }),
    };
    passwordService = { hash: jest.fn().mockResolvedValue('hashed-pw') };
    turnstileService = { verifyToken: jest.fn().mockResolvedValue(undefined) };
    configValues = { TERMS_VERSION: '2026-12' };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RegisterUseCase,
        { provide: UserService, useValue: userService },
        { provide: PasswordService, useValue: passwordService },
        { provide: TurnstileService, useValue: turnstileService },
        PasswordPolicyService,
        TermsAcceptanceService,
        {
          provide: ConfigService,
          useValue: { get: (key: string) => configValues[key] },
        },
      ],
    }).compile();

    useCase = module.get(RegisterUseCase);
    passwordPolicy = module.get(PasswordPolicyService);
  });

  it('hashea el password y delega en userService.createFromSignup', async () => {
    await useCase.execute(dto as never);

    expect(passwordService.hash).toHaveBeenCalledWith(
      'mi gato duerme en la azotea',
    );
    expect(userService.createFromSignup).toHaveBeenCalledWith(
      dto,
      'hashed-pw',
      { acceptedAt: expect.any(Date), version: '2026-12' },
    );
  });

  /** Transición: un cliente anterior todavía manda el identificador fiscal en `rfc`. */
  it('acepta el campo obsoleto rfc y lo entrega como taxId', async () => {
    const { taxId: _taxId, ...withoutTaxId } = dto;
    const legacyDto = { ...withoutTaxId, rfc: 'GOMA900101XYZ' };

    await useCase.execute(legacyDto as never);

    expect(userService.createFromSignup).toHaveBeenCalledWith(
      expect.objectContaining({ taxId: 'GOMA900101XYZ' }),
      'hashed-pw',
      { acceptedAt: expect.any(Date), version: '2026-12' },
    );
  });

  it('verifica el CAPTCHA de Turnstile antes de crear el pre-registro', async () => {
    await useCase.execute(dto as never);

    expect(turnstileService.verifyToken).toHaveBeenCalledWith(
      '0.token-del-widget',
    );
  });

  // El punto entero de la historia: un token rechazado no debe dejar rastro — ni pre-registro,
  // ni hash de contraseña, ni OTP enviado.
  it('no crea ni actualiza el pre-registro si el CAPTCHA no es valido', async () => {
    turnstileService.verifyToken.mockRejectedValue(
      new BadRequestException('CAPTCHA inválido'),
    );

    await expect(useCase.execute(dto as never)).rejects.toThrow(
      BadRequestException,
    );

    expect(userService.createFromSignup).not.toHaveBeenCalled();
    expect(passwordService.hash).not.toHaveBeenCalled();
  });

  /**
   * Historia "Unificar invitaciones de miembros y vincular cuentas nuevas por token": el registro
   * ya no acepta invitaciones. Un token que llegue en el cuerpo —de un cliente anterior— se
   * ignora y la cuenta se crea igual; unirse a la organización es una llamada aparte que el
   * frontend hace después, a `POST /organizations/invitations/:token/accept`. El módulo de
   * prueba ni siquiera provee `OrganizationInvitationService`: si el caso de uso volviera a
   * depender de él, esta suite dejaría de compilar.
   */
  it('crea la cuenta sin aceptar ninguna invitación, aunque llegue un token', async () => {
    const result = await useCase.execute({
      ...dto,
      invitationToken: 'invite-token-1',
    } as never);

    expect(result.success).toBe(true);
    expect(userService.createFromSignup).toHaveBeenCalledTimes(1);
  });

  /**
   * Historia "Centralizar política de contraseñas en PasswordPolicyService": la contraseña se valida
   * antes de hashearla, y antes del CAPTCHA para no gastar el token de un solo uso de Turnstile.
   */
  describe('política de contraseñas', () => {
    it('valida la contraseña con la política antes de hashearla', async () => {
      const assertValid = jest.spyOn(passwordPolicy, 'assertValid');

      await useCase.execute(dto as never);

      expect(assertValid).toHaveBeenCalledWith('mi gato duerme en la azotea');
      expect(assertValid.mock.invocationCallOrder[0]).toBeLessThan(
        passwordService.hash.mock.invocationCallOrder[0],
      );
    });

    it.each(['Password123!', 'qwerty123456', 'corta'])(
      'rechaza %p con 400 genérico, sin canjear el CAPTCHA ni crear nada',
      async (password) => {
        const error = await useCase
          .execute({
            ...dto,
            password,
            confirmPassword: password,
          } as never)
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).message).toBe(
          WEAK_PASSWORD_MESSAGE,
        );
        expect(turnstileService.verifyToken).not.toHaveBeenCalled();
        expect(passwordService.hash).not.toHaveBeenCalled();
        expect(userService.createFromSignup).not.toHaveBeenCalled();
      },
    );
  });

  /** Historia "Agregar aceptación de términos al formulario de creación de cuenta". */
  describe('aceptación de términos', () => {
    it('la fecha la fija el servidor en el momento del registro y la versión sale de TERMS_VERSION', async () => {
      const before = Date.now();

      await useCase.execute(dto as never);

      const [, , acceptance] = userService.createFromSignup.mock.calls[0];
      expect(acceptance.version).toBe('2026-12');
      expect(acceptance.acceptedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(acceptance.acceptedAt.getTime()).toBeLessThanOrEqual(Date.now());
    });

    /** El cliente sólo confirma: una fecha o versión en el cuerpo no llega al usuario. */
    it('ignora la fecha y la versión que mande el cliente', async () => {
      await useCase.execute({
        ...dto,
        termsAcceptedAt: '2000-01-01T00:00:00.000Z',
        termsVersion: 'inventada',
      } as never);

      const [, , acceptance] = userService.createFromSignup.mock.calls[0];
      expect(acceptance.version).toBe('2026-12');
      expect(acceptance.acceptedAt.getFullYear()).toBeGreaterThan(2000);
    });

    it.each([false, undefined, 'true', 1])(
      'rechaza con 400 acceptedTerms=%p sin canjear el CAPTCHA ni crear nada',
      async (acceptedTerms) => {
        await expect(
          useCase.execute({ ...dto, acceptedTerms } as never),
        ).rejects.toThrow(BadRequestException);

        expect(turnstileService.verifyToken).not.toHaveBeenCalled();
        expect(passwordService.hash).not.toHaveBeenCalled();
        expect(userService.createFromSignup).not.toHaveBeenCalled();
      },
    );

    it('sin TERMS_VERSION responde 503 sin canjear el CAPTCHA ni crear nada', async () => {
      configValues = {};

      await expect(useCase.execute(dto as never)).rejects.toThrow(
        ServiceUnavailableException,
      );

      expect(turnstileService.verifyToken).not.toHaveBeenCalled();
      expect(userService.createFromSignup).not.toHaveBeenCalled();
    });
  });
});
