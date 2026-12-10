// NestJS core
import {
  Body,
  Controller,
  Get,
  Put,
  Query,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';

// Swagger
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

// Auth
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { SkipJwtAuth } from 'src/auth/decorators/skip-jwt-auth.decorator';
import { JwtPayload } from 'src/auth/interfaces/jwt-payload.interface';
import { MAX_UPLOAD_SAFETY_NET_BYTES } from 'src/common/constants/file-upload.constants';

// Use cases
import { UploadSignatureImageUseCase } from 'src/signature/applications/upload-signature-image.use-case';
import { CheckTaxIdAvailabilityUseCase } from './applications/check-tax-id-availability.use-case';
import { GetMyProfileUseCase } from './applications/get-my-profile.use-case';
import { UpdateMyPersonalInformationUseCase } from './applications/update-my-personal-information.use-case';
import { ChangeMyPasswordUseCase } from './applications/change-my-password.use-case';

// DTOs
import { UpdatePersonalInformationDto } from './dto/update-personal-information.dto';
import { ChangeMyPasswordDto } from './dto/change-my-password.dto';
import { CreateSignatureDto } from 'src/signature/dto/create-signature.dto';

// Docs
import {
  ApiCheckRfcAvailabilityDeprecated,
  ApiCheckTaxIdAvailability,
} from './docs/api-check-tax-id-availability.docs';
import { ApiGetMyProfile } from './docs/api-get-my-profile.docs';
import { ApiUpdateMyPersonalInformation } from './docs/api-update-my-personal-information.docs';
import { ApiChangeMyPassword } from './docs/api-change-my-password.docs';
import { ApiRegisterMySignature } from './docs/api-register-my-signature.docs';

@ApiTags('Users')
@ApiBearerAuth('access-token')
@Controller('users')
export class UsersController {
  constructor(
    private readonly checkTaxIdAvailability: CheckTaxIdAvailabilityUseCase,
    private readonly getMyProfile: GetMyProfileUseCase,
    private readonly updateMyPersonalInformation: UpdateMyPersonalInformationUseCase,
    private readonly changeMyPassword: ChangeMyPasswordUseCase,
    private readonly uploadSignatureImage: UploadSignatureImageUseCase,
  ) {}

  @Get('check-tax-id')
  @SkipJwtAuth()
  @ApiCheckTaxIdAvailability()
  checkTaxId(@Query('taxId') taxId: string) {
    return this.checkTaxIdAvailability.execute(taxId);
  }

  /** Alias obsoleto de `check-tax-id` para clientes anteriores; se retirará. */
  @Get('check-rfc')
  @SkipJwtAuth()
  @ApiCheckRfcAvailabilityDeprecated()
  checkRfc(@Query('rfc') rfc: string) {
    return this.checkTaxIdAvailability.execute(rfc);
  }

  @Get('me')
  @ApiGetMyProfile()
  getMe(@CurrentUser() user: JwtPayload) {
    return this.getMyProfile.execute(user.nationalId);
  }

  @Put('me/personal-information')
  @ApiUpdateMyPersonalInformation()
  updatePersonalInformation(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdatePersonalInformationDto,
  ) {
    return this.updateMyPersonalInformation.execute(user.sub, dto);
  }

  @Put('me/password')
  @ApiChangeMyPassword()
  updatePassword(
    @CurrentUser() user: JwtPayload,
    @Body() dto: ChangeMyPasswordDto,
  ) {
    return this.changeMyPassword.execute(user.sub, dto);
  }

  /**
   * El caso de uso valida el estado de la credencial, delega el manejo de archivos en
   * `SignatureService` y deja al usuario en CONFIGURED. Ese cambio de estado ya invalida el
   * snapshot de perfil en Redis, así que acá no hace falta refrescar el cache.
   */
  @Put('me/signature')
  @ApiRegisterMySignature()
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'signatureImage', maxCount: 1 },
        { name: 'officialFile', maxCount: 1 },
      ],
      { limits: { fileSize: MAX_UPLOAD_SAFETY_NET_BYTES } },
    ),
  )
  updateSignature(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateSignatureDto,
    @UploadedFiles()
    files: {
      signatureImage?: Express.Multer.File[];
      officialFile?: Express.Multer.File[];
    },
  ) {
    return this.uploadSignatureImage.execute(user.sub, dto, files);
  }
}
