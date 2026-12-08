import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { GetDocumentsQueryDto } from '../dto/get-documents-query.dto';
import {
  DOCUMENT_STATUS_ENUM,
  isFullySignedDocumentStatus,
} from './document-status.enum';

describe('isFullySignedDocumentStatus', () => {
  it.each([
    [DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING, true],
    [DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED, true],
    [DOCUMENT_STATUS_ENUM.COMPLETED, true],
    [DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE, false],
    [DOCUMENT_STATUS_ENUM.CANCELLATION_PENDING, false],
    [DOCUMENT_STATUS_ENUM.CANCELLED, false],
    [undefined, false],
  ])('%s → %s', (status, expected) => {
    expect(isFullySignedDocumentStatus(status)).toBe(expected);
  });
});

describe('filtro statuses con el valor obsoleto SIGNED', () => {
  async function parse(statuses: string) {
    const dto = plainToInstance(GetDocumentsQueryDto, { statuses });
    return { dto, errors: await validate(dto) };
  }

  it('se expande a los tres estados con todas las firmas, sin duplicados', async () => {
    const { dto, errors } = await parse('SIGNED,COMPLETED,PENDING_SIGNATURE');

    expect(errors).toEqual([]);
    expect(dto.statuses).toEqual([
      DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
      DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED,
      DOCUMENT_STATUS_ENUM.COMPLETED,
      DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
    ]);
  });

  it('un estado desconocido sigue respondiendo error', async () => {
    const { errors } = await parse('FIRMADO');

    expect(errors).not.toEqual([]);
  });
});
