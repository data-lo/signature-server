import { applyDecorators } from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';

import { UnauthorizedResponse } from 'src/interfaces/api-response.dto';
import { NotImplementedResponse } from './not-implemented-response.dto';

/**
 * `POST /api/v1/signing-batches` — solicitud de firma por lotes. Provisional: la ruta existe,
 * pero hasta que se implemente su caso de uso responde siempre `501 Not Implemented`.
 */
export function ApiCreateSigningBatch() {
  return applyDecorators(
    ApiOperation({
      summary: 'Solicitar una firma por lotes (aún no implementado)',
      description:
        'Ruta provisional: todavía no crea ningún lote ni procesa firmas. Con una sesión ' +
        'válida responde siempre `501 Not Implemented`; el cuerpo de la solicitud se ' +
        'definirá junto con su caso de uso.',
    }),
    ApiResponse({
      status: 501,
      description: 'La firma por lotes aún no está implementada.',
      type: NotImplementedResponse,
    }),
    ApiResponse({
      status: 401,
      description:
        'Token de autenticación inválido, expirado o no proporcionado',
      type: UnauthorizedResponse,
    }),
  );
}
