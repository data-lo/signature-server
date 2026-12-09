import { ConflictException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { UserService, withPersonalIdentifierAliases } from './user.service';
import { toPersonalInformationData } from './interfaces/response/personal-information-response';
import { UserEntity } from './entities/user.entity';
import { PersonalInformationEntity } from './entities/personal-information.entity';
import { SignatureService } from 'src/signature/signature.service';
import { RedisService } from 'src/common/redis/redis.service';
import { AccountService } from 'src/account/account.service';
import { EmailService } from 'src/common/email/email.service';
import { EmailVerificationCodeService } from './email-verification-code.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UserRoles } from './enums/user-roles';

function createMockRepository() {
  return {
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  };
}

function createMockQueryRunner() {
  return {
    connect: jest.fn(),
    startTransaction: jest.fn(),
    commitTransaction: jest.fn(),
    rollbackTransaction: jest.fn(),
    release: jest.fn(),
    manager: {
      create: jest.fn((_entity, data) => data),
      save: jest.fn(async (data) => ({ id: 'generated-id', ...data })),
      update: jest.fn(),
    },
  };
}

describe('UserService', () => {
  let service: UserService;
  let userRepository: ReturnType<typeof createMockRepository>;
  let personalInformationRepository: ReturnType<typeof createMockRepository>;
  let dataSource: { createQueryRunner: jest.Mock };
  let queryRunner: ReturnType<typeof createMockQueryRunner>;
  let redisService: { set: jest.Mock; get: jest.Mock; del: jest.Mock };
  let accountService: {
    createDefaultPersonalAccount: jest.Mock;
    appendAccountToCatalog: jest.Mock;
    updateEmailForUser: jest.Mock;
  };
  let emailService: { sendRegistrationOtpNotification: jest.Mock };
  let emailVerificationCodeService: { issue: jest.Mock };

  beforeEach(async () => {
    userRepository = createMockRepository();
    personalInformationRepository = createMockRepository();
    queryRunner = createMockQueryRunner();
    dataSource = {
      createQueryRunner: jest.fn(() => queryRunner),
    };
    redisService = { set: jest.fn(), get: jest.fn(), del: jest.fn() };
    accountService = {
      createDefaultPersonalAccount: jest.fn().mockResolvedValue({
        account: { id: 'personal-account-1' },
      }),
      appendAccountToCatalog: jest.fn(),
      updateEmailForUser: jest.fn().mockResolvedValue(undefined),
    };
    emailService = {
      sendRegistrationOtpNotification: jest.fn().mockResolvedValue(undefined),
    };
    emailVerificationCodeService = {
      issue: jest.fn().mockResolvedValue({ code: '123456' }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: getRepositoryToken(UserEntity), useValue: userRepository },
        {
          provide: getRepositoryToken(PersonalInformationEntity),
          useValue: personalInformationRepository,
        },
        { provide: getDataSourceToken(), useValue: dataSource },
        {
          provide: SignatureService,
          useValue: { findOne: jest.fn(), getFile: jest.fn() },
        },
        { provide: RedisService, useValue: redisService },
        { provide: AccountService, useValue: accountService },
        { provide: EmailService, useValue: emailService },
        {
          provide: EmailVerificationCodeService,
          useValue: emailVerificationCodeService,
        },
      ],
    }).compile();

    service = module.get<UserService>(UserService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  /**
   * Bug "Crear personal_information para usuarios provisionales de integración": el provisional
   * nace con su ficha para que el webhook aprobado de Didit pueda guardar la INE.
   */
  describe('createProvisionedUser', () => {
    let users: { create: jest.Mock; save: jest.Mock };
    let personalInformation: { create: jest.Mock; save: jest.Mock };
    let manager: { getRepository: jest.Mock };

    beforeEach(() => {
      users = {
        create: jest.fn((data) => ({ ...data })),
        save: jest.fn(async (user) => ({ id: 'user-prov', ...user })),
      };
      personalInformation = {
        create: jest.fn((data) => ({ ...data })),
        save: jest.fn(async (row) => ({ id: 'pi-prov', ...row })),
      };
      manager = {
        getRepository: jest.fn((entity: unknown) =>
          entity === PersonalInformationEntity ? personalInformation : users,
        ),
      };
    });

    it('crea su información personal sin CURP y se la asigna al usuario PROVISIONED', async () => {
      const { user, personalAccount } = await service.createProvisionedUser(
        manager as never,
        { email: 'ana@acme.test', firstName: 'ana', lastName: 'lópez' },
      );

      expect(personalInformation.create).toHaveBeenCalledWith({
        name: 'Ana',
        lastName: 'López',
        nationalId: null,
        taxId: null,
      });
      expect(users.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'ana@acme.test',
          lifecycleStatus: 'PROVISIONED',
          nationalId: null,
          password: null,
          personalInformationId: 'pi-prov',
        }),
      );
      expect(user.personalInformationId).toBe('pi-prov');
      expect(accountService.createDefaultPersonalAccount).toHaveBeenCalledWith(
        manager,
        'user-prov',
        'ana@acme.test',
        null,
      );
      expect(personalAccount).toEqual({ id: 'personal-account-1' });
    });

    it('usa el manager de la transacción del llamador para las dos filas', async () => {
      await service.createProvisionedUser(manager as never, {
        email: 'ana@acme.test',
        firstName: 'Ana',
        lastName: 'López',
      });

      expect(manager.getRepository).toHaveBeenCalledWith(
        PersonalInformationEntity,
      );
      expect(manager.getRepository).toHaveBeenCalledWith(UserEntity);
      expect(personalInformationRepository.save).not.toHaveBeenCalled();
      expect(userRepository.save).not.toHaveBeenCalled();
    });

    it('si no se puede crear la información personal, no crea el usuario ni su cuenta', async () => {
      personalInformation.save.mockRejectedValue(new Error('insert fallido'));

      await expect(
        service.createProvisionedUser(manager as never, {
          email: 'ana@acme.test',
          firstName: 'Ana',
          lastName: 'López',
        }),
      ).rejects.toThrow('insert fallido');
      expect(users.save).not.toHaveBeenCalled();
      expect(
        accountService.createDefaultPersonalAccount,
      ).not.toHaveBeenCalled();
    });
  });

  describe('saveNewUser', () => {
    const dto: CreateUserDto = {
      firstName: 'Juan',
      lastName: 'Pérez',
      email: 'Juan.Perez@Empresa.com',
      roles: [UserRoles.SIGNER],
      nationalId: 'PELJ850101HDFRNN08',
      taxId: 'PELJ850101ABC',
    };

    it('guarda usuario e información personal en una sola transacción, normalizados', async () => {
      const result = await service.saveNewUser(dto);

      expect(dataSource.createQueryRunner).toHaveBeenCalled();
      expect(queryRunner.startTransaction).toHaveBeenCalled();
      expect(queryRunner.commitTransaction).toHaveBeenCalled();
      expect(queryRunner.rollbackTransaction).not.toHaveBeenCalled();
      expect(queryRunner.release).toHaveBeenCalled();
      expect(result.email).toBe('juan.perez@empresa.com');
      expect(result.nationalId).toBe('PELJ850101HDFRNN08');
    });

    /**
     * `users.personal_information_id` es obligatorio: si el save del usuario falla con el de
     * información personal ya confirmado, queda una fila huérfana que nadie referencia.
     */
    it('hace rollback y no deja fila huérfana si falla el save del usuario', async () => {
      queryRunner.manager.save = jest
        .fn()
        .mockResolvedValueOnce({ id: 'personal-info-id' })
        .mockRejectedValueOnce(new Error('duplicate key value'));

      await expect(service.saveNewUser(dto)).rejects.toThrow(
        'duplicate key value',
      );
      expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
      expect(queryRunner.commitTransaction).not.toHaveBeenCalled();
      expect(queryRunner.release).toHaveBeenCalled();
    });
  });

  describe('comprobaciones de unicidad', () => {
    it('assertEmailNotTaken rechaza si ya hay un usuario con ese correo', async () => {
      userRepository.findOne.mockResolvedValue({ id: 'existing-user' });

      await expect(
        service.assertEmailNotTaken('Juan.Perez@Empresa.com'),
      ).rejects.toThrow(ConflictException);
      expect(userRepository.findOne).toHaveBeenCalledWith({
        where: { email: 'juan.perez@empresa.com' },
      });
    });

    it('assertEmailNotTaken pasa si el correo está libre', async () => {
      userRepository.findOne.mockResolvedValue(null);

      await expect(
        service.assertEmailNotTaken('nuevo@empresa.com'),
      ).resolves.toBeUndefined();
    });

    it('assertCurpNotTaken rechaza si otro usuario activo ya tiene ese CURP', async () => {
      userRepository.findOne.mockResolvedValue({ id: 'other-user' });

      await expect(
        service.assertCurpNotTaken('PELJ850101HDFRNN08'),
      ).rejects.toThrow(ConflictException);
    });

    it('assertTaxIdNotTaken rechaza si ya existe información personal con ese RFC', async () => {
      personalInformationRepository.findOne.mockResolvedValue({
        id: 'other-personal-info',
      });

      await expect(
        service.assertTaxIdNotTaken('PELJ850101ABC'),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('createFromSignup', () => {
    const dto = {
      firstName: 'Ana',
      lastName: 'Gómez',
      email: 'ana@empresa.com',
      nationalId: 'GOMA900101MDFRNN01',
      taxId: 'GOMA900101XYZ',
    };
    /** La que arma `TermsAcceptanceService` en el registro: fecha y versión del servidor. */
    const termsAcceptance = {
      acceptedAt: new Date('2026-12-02T15:30:00.000Z'),
      version: '2026-12',
    };

    /**
     * Antes de esta historia el alta guardaba los nombres con `toUpperCase()`, así que se veían
     * gritados en todos lados —listados, correos, la hoja de firmas del PDF— y la
     * capitalización original se perdía en la escritura, sin forma de recuperarla.
     */
    describe('capitalización del nombre y el apellido', () => {
      function givenFreeCurp() {
        userRepository.findOne
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null);
        personalInformationRepository.findOne.mockResolvedValue(null);
      }

      /** El alta escribe el nombre en las dos tablas: tienen que quedar iguales. */
      function savedNames() {
        const [personalInformation, user] =
          queryRunner.manager.create.mock.calls.map(([, data]) => data);

        return {
          personalInformation: {
            name: personalInformation.name,
            lastName: personalInformation.lastName,
          },
          user: { firstName: user.firstName, lastName: user.lastName },
        };
      }

      it.each([
        ['juan', 'pérez', 'Juan', 'Pérez'],
        ['MARÍA DEL CARMEN', 'DE LA CRUZ', 'María Del Carmen', 'De La Cruz'],
        ['  ana   maria  ', '  lopez   soto ', 'Ana Maria', 'Lopez Soto'],
      ])(
        'guarda %s %s como %s %s',
        async (firstName, lastName, expectedFirst, expectedLast) => {
          givenFreeCurp();

          await service.createFromSignup(
            { ...dto, firstName, lastName },
            'hashed-password',
            termsAcceptance,
          );

          expect(savedNames()).toEqual({
            personalInformation: {
              name: expectedFirst,
              lastName: expectedLast,
            },
            user: { firstName: expectedFirst, lastName: expectedLast },
          });
        },
      );

      /** CURP y RFC conservan su forma canónica: se consultan en mayúsculas. */
      it('no toca la capitalización del CURP ni del RFC', async () => {
        givenFreeCurp();

        await service.createFromSignup(
          { ...dto, firstName: 'ana', lastName: 'lopez' },
          'hashed-password',
          termsAcceptance,
        );

        const [personalInformation, user] =
          queryRunner.manager.create.mock.calls.map(([, data]) => data);

        expect(personalInformation.nationalId).toBe('GOMA900101MDFRNN01');
        expect(personalInformation.taxId).toBe('GOMA900101XYZ');
        expect(user.nationalId).toBe('GOMA900101MDFRNN01');
      });
    });

    describe('identificadores por país', () => {
      function givenFreeIdentifiers() {
        userRepository.findOne
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null);
        personalInformationRepository.findOne.mockResolvedValue(null);
      }

      function savedPersonalInformation() {
        return queryRunner.manager.create.mock.calls[0][1];
      }

      it('guarda nationalId, taxId y country MX por omisión', async () => {
        givenFreeIdentifiers();

        await service.createFromSignup(
          {
            ...dto,
            nationalId: 'goma900101mdfrnn01',
            taxId: ' goma900101xyz ',
          },
          'hashed-password',
          termsAcceptance,
        );

        expect(savedPersonalInformation()).toEqual(
          expect.objectContaining({
            nationalId: 'GOMA900101MDFRNN01',
            taxId: 'GOMA900101XYZ',
            country: 'MX',
          }),
        );
      });

      it('guarda el país indicado, normalizado', async () => {
        givenFreeIdentifiers();

        await service.createFromSignup(
          {
            ...dto,
            nationalId: '12.345.678-5',
            taxId: '12.345.678-5',
            country: 'cl',
          },
          'hashed-password',
          termsAcceptance,
        );

        expect(savedPersonalInformation()).toEqual(
          expect.objectContaining({
            nationalId: '12.345.678-5',
            taxId: '12.345.678-5',
            country: 'CL',
          }),
        );
      });

      it('rechaza un taxId que ya usa otra ficha', async () => {
        userRepository.findOne
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null);
        personalInformationRepository.findOne.mockResolvedValue({ id: 'otra' });

        await expect(
          service.createFromSignup(dto, 'hashed-password', termsAcceptance),
        ).rejects.toThrow('Ya existe un usuario registrado con ese RFC');
        expect(personalInformationRepository.findOne).toHaveBeenCalledWith({
          where: { taxId: 'GOMA900101XYZ' },
        });
      });
    });

    it('CURP libre: registra la pre-cuenta (isEmailVerified:false), cachea el perfil en Redis, crea la cuenta personal y envía el primer OTP', async () => {
      userRepository.findOne
        .mockResolvedValueOnce(null) // búsqueda por CURP
        .mockResolvedValueOnce(null); // búsqueda por email
      personalInformationRepository.findOne.mockResolvedValue(null); // RFC libre

      const result = await service.createFromSignup(
        dto,
        'hashed-password',
        termsAcceptance,
      );

      expect(result.success).toBe(true);
      expect(queryRunner.commitTransaction).toHaveBeenCalled();
      expect(redisService.set).toHaveBeenCalledWith(
        dto.nationalId.toUpperCase(),
        expect.any(String),
      );
      expect(accountService.createDefaultPersonalAccount).toHaveBeenCalledWith(
        queryRunner.manager,
        expect.any(String),
        dto.email,
        'hashed-password',
      );
      expect(accountService.appendAccountToCatalog).toHaveBeenCalledWith(
        expect.any(String),
        { id: 'personal-account-1' },
      );
      expect(emailVerificationCodeService.issue).toHaveBeenCalledWith(
        expect.any(String),
      );
      expect(emailService.sendRegistrationOtpNotification).toHaveBeenCalledWith(
        dto.email,
        '123456',
      );
      expect(result.data.isNewPreRegistration).toBe(true);
      expect(result.data.maskedEmail).toBe('a***a@empresa.com');
    });

    /** Historia "Agregar aceptación de términos al formulario de creación de cuenta". */
    it('guarda en el usuario nuevo la fecha y la versión de los términos aceptados', async () => {
      userRepository.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      personalInformationRepository.findOne.mockResolvedValue(null);

      await service.createFromSignup(dto, 'hashed-password', termsAcceptance);

      const [, user] = queryRunner.manager.create.mock.calls.map(
        ([, data]) => data,
      );
      expect(user).toMatchObject({
        termsAcceptedAt: termsAcceptance.acceptedAt,
        termsVersion: '2026-12',
      });
    });

    it('Caso A: CURP con pre-registro pendiente (isEmailVerified:false) reenvía el OTP al correo ya asociado, sin abrir transacción ni tocar los datos reenviados', async () => {
      const existingUser = {
        id: 'existing-user',
        email: 'original@empresa.com',
        isEmailVerified: false,
      };
      userRepository.findOne.mockResolvedValueOnce(existingUser);

      const result = await service.createFromSignup(
        dto,
        'hashed-password',
        termsAcceptance,
      );

      expect(dataSource.createQueryRunner).not.toHaveBeenCalled();
      expect(emailVerificationCodeService.issue).toHaveBeenCalledWith(
        'existing-user',
      );
      expect(emailService.sendRegistrationOtpNotification).toHaveBeenCalledWith(
        'original@empresa.com',
        '123456',
      );
      expect(result.data).toEqual({
        userId: 'existing-user',
        email: 'original@empresa.com',
        maskedEmail: 'o***l@empresa.com',
        isNewPreRegistration: false,
      });
    });

    it('Caso B: CURP con cuenta ya verificada rechaza con ConflictException sugiriendo iniciar sesión', async () => {
      userRepository.findOne.mockResolvedValueOnce({
        id: 'existing-user',
        email: 'ana@empresa.com',
        isEmailVerified: true,
      });

      await expect(
        service.createFromSignup(dto, 'hashed-password', termsAcceptance),
      ).rejects.toThrow(ConflictException);
      expect(dataSource.createQueryRunner).not.toHaveBeenCalled();
      expect(emailVerificationCodeService.issue).not.toHaveBeenCalled();
    });

    it('rechaza con ConflictException si el email ya existe (CURP libre)', async () => {
      userRepository.findOne
        .mockResolvedValueOnce(null) // curp
        .mockResolvedValueOnce({ id: 'existing' }); // email

      await expect(
        service.createFromSignup(dto, 'hashed-password', termsAcceptance),
      ).rejects.toThrow(ConflictException);
    });

    it('rechaza con ConflictException si el RFC ya existe (CURP y email libres)', async () => {
      userRepository.findOne
        .mockResolvedValueOnce(null) // curp
        .mockResolvedValueOnce(null); // email
      personalInformationRepository.findOne.mockResolvedValue({
        id: 'other-info',
      });

      await expect(
        service.createFromSignup(dto, 'hashed-password', termsAcceptance),
      ).rejects.toThrow(ConflictException);
    });
  });

  /**
   * Corrección de un registro sin verificar (ver historia "Permitir corregir datos antes de
   * verificar el correo"). El caso que motiva todo es el error de dedo en el correo: el código
   * se iba a una dirección inexistente y volver a registrarse tampoco servía, porque el CURP ya
   * estaba tomado por ese mismo pre-registro y `createFromSignup` reenviaba el código otra vez
   * al correo equivocado.
   */
  describe('updatePreRegistration', () => {
    const pendingUser = {
      id: 'user-1',
      email: 'ana@empresa.con',
      nationalId: 'GOMA900101MDFRNN01',
      personalInformationId: 'pi-1',
      isEmailVerified: false,
    } as never;

    beforeEach(() => {
      // Estado por defecto: el correo/CURP/RFC nuevos están libres y, tras la transacción, la
      // relectura devuelve al usuario ya actualizado.
      userRepository.findOne.mockResolvedValue(null);
      personalInformationRepository.findOne.mockResolvedValue({
        id: 'pi-1',
        taxId: 'GOMA900101XYZ',
      });
    });

    function mockReloadedUser(overrides: Record<string, unknown> = {}) {
      userRepository.findOne.mockResolvedValue({
        id: 'user-1',
        email: 'ana@empresa.com',
        nationalId: 'GOMA900101MDFRNN01',
        personalInformation: { id: 'pi-1' },
        ...overrides,
      });
    }

    it('corrige el correo, lo sincroniza en las cuentas y manda un código nuevo a la dirección corregida', async () => {
      userRepository.findOne.mockResolvedValueOnce(null); // el correo nuevo está libre
      mockReloadedUser();

      const result = await service.updatePreRegistration(pendingUser, {
        email: 'Ana@Empresa.com',
      });

      expect(queryRunner.manager.update).toHaveBeenCalledWith(
        UserEntity,
        'user-1',
        expect.objectContaining({ email: 'ana@empresa.com' }),
      );
      expect(accountService.updateEmailForUser).toHaveBeenCalledWith(
        'user-1',
        'ana@empresa.com',
        queryRunner.manager,
      );
      expect(queryRunner.commitTransaction).toHaveBeenCalled();
      expect(emailVerificationCodeService.issue).toHaveBeenCalledWith('user-1');
      expect(emailService.sendRegistrationOtpNotification).toHaveBeenCalledWith(
        'ana@empresa.com',
        '123456',
      );
      expect(result.data.maskedEmail).toBe('a***a@empresa.com');
    });

    it('bug corregido: corregir solo el correo no manda un update vacío a información personal (TypeORM responde UpdateValuesMissingError y el endpoint devolvía 500)', async () => {
      userRepository.findOne.mockResolvedValueOnce(null);
      mockReloadedUser();

      await service.updatePreRegistration(pendingUser, {
        email: 'ana@empresa.com',
      });

      const updatedEntities = queryRunner.manager.update.mock.calls.map(
        (call) => call[0],
      );
      expect(updatedEntities).toEqual([UserEntity]);
      for (const call of queryRunner.manager.update.mock.calls) {
        expect(Object.keys(call[2]).length).toBeGreaterThan(0);
      }
    });

    it('si el correo nuevo ya es de otro usuario, rechaza sin abrir la transacción', async () => {
      userRepository.findOne.mockResolvedValueOnce({ id: 'otro-usuario' });

      await expect(
        service.updatePreRegistration(pendingUser, {
          email: 'ocupado@empresa.com',
        }),
      ).rejects.toThrow(ConflictException);
      expect(dataSource.createQueryRunner).not.toHaveBeenCalled();
    });

    /**
     * Es la única pantalla donde el usuario corrige su nombre después de registrarse, así que
     * tiene que normalizar con el mismo criterio que el alta: si no, un mismo usuario terminaría
     * guardado de dos formas distintas según por dónde pasó.
     */
    describe('capitalización del nombre y el apellido', () => {
      /** El nombre corregido se escribe en las dos tablas: tienen que quedar iguales. */
      function savedNames() {
        const [userChanges, personalInformationChanges] =
          queryRunner.manager.update.mock.calls.map(([, , changes]) => changes);

        return { userChanges, personalInformationChanges };
      }

      it.each([
        ['juan', 'pérez', 'Juan', 'Pérez'],
        ['MARÍA DEL CARMEN', 'DE LA CRUZ', 'María Del Carmen', 'De La Cruz'],
        ['  ana   maria  ', '  lopez   soto ', 'Ana Maria', 'Lopez Soto'],
      ])(
        'guarda %s %s como %s %s',
        async (firstName, lastName, expectedFirst, expectedLast) => {
          mockReloadedUser({ email: 'ana@empresa.con' });

          await service.updatePreRegistration(pendingUser, {
            firstName,
            lastName,
          });

          const { userChanges, personalInformationChanges } = savedNames();

          expect(userChanges).toEqual(
            expect.objectContaining({
              firstName: expectedFirst,
              lastName: expectedLast,
            }),
          );
          expect(personalInformationChanges).toEqual(
            expect.objectContaining({
              name: expectedFirst,
              lastName: expectedLast,
            }),
          );
        },
      );
    });

    it('corregir solo los datos personales no dispara un código nuevo: el correo sigue siendo el mismo', async () => {
      mockReloadedUser({ email: 'ana@empresa.con' });

      await service.updatePreRegistration(pendingUser, {
        firstName: 'Ana',
        lastName: 'Gómez',
      });

      expect(queryRunner.manager.update).toHaveBeenCalledWith(
        PersonalInformationEntity,
        'pi-1',
        expect.objectContaining({ name: 'Ana', lastName: 'Gómez' }),
      );
      expect(accountService.updateEmailForUser).not.toHaveBeenCalled();
      expect(emailVerificationCodeService.issue).not.toHaveBeenCalled();
    });

    it('al corregir el CURP borra el snapshot de Redis del anterior, que quedaría huérfano', async () => {
      userRepository.findOne.mockResolvedValueOnce(null); // el CURP nuevo está libre
      mockReloadedUser({ nationalId: 'GOMA900101MDFRNN99' });

      await service.updatePreRegistration(pendingUser, {
        nationalId: 'goma900101mdfrnn99',
      });

      expect(queryRunner.manager.update).toHaveBeenCalledWith(
        UserEntity,
        'user-1',
        expect.objectContaining({ nationalId: 'GOMA900101MDFRNN99' }),
      );
      expect(redisService.del).toHaveBeenCalledWith('GOMA900101MDFRNN01');
      expect(redisService.set).toHaveBeenCalledWith(
        'GOMA900101MDFRNN99',
        expect.any(String),
      );
    });

    it('si el CURP nuevo ya es de otro usuario, rechaza', async () => {
      userRepository.findOne.mockResolvedValueOnce({ id: 'otro-usuario' });

      await expect(
        service.updatePreRegistration(pendingUser, {
          nationalId: 'GOMA900101MDFRNN99',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('si el RFC nuevo ya es de otro usuario, rechaza', async () => {
      personalInformationRepository.findOne
        .mockResolvedValueOnce({ id: 'pi-1', taxId: 'GOMA900101XYZ' })
        .mockResolvedValueOnce({ id: 'pi-de-otro' });

      await expect(
        service.updatePreRegistration(pendingUser, { taxId: 'AAAA900101XYZ' }),
      ).rejects.toThrow(ConflictException);
      expect(dataSource.createQueryRunner).not.toHaveBeenCalled();
    });

    it('si falla la escritura, revierte la transacción y no envía ningún código', async () => {
      userRepository.findOne.mockResolvedValueOnce(null);
      queryRunner.manager.update.mockRejectedValueOnce(new Error('DB caída'));

      await expect(
        service.updatePreRegistration(pendingUser, {
          email: 'ana@empresa.com',
        }),
      ).rejects.toThrow('DB caída');

      expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
      expect(queryRunner.commitTransaction).not.toHaveBeenCalled();
      expect(
        emailService.sendRegistrationOtpNotification,
      ).not.toHaveBeenCalled();
    });
  });

  describe('markEmailVerified', () => {
    it('marca isEmailVerified=true y refresca el cache de Redis por CURP', async () => {
      userRepository.findOne.mockResolvedValue({
        id: 'user-1',
        nationalId: 'CURP1',
        isEmailVerified: true,
        personalInformation: {
          taxId: 'RFC1',
          phoneNumber: null,
          secondaryEmail: null,
        },
      });

      const result = await service.markEmailVerified('user-1');

      expect(userRepository.update).toHaveBeenCalledWith('user-1', {
        isEmailVerified: true,
      });
      expect(redisService.set).toHaveBeenCalledWith(
        'CURP1',
        expect.any(String),
      );
      expect(result.isEmailVerified).toBe(true);
    });

    it('lanza NotFoundException si el usuario no existe', async () => {
      userRepository.findOne.mockResolvedValue(null);

      await expect(service.markEmailVerified('missing-user')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('savePersonalInformation', () => {
    it('escribe los campos y devuelve la fila releída', async () => {
      const updated = {
        id: 'pi-1',
        phoneNumber: '5512345678',
        secondaryEmail: 'secundario@correo.com',
      };
      personalInformationRepository.findOne.mockResolvedValue(updated);

      const result = await service.savePersonalInformation('pi-1', {
        phoneNumber: '5512345678',
        secondaryEmail: 'secundario@correo.com',
      });

      expect(personalInformationRepository.update).toHaveBeenCalledWith(
        'pi-1',
        {
          phoneNumber: '5512345678',
          secondaryEmail: 'secundario@correo.com',
        },
      );
      expect(result).toBe(updated);
    });
  });

  describe('isTaxIdRegistered', () => {
    it('normaliza el RFC a mayúsculas antes de consultarlo', async () => {
      personalInformationRepository.findOne.mockResolvedValue({
        id: 'pi-1',
        taxId: 'PELJ850101ABC',
      });

      const result = await service.isTaxIdRegistered('pelj850101abc');

      expect(personalInformationRepository.findOne).toHaveBeenCalledWith({
        where: { taxId: 'PELJ850101ABC' },
      });
      expect(result).toBe(true);
    });

    it('retorna false si no existe ningún registro con ese RFC', async () => {
      personalInformationRepository.findOne.mockResolvedValue(null);

      expect(await service.isTaxIdRegistered('XAXX010101000')).toBe(false);
    });
  });

  describe('refreshCurpCacheForUser', () => {
    it('reconstruye el snapshot desde PostgreSQL y lo recachea por CURP', async () => {
      userRepository.findOne.mockResolvedValue({
        id: 'user-1',
        nationalId: 'CURP1',
        signatureId: 'sig-1',
        personalInformation: {
          taxId: 'RFC1',
          phoneNumber: '5512345678',
          secondaryEmail: 'a@a.com',
        },
      });

      await service.refreshCurpCacheForUser('user-1');

      expect(userRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        relations: { personalInformation: true },
      });
      expect(redisService.set).toHaveBeenCalledWith(
        'CURP1',
        expect.any(String),
      );
    });

    it('lanza NotFoundException si el usuario no existe', async () => {
      userRepository.findOne.mockResolvedValue(null);

      await expect(
        service.refreshCurpCacheForUser('missing-user'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('readCachedProfile', () => {
    it('devuelve el snapshot parseado si la key existe en Redis', async () => {
      redisService.get.mockResolvedValue(
        JSON.stringify({ id: 'user-1', signatureId: 'sig-1' }),
      );

      const result = await service.readCachedProfile('CURP1');

      expect(redisService.get).toHaveBeenCalledWith('CURP1');
      expect(result).toEqual({ id: 'user-1', signatureId: 'sig-1' });
    });

    /** Devolver null y no reconstruir es lo que deja al caso de uso decidir qué hacer. */
    it('devuelve null si la key no existe', async () => {
      redisService.get.mockResolvedValue(null);

      expect(await service.readCachedProfile('CURP1')).toBeNull();
    });
  });

  describe('findOneWithPersonalInformation', () => {
    it('carga la relación de información personal', async () => {
      const user = { id: 'user-1' };
      userRepository.findOne.mockResolvedValue(user);

      const result = await service.findOneWithPersonalInformation('user-1');

      expect(userRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        relations: { personalInformation: true },
      });
      expect(result).toBe(user);
    });

    it('devuelve null si el usuario no existe', async () => {
      userRepository.findOne.mockResolvedValue(null);

      expect(
        await service.findOneWithPersonalInformation('missing-user'),
      ).toBeNull();
    });
  });

  describe('findActiveByNationalId', () => {
    it('filtra por CURP y por usuario activo', async () => {
      userRepository.findOne.mockResolvedValue(null);

      await service.findActiveByNationalId('CURP1');

      expect(userRepository.findOne).toHaveBeenCalledWith({
        where: { nationalId: 'CURP1', isActive: true },
        relations: { personalInformation: true },
      });
    });
  });

  describe('softDelete', () => {
    it('desactiva sin borrar la fila, para no perder la trazabilidad de firmas pasadas', async () => {
      userRepository.update.mockResolvedValue({ affected: 1 });

      await service.softDelete('user-1');

      expect(userRepository.update).toHaveBeenCalledWith(
        { id: 'user-1', isActive: true },
        { isDeleted: true, isActive: false },
      );
    });

    it('lanza NotFoundException si no había un usuario activo con ese id', async () => {
      userRepository.update.mockResolvedValue({ affected: 0 });

      await expect(service.softDelete('missing-user')).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});

describe('withPersonalIdentifierAliases', () => {
  it('completa taxId en un snapshot escrito antes del renombre', () => {
    expect(
      withPersonalIdentifierAliases({
        id: 'u-1',
        personalInformation: { rfc: 'PELJ850101ABC', phoneNumber: null },
      }),
    ).toEqual({
      id: 'u-1',
      personalInformation: {
        rfc: 'PELJ850101ABC',
        taxId: 'PELJ850101ABC',
        phoneNumber: null,
      },
    });
  });

  it('respeta taxId de un snapshot nuevo y deja rfc como alias', () => {
    expect(
      withPersonalIdentifierAliases({
        personalInformation: { taxId: 'PELJ850101ABC', country: 'MX' },
      }),
    ).toEqual({
      personalInformation: {
        taxId: 'PELJ850101ABC',
        rfc: 'PELJ850101ABC',
        country: 'MX',
      },
    });
  });

  it('deja intacto lo que no tiene información personal', () => {
    expect(withPersonalIdentifierAliases(null)).toBeNull();
    expect(withPersonalIdentifierAliases({ id: 'u-1' })).toEqual({ id: 'u-1' });
  });
});

describe('toPersonalInformationData', () => {
  it('responde los nombres nuevos y los obsoletos con los mismos valores', () => {
    expect(
      toPersonalInformationData({
        id: 'pi-1',
        name: 'Ana',
        lastName: 'Gómez',
        nationalId: 'GOMA900101MDFRNN01',
        taxId: 'GOMA900101XYZ',
        country: 'MX',
        phoneNumber: null,
        secondaryEmail: null,
      } as PersonalInformationEntity),
    ).toEqual({
      id: 'pi-1',
      name: 'Ana',
      lastName: 'Gómez',
      nationalId: 'GOMA900101MDFRNN01',
      taxId: 'GOMA900101XYZ',
      country: 'MX',
      curp: 'GOMA900101MDFRNN01',
      rfc: 'GOMA900101XYZ',
      phoneNumber: null,
      secondaryEmail: null,
    });
  });
});
