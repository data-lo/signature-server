import { Test, TestingModule } from '@nestjs/testing';
import { UsersController } from './users.controller';
import { UploadSignatureImageUseCase } from 'src/signature/applications/upload-signature-image.use-case';
import { JwtPayload } from 'src/auth/interfaces/jwt-payload.interface';
import { CheckTaxIdAvailabilityUseCase } from './applications/check-tax-id-availability.use-case';
import { GetMyProfileUseCase } from './applications/get-my-profile.use-case';
import { UpdateMyPersonalInformationUseCase } from './applications/update-my-personal-information.use-case';
import { ChangeMyPasswordUseCase } from './applications/change-my-password.use-case';

describe('UsersController', () => {
  let controller: UsersController;
  let checkTaxIdAvailability: { execute: jest.Mock };
  let getMyProfile: { execute: jest.Mock };
  let updateMyPersonalInformation: { execute: jest.Mock };
  let changeMyPassword: { execute: jest.Mock };
  let uploadSignatureImage: { execute: jest.Mock };

  const user: JwtPayload = {
    sub: 'user-1',
    email: 'juan@empresa.com',
    roles: ['signer'],
    nationalId: 'PELJ850101HDFRNN08',
    jti: 'jti-1',
  };

  beforeEach(async () => {
    checkTaxIdAvailability = { execute: jest.fn() };
    getMyProfile = { execute: jest.fn() };
    updateMyPersonalInformation = { execute: jest.fn() };
    changeMyPassword = { execute: jest.fn() };
    uploadSignatureImage = { execute: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        {
          provide: CheckTaxIdAvailabilityUseCase,
          useValue: checkTaxIdAvailability,
        },
        { provide: GetMyProfileUseCase, useValue: getMyProfile },
        {
          provide: UpdateMyPersonalInformationUseCase,
          useValue: updateMyPersonalInformation,
        },
        { provide: ChangeMyPasswordUseCase, useValue: changeMyPassword },
        {
          provide: UploadSignatureImageUseCase,
          useValue: uploadSignatureImage,
        },
      ],
    }).compile();

    controller = module.get<UsersController>(UsersController);
  });

  /** El id del usuario sale del JWT, nunca del body: nadie cambia la contraseña de otro. */
  it('delega el cambio de contraseña con el id del token', () => {
    const dto = {
      currentPassword: 'actual',
      newPassword: 'nuevaSegura1',
      confirmPassword: 'nuevaSegura1',
    };

    controller.updatePassword(user, dto);

    expect(changeMyPassword.execute).toHaveBeenCalledWith('user-1', dto);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('getMe delega en GetMyProfileUseCase con el CURP del JWT', () => {
    controller.getMe(user);

    expect(getMyProfile.execute).toHaveBeenCalledWith('PELJ850101HDFRNN08');
  });

  it('updatePersonalInformation delega en el caso de uso con el userId del JWT', () => {
    const dto = { phoneNumber: '5512345678' };
    controller.updatePersonalInformation(user, dto);

    expect(updateMyPersonalInformation.execute).toHaveBeenCalledWith(
      'user-1',
      dto,
    );
  });

  it('updateSignature delega en el caso de uso con el userId del JWT', async () => {
    const dto = { signatureImage: {} } as any;
    const files = { signatureImage: [{ originalname: 'firma.png' }] } as any;
    const uploadResult = {
      success: true,
      message: 'ok',
      data: { id: 'sig-1' },
    };
    uploadSignatureImage.execute.mockResolvedValue(uploadResult);

    const result = await controller.updateSignature(user, dto, files);

    expect(uploadSignatureImage.execute).toHaveBeenCalledWith(
      'user-1',
      dto,
      files,
    );
    expect(result).toBe(uploadResult);
  });

  it('checkTaxId delega en CheckTaxIdAvailabilityUseCase con el taxId del query param', () => {
    controller.checkTaxId('PELJ850101ABC');

    expect(checkTaxIdAvailability.execute).toHaveBeenCalledWith(
      'PELJ850101ABC',
    );
  });

  /** Alias obsoleto durante la transición: misma consulta con el parámetro anterior. */
  it('checkRfc (obsoleto) delega en el mismo caso de uso con el rfc del query param', () => {
    controller.checkRfc('PELJ850101ABC');

    expect(checkTaxIdAvailability.execute).toHaveBeenCalledWith(
      'PELJ850101ABC',
    );
  });
});
