import { ApiProperty } from '@nestjs/swagger';

/** Mensaje con el que responden las rutas de firma por lotes mientras no exista su caso de uso. */
export const SIGNING_BATCHES_NOT_IMPLEMENTED_MESSAGE =
  'La firma por lotes aún no está implementada.';

/**
 * Cuerpo de un `501 Not Implemented`: el que arma Nest para `NotImplementedException`, sin
 * filtro propio de por medio.
 */
export class NotImplementedResponse {
  @ApiProperty({ example: 501, description: 'Código de estado HTTP' })
  statusCode: number;

  @ApiProperty({
    example: SIGNING_BATCHES_NOT_IMPLEMENTED_MESSAGE,
    description: 'Mensaje de error',
  })
  message: string;

  @ApiProperty({
    example: 'Not Implemented',
    description: 'Tipo de error HTTP',
  })
  error: string;
}
