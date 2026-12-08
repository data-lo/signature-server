import { applyDecorators } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import {
  BadRequestResponse,
  NotFoundResponse,
} from 'src/interfaces/api-response.dto';

/** `POST /document/:id/archive` — archiva un documento firmado en la cuenta activa del usuario. */
export function ApiArchiveDocument() {
  return applyDecorators(
    ApiOperation({
      summary: 'Archivar un documento completado',
      description:
        'Oculta el documento del listado de la CUENTA ACTIVA (X-Account-Id) del usuario ' +
        'autenticado. No cambia el estatus del documento, no afecta a los demás participantes ' +
        'ni a las otras cuentas del mismo usuario donde el documento también sea visible. Es ' +
        'idempotente: archivar ' +
        'dos veces no falla ni duplica la preferencia, sólo actualiza la fecha. Requiere ' +
        'DOCUMENT.READ y se autoriza igual que el detalle: con DOCUMENT.READ_ORGANIZATION se ' +
        'archiva cualquier documento de la organización aunque no se haya creado; con ' +
        'DOCUMENT.READ_OWN, sólo los propios o donde se participa.',
    }),
    ApiParam({ name: 'id', description: 'UUID del documento', format: 'uuid' }),
    ApiResponse({
      status: 201,
      description: 'Documento archivado correctamente',
    }),
    ApiResponse({
      status: 400,
      description:
        'Al documento le falta alguna firma (no está en CERTIFICATION_PENDING, CERTIFICATION_FAILED ni COMPLETED)',
      type: BadRequestResponse,
    }),
    ApiResponse({
      status: 401,
      description:
        'Token de autenticación inválido, expirado o no proporcionado',
    }),
    ApiResponse({
      status: 403,
      description:
        'El rol de la cuenta activa no tiene DOCUMENT.READ, o ninguno de sus alcances cubre ' +
        'este documento',
    }),
    ApiResponse({
      status: 404,
      description: 'Documento no encontrado',
      type: NotFoundResponse,
    }),
  );
}
