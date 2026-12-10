import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  Equals,
  IsEmail,
  IsISO31661Alpha2,
  IsNotEmpty,
  IsOptional,
  IsString,
  ValidateIf,
} from 'class-validator';
import { IsPersonalIdentifierForCountry } from 'src/user/utils/personal-identifiers.util';
import { TERMS_NOT_ACCEPTED_MESSAGE } from '../terms-acceptance.service';
import { Match } from '../validators/match.decorator';

export class RegisterDto {
  @ApiProperty({ example: 'Juan', description: 'Nombre(s) del usuario' })
  @IsString()
  @IsNotEmpty()
  firstName: string;

  @ApiProperty({ example: 'Pérez López', description: 'Apellidos del usuario' })
  @IsString()
  @IsNotEmpty()
  lastName: string;

  @ApiProperty({
    example: 'juan.perez@empresa.com',
    description: 'Correo electrónico único del usuario',
  })
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @ApiProperty({
    example: 'PELJ850101HDFRNN08',
    description:
      'Identificador nacional del usuario en su país (country). En México, la CURP (18 caracteres).',
  })
  @IsString()
  @IsNotEmpty()
  @IsPersonalIdentifierForCountry('nationalId')
  nationalId: string;

  @ApiPropertyOptional({
    example: 'PELJ850101ABC',
    description:
      'Identificador fiscal del usuario en su país (country). En México, el RFC (12 o 13 caracteres). Obligatorio, salvo que un cliente anterior envíe el campo obsoleto rfc.',
  })
  @ValidateIf((dto: RegisterDto) => dto.rfc === undefined)
  @IsString()
  @IsNotEmpty()
  @IsPersonalIdentifierForCountry('taxId')
  taxId?: string;

  @ApiPropertyOptional({
    example: 'PELJ850101ABC',
    deprecated: true,
    description:
      'Obsoleto: usar taxId. Se acepta durante la transición para clientes anteriores; si llegan ambos, gana taxId.',
  })
  @ValidateIf(
    (dto: RegisterDto) => dto.taxId === undefined && dto.rfc !== undefined,
  )
  @IsString()
  @IsPersonalIdentifierForCountry('taxId')
  rfc?: string;

  @ApiPropertyOptional({
    example: 'MX',
    description:
      'País (ISO 3166-1 alfa-2) que emitió nationalId y taxId; decide cómo se validan. Por omisión, MX: CURP de 18 caracteres y RFC de 12 o 13. Para otros países se acepta cualquier identificador de 3 a 30 letras, números, espacios, puntos, guiones o diagonales.',
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsISO31661Alpha2({ message: 'country debe ser un código ISO 3166-1 alfa-2' })
  country?: string;

  @ApiProperty({
    example: 'mi gato duerme en la azotea',
    description:
      'Contraseña. Mínimo 12 caracteres. No puede ser una contraseña común ni fácil de adivinar (por ejemplo, una palabra frecuente con números o símbolos, una secuencia o un patrón del teclado). No se exigen mayúsculas ni símbolos: una frase larga es válida. Si no cumple, la API responde 400 con un mensaje genérico. La valida PasswordPolicyService.',
  })
  @IsString()
  password: string;

  @ApiProperty({
    example: 'mi gato duerme en la azotea',
    description: 'Confirmación de la contraseña',
  })
  @IsString()
  @Match('password', { message: 'Las contraseñas no coinciden' })
  confirmPassword: string;

  @ApiProperty({
    example: '0.mF3xk2...token-generado-por-el-widget',
    description:
      'Token de un solo uso que genera el widget de Cloudflare Turnstile en /signup. Se verifica contra Siteverify ANTES de crear o actualizar el pre-registro; si falta, expiró o ya se usó, el registro se rechaza y no se toca la base de datos.',
  })
  @IsString()
  @IsNotEmpty({ message: 'Completa el CAPTCHA para continuar' })
  turnstileToken: string;

  /**
   * Confirmación de que la persona aceptó los términos y condiciones. Es lo ÚNICO que manda el
   * cliente: la fecha (`terms_accepted_at`) y la versión (`terms_version`) las fija el servidor
   * (ver `TermsAcceptanceService`), y si el cuerpo trae esos campos el `ValidationPipe` global
   * (`whitelist: true`) los descarta.
   *
   * `@Equals(true)` y no `@IsBoolean()`: `false` es un booleano válido y aun así no es una
   * aceptación; tampoco lo son `"true"` ni `1`.
   */
  @ApiProperty({
    example: true,
    description:
      'Confirmación de aceptación de los términos y condiciones. Debe ser exactamente `true`; cualquier otro valor (o su ausencia) responde 400. La fecha y la versión aceptada las registra el servidor.',
  })
  @Equals(true, { message: TERMS_NOT_ACCEPTED_MESSAGE })
  acceptedTerms: boolean;
}
