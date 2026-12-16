import { Controller, Get, NotImplementedException, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { ApiCreateSigningBatch } from './docs/api-create-signing-batch.docs';
import { ApiGetSigningBatch } from './docs/api-get-signing-batch.docs';
import { SIGNING_BATCHES_NOT_IMPLEMENTED_MESSAGE } from './docs/not-implemented-response.dto';

/**
 * Firma por lotes (`/signing-batches`).
 *
 * Provisional: expone las rutas para que el contrato quede publicado, pero todavía no tiene casos
 * de uso. Cada ruta responde `501 Not Implemented` de forma explícita, en vez de un 404 que haría
 * pensar que la ruta no existe o un 200 vacío que haría pensar que funcionó.
 *
 * Pasa por los guards globales como cualquier ruta del dashboard: sin sesión válida responde 401
 * antes de llegar aquí.
 */
@ApiTags('Signing Batches')
@ApiBearerAuth('access-token')
@Controller('signing-batches')
export class SigningBatchesController {
  /**
   * Solicita una firma por lotes. Aún no implementado.
   *
   * @returns Nunca: siempre lanza.
   *
   * @throws {NotImplementedException} (501) Siempre, mientras no exista el caso de uso.
   *
   * @example
   * ```ts
   * // POST /api/v1/signing-batches → 501 { statusCode: 501, message: 'La firma por lotes aún no está implementada.', error: 'Not Implemented' }
   * controller.create();
   * ```
   */
  @Post()
  @ApiCreateSigningBatch()
  create(): never {
    throw new NotImplementedException(SIGNING_BATCHES_NOT_IMPLEMENTED_MESSAGE);
  }

  /**
   * Consulta el estado y los resultados de un lote. Aún no implementado.
   *
   * El `batchId` de la ruta todavía no se lee ni se valida: está documentado en `ApiGetSigningBatch`.
   *
   * @returns Nunca: siempre lanza.
   *
   * @throws {NotImplementedException} (501) Siempre, exista o no el lote.
   *
   * @example
   * ```ts
   * // GET /api/v1/signing-batches/2be3b9d7-4c5d-4e6f-8a9b-0c1d2e3f4a5b → 501
   * controller.findOne();
   * ```
   */
  @Get(':batchId')
  @ApiGetSigningBatch()
  findOne(): never {
    throw new NotImplementedException(SIGNING_BATCHES_NOT_IMPLEMENTED_MESSAGE);
  }
}
