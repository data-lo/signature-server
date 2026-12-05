import { applyDecorators } from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';
import { RegisterResponse } from '../interfaces/response/auth-response';
import {
  BadRequestResponse,
  ConflictResponse,
} from 'src/interfaces/api-response.dto';

/** `POST /auth/register` — pre-registro público de usuario. */
export function ApiRegister() {
  return applyDecorators(
    ApiOperation({
      summary: 'Registro público de usuario (self-service)',
      description:
        'Exige `acceptedTerms: true`. El servidor registra en el usuario la fecha de aceptación (`terms_accepted_at`) y la versión vigente de los términos (`terms_version`, configurada con `TERMS_VERSION`); el cliente no las envía y, si lo hace, se descartan.',
    }),
    ApiResponse({ status: 201, type: RegisterResponse }),
    ApiResponse({
      status: 400,
      type: BadRequestResponse,
      description:
        'Datos inválidos, contraseña que no cumple la política, CAPTCHA inválido o términos no aceptados.',
    }),
    ApiResponse({ status: 409, type: ConflictResponse }),
    ApiResponse({
      status: 503,
      description:
        'El servidor no puede registrar la aceptación (falta `TERMS_VERSION`) o verificar el CAPTCHA.',
    }),
  );
}
