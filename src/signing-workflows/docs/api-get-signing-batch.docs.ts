import { applyDecorators } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';

import { UnauthorizedResponse } from 'src/interfaces/api-response.dto';
import { NotImplementedResponse } from './not-implemented-response.dto';

/**
 * `GET /api/v1/signing-batches/:batchId` — estado y resultados de un lote. Provisional: la ruta
 * existe, pero hasta que se implemente su caso de uso responde siempre `501 Not Implemented`.
 */
export function ApiGetSigningBatch() {
  return applyDecorators(
    ApiOperation({
      summary:
        'Consultar el estado y los resultados de un lote (aún no implementado)',
      description:
        'Ruta provisional: todavía no consulta ningún lote. Con una sesión válida responde ' +
        'siempre `501 Not Implemented`, exista o no el lote pedido.',
    }),
    ApiParam({
      name: 'batchId',
      description: 'UUID del lote de firma',
      format: 'uuid',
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
