import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { In } from 'typeorm';

import { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { DocumentEntity } from '../../entities/document.entity';
import { DocumentReadAccessService } from '../../services/document-read-access.service';
import {
  MAX_SIGNATURE_BATCH_DOCUMENTS,
  SIGNATURE_BATCH_SELECTION_UNAVAILABLE_MESSAGE,
  SignatureBatchDocumentSelectionService,
} from './signature-batch-document-selection.service';

const DOC_A = '2be3b9d7-4c5d-4e6f-8a9b-0c1d2e3f4a5b';
const DOC_B = '7f9e1c2d-3b4a-4c5d-9e8f-1a2b3c4d5e6f';
const MISSING = '00000000-0000-4000-8000-000000000000';

const authorization = { userId: 'user-1' } as AuthorizationContext;

/**
 * Historia "Preparación del modelo de datos para la firma masiva", criterio 8: una selección con
 * un documento inexistente se rechaza, y el rechazo no distingue "no existe" de "no lo puedes
 * ver".
 */
describe('SignatureBatchDocumentSelectionService', () => {
  let documentRepository: { find: jest.Mock };
  let readAccess: { assertCanRead: jest.Mock };
  let service: SignatureBatchDocumentSelectionService;

  const document = (id: string) => ({ id }) as DocumentEntity;

  beforeEach(() => {
    documentRepository = { find: jest.fn() };
    readAccess = { assertCanRead: jest.fn().mockResolvedValue(undefined) };
    service = new SignatureBatchDocumentSelectionService(
      documentRepository as never,
      readAccess as unknown as DocumentReadAccessService,
    );
  });

  it('devuelve los documentos en el orden pedido cuando todos existen y son visibles', async () => {
    documentRepository.find.mockResolvedValue([
      document(DOC_B),
      document(DOC_A),
    ]);

    const result = await service.validate([DOC_A, DOC_B], authorization);

    expect(result.map(({ id }) => id)).toEqual([DOC_A, DOC_B]);
    expect(documentRepository.find).toHaveBeenCalledWith({
      where: { id: In([DOC_A, DOC_B]) },
      relations: { collaborators: { account: true } },
    });
    expect(readAccess.assertCanRead).toHaveBeenCalledTimes(2);
    expect(readAccess.assertCanRead).toHaveBeenCalledWith({
      document: expect.objectContaining({ id: DOC_A }),
      authorization,
    });
  });

  it('acepta UUID en mayúsculas: Postgres los devuelve en minúsculas', async () => {
    documentRepository.find.mockResolvedValue([document(DOC_A)]);

    const result = await service.validate([DOC_A.toUpperCase()], authorization);

    expect(result).toEqual([document(DOC_A)]);
  });

  /**
   * Las dos causas responden exactamente igual —misma excepción, mismo mensaje, sin ids—: lo
   * contrario permitiría usar la firma masiva para averiguar qué documentos existen.
   */
  describe('sin revelar documentos inaccesibles', () => {
    const rejectionOf = async (promise: Promise<unknown>) => {
      const error = await promise.then(
        () => null,
        (rejection: unknown) => rejection,
      );
      expect(error).toBeInstanceOf(NotFoundException);
      return (error as NotFoundException).getResponse();
    };

    it('rechaza la solicitud entera si un id no existe', async () => {
      documentRepository.find.mockResolvedValue([document(DOC_A)]);

      const response = await rejectionOf(
        service.validate([DOC_A, MISSING], authorization),
      );

      expect(JSON.stringify(response)).toContain(
        SIGNATURE_BATCH_SELECTION_UNAVAILABLE_MESSAGE,
      );
      expect(JSON.stringify(response)).not.toContain(MISSING);
      expect(readAccess.assertCanRead).not.toHaveBeenCalled();
    });

    it('rechaza con la misma respuesta si un documento existe pero no es visible', async () => {
      documentRepository.find.mockResolvedValue([
        document(DOC_A),
        document(DOC_B),
      ]);
      readAccess.assertCanRead
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new ForbiddenException(
            'No tienes permiso para consultar este documento',
          ),
        );
      const forbidden = await rejectionOf(
        service.validate([DOC_A, DOC_B], authorization),
      );

      documentRepository.find.mockResolvedValue([document(DOC_A)]);
      const missing = await rejectionOf(
        service.validate([DOC_A, MISSING], authorization),
      );

      expect(forbidden).toEqual(missing);
      expect(JSON.stringify(forbidden)).not.toContain(DOC_B);
    });

    it('no convierte en 404 un error que no es de acceso', async () => {
      documentRepository.find.mockResolvedValue([document(DOC_A)]);
      readAccess.assertCanRead.mockRejectedValue(new Error('Redis caído'));

      await expect(service.validate([DOC_A], authorization)).rejects.toThrow(
        'Redis caído',
      );
    });
  });

  describe('errores de forma de la solicitud (400, antes de consultar la base)', () => {
    it.each([
      ['vacía', []],
      [
        'con más documentos de los permitidos',
        Array.from(
          { length: MAX_SIGNATURE_BATCH_DOCUMENTS + 1 },
          (_, index) =>
            `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        ),
      ],
      ['con un id que no es UUID', [DOC_A, 'doc-1']],
      ['con un documento repetido', [DOC_A, DOC_A]],
      [
        'con un documento repetido en otro formato',
        [DOC_A, DOC_A.toUpperCase()],
      ],
    ])('rechaza la selección %s', async (_case, documentIds) => {
      await expect(
        service.validate(documentIds, authorization),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(documentRepository.find).not.toHaveBeenCalled();
    });
  });
});
