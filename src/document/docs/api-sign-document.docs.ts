import { applyDecorators } from '@nestjs/common';
import {
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiResponse,
} from '@nestjs/swagger';
import { SignDocumentDto } from '../dto/sign-document.dto';
import {
  BadRequestResponse,
  NotFoundResponse,
} from 'src/interfaces/api-response.dto';

/**
 * `POST /signing-workflows/:workflowId/sign` — firma del documento en el turno del firmante.
 *
 * `ApiConsumes`/`ApiBody` describen el multipart de la e.firma (.key/.cer); el
 * `FileFieldsInterceptor` que lo procesa se queda en el controlador, porque es comportamiento.
 */
export function ApiSignDocument() {
  return applyDecorators(
    ApiOperation({
      summary:
        'Firmar el flujo de firma del documento (solo si es tu turno como firmante). La geolocalización es ' +
        'obligatoria. Para firma electrónica avanzada (FIEL) requiere además .key/.cer y ' +
        'contraseña como multipart/form-data.',
    }),
    ApiParam({
      name: 'workflowId',
      description: 'UUID del flujo de firma (es el id del documento)',
      format: 'uuid',
    }),
    ApiConsumes('multipart/form-data'),
    ApiBody({ type: SignDocumentDto, required: true }),
    ApiResponse({
      status: 200,
      description:
        'Firma registrada correctamente. `data.documentCompleted` distingue los dos desenlaces: ' +
        '`true` si esta firma era la última que faltaba y el documento quedó completo, `false` ' +
        'si todavía quedan firmantes pendientes.',
    }),
    ApiResponse({
      status: 400,
      description:
        'Falta la geolocalización (obligatoria para firmar), el documento no se encuentra en ' +
        'estatus PENDING, ya respondiste, o faltan/son inválidos los archivos .key/.cer ' +
        'requeridos para firma FIEL',
      type: BadRequestResponse,
    }),
    ApiResponse({
      status: 401,
      description:
        'Token de autenticación inválido, expirado o no proporcionado',
    }),
    ApiResponse({
      status: 403,
      description: 'No eres firmante de este documento o no es tu turno',
    }),
    ApiResponse({
      status: 404,
      description: 'Documento no encontrado',
      type: NotFoundResponse,
    }),
    ApiResponse({
      status: 422,
      description:
        'La e.firma no pudo validarse: contraseña incorrecta, certificado inválido/expirado, o la ' +
        'llave privada no corresponde al certificado',
    }),
  );
}
