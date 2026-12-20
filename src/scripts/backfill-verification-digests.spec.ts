import { createHash } from 'crypto';

import { BUCKET_TYPES_ENUM } from '../common/minio/enums/bucket-types.enum';
import { FINAL_DOCUMENT_DIGEST_SOURCE_ENUM } from '../document/enum/final-document-digest-source.enum';
import {
  backfillVerificationDigests,
  parseDigestBackfillArgs,
  type DigestBackfillDependencies,
  WITHOUT_UNFINISHED_SEALING_JOB,
} from './backfill-verification-digests';

const FINAL_PDF = Buffer.from('%PDF-1.7 final con hoja');
const FINAL_DIGEST = createHash('sha256').update(FINAL_PDF).digest('hex');

function dependencies(
  finalDocuments: { id: string; object_key: string }[],
  auditXmls: { document_id: string; seal_id: string }[],
) {
  const seal = { id: 'seal-1' };
  const query = jest
    .fn()
    .mockResolvedValueOnce(finalDocuments)
    .mockResolvedValueOnce(auditXmls);
  const deps = {
    dataSource: {
      query,
      getRepository: () => ({
        findOneByOrFail: jest.fn().mockResolvedValue(seal),
      }),
    },
    minio: { getFileInBytesFormat: jest.fn().mockResolvedValue(FINAL_PDF) },
    documents: { persistFinalDocumentDigest: jest.fn() },
    recordVerificationRecordDigest: { execute: jest.fn() },
    logger: { log: jest.fn(), warn: jest.fn() },
  };
  return { deps, seal, query };
}

describe('backfillVerificationDigests', () => {
  it('guarda el SHA-256 del objeto de finalized_documents como BACKFILL y luego la huella del XML', async () => {
    const { deps, seal } = dependencies(
      [{ id: 'doc-1', object_key: 'doc-1.pdf' }],
      [{ document_id: 'doc-2', seal_id: 'seal-1' }],
    );

    const summary = await backfillVerificationDigests(
      deps as unknown as DigestBackfillDependencies,
      { dryRun: false, limit: 500 },
    );

    expect(deps.minio.getFileInBytesFormat).toHaveBeenCalledWith(
      'doc-1.pdf',
      BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
    );
    expect(deps.documents.persistFinalDocumentDigest).toHaveBeenCalledWith(
      'doc-1',
      FINAL_DIGEST,
      FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.BACKFILL,
    );
    expect(deps.recordVerificationRecordDigest.execute).toHaveBeenCalledWith(
      'doc-2',
      seal,
    );
    expect(summary.counts.FINAL_DOCUMENT.RECORDED).toBe(1);
    expect(summary.counts.AUDIT_XML.RECORDED).toBe(1);
  });

  /**
   * Historia "Registrar evidencia para Verify al completar la certificación": el backfill nunca
   * registra un documento en certificación. Mientras está pendiente o falló, lo publicado es el PDF
   * firmado sin hoja de sellos, y Verify no debe reconocerlo.
   */
  it('candidatos: sólo documentos certificados (o sin sellado), nunca en certificación', async () => {
    const { deps, query } = dependencies([], []);

    await backfillVerificationDigests(
      deps as unknown as DigestBackfillDependencies,
      { dryRun: true, limit: 50 },
    );

    const [pdfSql, pdfParams] = query.mock.calls[0];
    expect(pdfSql).toContain(
      "d.status IN ('COMPLETED', 'CANCELLATION_PENDING')",
    );
    expect(pdfSql).not.toContain('CERTIFICATION_PENDING');
    expect(pdfSql).not.toContain('CERTIFICATION_FAILED');
    expect(pdfSql).toContain('d.final_document_digest IS NULL');
    expect(pdfSql).toContain(WITHOUT_UNFINISHED_SEALING_JOB);
    expect(pdfParams).toEqual([50]);
    const [xmlSql] = query.mock.calls[1];
    expect(xmlSql).toContain(
      "d.status IN ('COMPLETED', 'CANCELLATION_PENDING')",
    );
    expect(xmlSql).not.toContain('CERTIFICATION_PENDING');
    expect(xmlSql).toContain('s.verification_record_digest IS NULL');
    expect(xmlSql).toContain('d.sealing_pending_at IS NULL');
    expect(xmlSql).toContain(WITHOUT_UNFINISHED_SEALING_JOB);
    expect(WITHOUT_UNFINISHED_SEALING_JOB).toContain("j.status <> 'COMPLETED'");
  });

  it('con --dry-run no escribe nada', async () => {
    const { deps } = dependencies(
      [{ id: 'doc-1', object_key: 'doc-1.pdf' }],
      [{ document_id: 'doc-2', seal_id: 'seal-1' }],
    );

    const summary = await backfillVerificationDigests(
      deps as unknown as DigestBackfillDependencies,
      { dryRun: true, limit: 500 },
    );

    expect(deps.documents.persistFinalDocumentDigest).not.toHaveBeenCalled();
    expect(deps.recordVerificationRecordDigest.execute).not.toHaveBeenCalled();
    expect(summary.counts.FINAL_DOCUMENT.WOULD_RECORD).toBe(1);
    expect(summary.counts.AUDIT_XML.WOULD_RECORD).toBe(1);
  });

  it('un documento sin PDF final en MinIO falla solo y la corrida sigue', async () => {
    const { deps } = dependencies(
      [
        { id: 'doc-1', object_key: 'doc-1.pdf' },
        { id: 'doc-2', object_key: 'doc-2.pdf' },
      ],
      [],
    );
    deps.minio.getFileInBytesFormat
      .mockRejectedValueOnce(new Error('NoSuchKey doc-1.pdf'))
      .mockResolvedValueOnce(FINAL_PDF);

    const summary = await backfillVerificationDigests(
      deps as unknown as DigestBackfillDependencies,
      { dryRun: false, limit: 500 },
    );

    expect(summary.documents).toEqual([
      {
        documentId: 'doc-1',
        kind: 'FINAL_DOCUMENT',
        outcome: 'FAILED',
        reason: 'FINAL_DOCUMENT_UNAVAILABLE',
      },
      { documentId: 'doc-2', kind: 'FINAL_DOCUMENT', outcome: 'RECORDED' },
    ]);
    // Ni la llave del objeto ni el mensaje de MinIO en el log.
    expect(JSON.stringify(deps.logger.warn.mock.calls)).not.toContain(
      'doc-1.pdf',
    );
  });

  it('un XML que no se puede armar falla con sólo el nombre del error', async () => {
    const { deps } = dependencies(
      [],
      [{ document_id: 'doc-2', seal_id: 'seal-1' }],
    );
    deps.recordVerificationRecordDigest.execute.mockRejectedValue(
      new TypeError('CURP AAAA000000HDFXXX00'),
    );

    const summary = await backfillVerificationDigests(
      deps as unknown as DigestBackfillDependencies,
      { dryRun: false, limit: 500 },
    );

    expect(summary.documents[0]).toEqual({
      documentId: 'doc-2',
      kind: 'AUDIT_XML',
      outcome: 'FAILED',
      reason: 'TypeError',
    });
    expect(JSON.stringify(deps.logger.warn.mock.calls)).not.toContain('CURP');
  });
});

describe('parseDigestBackfillArgs', () => {
  it('lee --dry-run y --limit', () => {
    expect(parseDigestBackfillArgs(['--dry-run', '--limit=20'])).toEqual({
      dryRun: true,
      limit: 20,
    });
    expect(parseDigestBackfillArgs([])).toEqual({ dryRun: false, limit: 500 });
  });

  it.each([['--limit=0'], ['--limit=x'], ['--otro']])('rechaza %s', (arg) => {
    expect(() => parseDigestBackfillArgs([arg])).toThrow();
  });
});
