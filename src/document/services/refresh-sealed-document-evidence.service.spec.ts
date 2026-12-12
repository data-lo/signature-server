import { createHash } from 'crypto';

import { BUCKET_TYPES_ENUM } from 'src/common/minio/enums/bucket-types.enum';

import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import { FINAL_DOCUMENT_DIGEST_SOURCE_ENUM } from '../enum/final-document-digest-source.enum';
import {
  SealedEvidencePdfUpdateException,
  SignedPdfIntegrityException,
  VerificationRecordDigestException,
} from '../seal/exceptions/seal.exceptions';
import { RefreshSealedDocumentEvidenceService } from './refresh-sealed-document-evidence.service';

const SIGNED_PDF = Buffer.from('%PDF-1.7 firmado');
const SIGNED_HASH = createHash('sha256').update(SIGNED_PDF).digest('hex');
const SEAL = { id: 'seal-1', documentId: 'doc-1' };
/** PDF final con la hoja de sellos que publicó un intento anterior de la fase. */
const PUBLISHED_FINAL_PDF = Buffer.from('%PDF-1.7 firmado + hoja de sellos');
const PUBLISHED_FINAL_DIGEST = createHash('sha256')
  .update(PUBLISHED_FINAL_PDF)
  .digest('hex');

describe('RefreshSealedDocumentEvidenceService', () => {
  let documentService: {
    findOne: jest.Mock;
    attachSignaturesSheet: jest.Mock;
    persistFinalDocumentDigest: jest.Mock;
    hasFinalDocumentDigest: jest.Mock;
  };
  const FINAL_DIGEST = 'f'.repeat(64);
  let collaboratorRepository: { find: jest.Mock };
  let minioService: { getFileInBytesFormat: jest.Mock };
  let processor: { useEvidenceRefresher: jest.Mock };
  let recordDigest: { execute: jest.Mock };
  let service: RefreshSealedDocumentEvidenceService;
  const signers = [
    { id: 'c-1', invitedEmail: 'a@correo.example' },
    { id: 'c-2', invitedEmail: 'b@correo.example' },
  ];
  // Recién cerrado: con sellado, el cierre no registra huella (`final_document_digest` en null).
  const document = {
    id: 'doc-1',
    objectKey: 'doc-1.pdf',
    signedHash: SIGNED_HASH,
    finalDocumentDigest: null as string | null,
  };

  beforeEach(() => {
    documentService = {
      findOne: jest.fn().mockResolvedValue({ ...document }),
      attachSignaturesSheet: jest.fn().mockResolvedValue(FINAL_DIGEST),
      persistFinalDocumentDigest: jest.fn().mockResolvedValue(undefined),
      hasFinalDocumentDigest: jest.fn().mockResolvedValue(false),
    };
    collaboratorRepository = { find: jest.fn().mockResolvedValue(signers) };
    // Cada bucket con su objeto: el firmado (sin hoja) y lo publicado en finalizados.
    minioService = {
      getFileInBytesFormat: jest.fn(async (_key: string, bucket: string) =>
        bucket === BUCKET_TYPES_ENUM.SIGNED_DOCUMENTS
          ? SIGNED_PDF
          : PUBLISHED_FINAL_PDF,
      ),
    };
    processor = { useEvidenceRefresher: jest.fn() };
    recordDigest = { execute: jest.fn().mockResolvedValue('a'.repeat(64)) };
    service = new RefreshSealedDocumentEvidenceService(
      documentService as never,
      collaboratorRepository as never,
      minioService as never,
      {
        generateFileHash: async (b: Buffer) =>
          createHash('sha256').update(b).digest('hex'),
      } as never,
      processor as never,
      recordDigest as never,
    );
  });

  it('se registra en el procesador al arrancar', () => {
    service.onModuleInit();

    expect(processor.useEvidenceRefresher).toHaveBeenCalledWith(service);
  });

  it('arma la hoja con la constancia sobre el PDF firmado, sin la hoja anterior', async () => {
    await service.refresh('doc-1', SEAL as never);

    expect(minioService.getFileInBytesFormat).toHaveBeenCalledWith(
      'doc-1.pdf',
      BUCKET_TYPES_ENUM.SIGNED_DOCUMENTS,
    );
    expect(collaboratorRepository.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          documentId: 'doc-1',
          colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
        },
      }),
    );
    expect(documentService.attachSignaturesSheet).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'doc-1', signedHash: SIGNED_HASH }),
      signers,
      SIGNED_PDF,
      expect.any(String),
      SEAL,
    );
  });

  it('guarda el SHA-256 del PDF final que devolvió la publicación de la hoja', async () => {
    await service.refresh('doc-1', SEAL as never);

    expect(documentService.persistFinalDocumentDigest).toHaveBeenCalledWith(
      'doc-1',
      FINAL_DIGEST,
    );
  });

  it('orden: PDF final → su digest → digest del XML', async () => {
    await service.refresh('doc-1', SEAL as never);

    const order = [
      documentService.attachSignaturesSheet.mock.invocationCallOrder[0],
      documentService.persistFinalDocumentDigest.mock.invocationCallOrder[0],
      recordDigest.execute.mock.invocationCallOrder[0],
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('si no se puede guardar el digest del PDF final, falla la fase y no calcula el del XML', async () => {
    documentService.persistFinalDocumentDigest.mockRejectedValue(
      new Error('db caída'),
    );

    await expect(service.refresh('doc-1', SEAL as never)).rejects.toThrow(
      SealedEvidencePdfUpdateException,
    );
    expect(recordDigest.execute).not.toHaveBeenCalled();
  });

  it('guarda el digest del XML de auditoría después de publicar el PDF final', async () => {
    await service.refresh('doc-1', SEAL as never);

    // PDF recién publicado: el XML se arma de nuevo aunque hubiera uno guardado.
    expect(recordDigest.execute).toHaveBeenCalledWith('doc-1', SEAL, {
      rebuild: true,
    });
    expect(
      documentService.attachSignaturesSheet.mock.invocationCallOrder[0],
    ).toBeLessThan(recordDigest.execute.mock.invocationCallOrder[0]);
  });

  it('no calcula el digest si el PDF final no se pudo publicar', async () => {
    documentService.attachSignaturesSheet.mockRejectedValue(new Error('x'));

    await expect(service.refresh('doc-1', SEAL as never)).rejects.toThrow(
      SealedEvidencePdfUpdateException,
    );
    expect(documentService.persistFinalDocumentDigest).not.toHaveBeenCalled();
    expect(recordDigest.execute).not.toHaveBeenCalled();
  });

  it('propaga el fallo del digest para que la fase se repita', async () => {
    recordDigest.execute.mockRejectedValue(
      new VerificationRecordDigestException(),
    );

    await expect(service.refresh('doc-1', SEAL as never)).rejects.toThrow(
      VerificationRecordDigestException,
    );
  });

  it('repetirlo parte siempre del mismo PDF base: no acumula hojas', async () => {
    await service.refresh('doc-1', SEAL as never);
    await service.refresh('doc-1', SEAL as never);

    const bases = documentService.attachSignaturesSheet.mock.calls.map(
      (call) => call[2],
    );
    expect(bases).toEqual([SIGNED_PDF, SIGNED_PDF]);
  });

  it('no anexa nada si el PDF firmado ya no tiene el signedHash del documento', async () => {
    minioService.getFileInBytesFormat.mockResolvedValue(
      Buffer.from('otro pdf'),
    );

    await expect(
      service.refresh('doc-1', SEAL as never),
    ).rejects.toBeInstanceOf(SignedPdfIntegrityException);
    expect(documentService.attachSignaturesSheet).not.toHaveBeenCalled();
  });

  it('MinIO caído al leer el PDF firmado es un fallo reintentable del PDF', async () => {
    minioService.getFileInBytesFormat.mockRejectedValue(
      new Error('minio caído'),
    );

    await expect(
      service.refresh('doc-1', SEAL as never),
    ).rejects.toBeInstanceOf(SealedEvidencePdfUpdateException);
  });

  it('un fallo al generar o publicar la hoja es un fallo reintentable del PDF', async () => {
    documentService.attachSignaturesSheet.mockRejectedValue(
      new Error('Error cargano PDF/A en minio'),
    );

    await expect(
      service.refresh('doc-1', SEAL as never),
    ).rejects.toBeInstanceOf(SealedEvidencePdfUpdateException);
  });

  /**
   * Criterio 5: un intento anterior publicó el PDF final y registró su huella, y falló después (en
   * el XML). Repetir no genera otro PDF —la hoja no es byte a byte reproducible y el publicado
   * quedaría con una huella que ya no le corresponde— y reutiliza el XML guardado.
   */
  describe('reintento después de publicar el PDF final', () => {
    beforeEach(() => {
      documentService.findOne.mockResolvedValue({
        ...document,
        finalDocumentDigest: PUBLISHED_FINAL_DIGEST,
      });
      documentService.hasFinalDocumentDigest.mockResolvedValue(true);
    });

    it('reutiliza el PDF final ya registrado y no vuelve a anexar la hoja', async () => {
      await service.refresh('doc-1', SEAL as never);

      expect(documentService.hasFinalDocumentDigest).toHaveBeenCalledWith(
        'doc-1',
        PUBLISHED_FINAL_DIGEST,
        FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.EVIDENCE_UPDATED,
      );
      expect(documentService.attachSignaturesSheet).not.toHaveBeenCalled();
      expect(documentService.persistFinalDocumentDigest).not.toHaveBeenCalled();
      expect(recordDigest.execute).toHaveBeenCalledWith('doc-1', SEAL, {
        rebuild: false,
      });
    });

    it('si lo publicado ya no coincide con su huella, vuelve a publicar y rehace el XML', async () => {
      minioService.getFileInBytesFormat.mockImplementation(
        async (_key: string, bucket: string) =>
          bucket === BUCKET_TYPES_ENUM.SIGNED_DOCUMENTS
            ? SIGNED_PDF
            : Buffer.from('otro objeto'),
      );

      await service.refresh('doc-1', SEAL as never);

      expect(documentService.attachSignaturesSheet).toHaveBeenCalledTimes(1);
      expect(recordDigest.execute).toHaveBeenCalledWith('doc-1', SEAL, {
        rebuild: true,
      });
    });

    /**
     * Documento cerrado antes de este cambio: su versión del cierre tiene huella vigente, pero
     * registrada como `DOCUMENT_CLOSED`. Debe recibir la hoja de sellos, no quedarse con la del cierre.
     */
    it('una huella del cierre (no de esta fase) no cuenta como PDF final publicado', async () => {
      documentService.hasFinalDocumentDigest.mockResolvedValue(false);

      await service.refresh('doc-1', SEAL as never);

      expect(documentService.attachSignaturesSheet).toHaveBeenCalledTimes(1);
      expect(documentService.persistFinalDocumentDigest).toHaveBeenCalledWith(
        'doc-1',
        FINAL_DIGEST,
      );
    });

    it('MinIO caído al leer lo publicado es un fallo reintentable, sin publicar nada', async () => {
      minioService.getFileInBytesFormat.mockRejectedValue(
        new Error('minio caído'),
      );

      await expect(
        service.refresh('doc-1', SEAL as never),
      ).rejects.toBeInstanceOf(SealedEvidencePdfUpdateException);
      expect(documentService.attachSignaturesSheet).not.toHaveBeenCalled();
      expect(recordDigest.execute).not.toHaveBeenCalled();
    });
  });

  it('recién cerrado (sin huella vigente) no consulta lo publicado: publica directamente', async () => {
    await service.refresh('doc-1', SEAL as never);

    expect(minioService.getFileInBytesFormat).not.toHaveBeenCalledWith(
      'doc-1.pdf',
      BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
    );
    expect(documentService.hasFinalDocumentDigest).not.toHaveBeenCalled();
  });
});
