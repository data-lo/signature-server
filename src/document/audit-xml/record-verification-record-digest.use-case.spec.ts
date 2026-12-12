import { createHash } from 'crypto';

import { SealEntity } from '../seal/entities/seal.entity';
import {
  SealPersistenceException,
  VerificationRecordDigestException,
} from '../seal/exceptions/seal.exceptions';
import { IncompleteAuditEvidenceException } from './audit-xml.exceptions';
import { RecordVerificationRecordDigestUseCase } from './record-verification-record-digest.use-case';

const DOCUMENT_ID = 'doc-1';
const AUDIT_XML =
  '<?xml version="1.0" encoding="UTF-8"?>\n<documentAudit version="1" documentId="doc-1" />\n';
const EXPECTED_DIGEST = createHash('sha256')
  .update(AUDIT_XML, 'utf8')
  .digest('hex');

/**
 * Almacenamiento del XML en memoria, con la misma interfaz que `AuditRecordStorageService`.
 *
 * @returns El doble y el mapa con lo guardado.
 * @throws Nunca lanza.
 * @example
 * const { storage, stored } = inMemoryStorage();
 */
function inMemoryStorage() {
  const stored = new Map<string, Buffer>();
  const storage = {
    store: jest.fn(async (documentId: string, content: Buffer) => {
      stored.set(documentId, Buffer.from(content));
    }),
    find: jest.fn(async (documentId: string) => stored.get(documentId) ?? null),
  };
  return { storage, stored };
}

describe('RecordVerificationRecordDigestUseCase', () => {
  const seal = { id: 'seal-1', documentId: DOCUMENT_ID } as SealEntity;
  let auditXml: { build: jest.Mock };
  let sealDocument: { persistVerificationRecordDigest: jest.Mock };
  let storage: ReturnType<typeof inMemoryStorage>['storage'];
  let stored: Map<string, Buffer>;
  let useCase: RecordVerificationRecordDigestUseCase;

  beforeEach(() => {
    auditXml = { build: jest.fn().mockResolvedValue(AUDIT_XML) };
    sealDocument = {
      persistVerificationRecordDigest: jest.fn().mockResolvedValue(undefined),
    };
    ({ storage, stored } = inMemoryStorage());
    useCase = new RecordVerificationRecordDigestUseCase(
      auditXml as never,
      sealDocument as never,
      storage as never,
    );
  });

  it('arma el XML sin generatedAt, con la constancia recibida', async () => {
    await useCase.execute(DOCUMENT_ID, seal);

    expect(auditXml.build).toHaveBeenCalledWith(DOCUMENT_ID, { seal });
    const [, options] = auditXml.build.mock.calls[0];
    expect(options).not.toHaveProperty('generatedAt');
  });

  it('guarda el XML en MinIO y registra el SHA-256 de esos mismos bytes', async () => {
    const digest = await useCase.execute(DOCUMENT_ID, seal);

    expect(stored.get(DOCUMENT_ID)).toEqual(Buffer.from(AUDIT_XML, 'utf-8'));
    expect(digest).toBe(EXPECTED_DIGEST);
    expect(digest).toBe(
      createHash('sha256').update(stored.get(DOCUMENT_ID)!).digest('hex'),
    );
    expect(sealDocument.persistVerificationRecordDigest).toHaveBeenCalledWith(
      'seal-1',
      EXPECTED_DIGEST,
    );
  });

  it('guarda antes de registrar: nunca hay huella sin su archivo', async () => {
    await useCase.execute(DOCUMENT_ID, seal);

    expect(storage.store.mock.invocationCallOrder[0]).toBeLessThan(
      sealDocument.persistVerificationRecordDigest.mock.invocationCallOrder[0],
    );
  });

  /**
   * Criterio 5: un reintento tras guardar el XML y fallar al registrar la huella reutiliza el XML
   * guardado. Armarlo otra vez podría dar otros bytes (datos vivos) y la huella dejaría de
   * corresponder al archivo que ya se descarga.
   */
  it('en un reintento reutiliza el XML guardado en vez de armar otro', async () => {
    sealDocument.persistVerificationRecordDigest.mockRejectedValueOnce(
      new SealPersistenceException(),
    );
    await expect(useCase.execute(DOCUMENT_ID, seal)).rejects.toThrow(
      VerificationRecordDigestException,
    );
    // Entre intentos el perfil cambió: un armado nuevo daría otros bytes.
    auditXml.build.mockResolvedValue(AUDIT_XML.replace('doc-1', 'doc-X'));

    const digest = await useCase.execute(DOCUMENT_ID, seal);

    expect(auditXml.build).toHaveBeenCalledTimes(1);
    expect(storage.store).toHaveBeenCalledTimes(1);
    expect(digest).toBe(EXPECTED_DIGEST);
    expect(stored.get(DOCUMENT_ID)).toEqual(Buffer.from(AUDIT_XML, 'utf-8'));
  });

  it('con rebuild arma y guarda un XML nuevo aunque haya uno guardado', async () => {
    stored.set(DOCUMENT_ID, Buffer.from('<viejo />'));
    const nextXml = AUDIT_XML.replace('doc-1', 'doc-2');
    auditXml.build.mockResolvedValue(nextXml);

    const digest = await useCase.execute(DOCUMENT_ID, seal, { rebuild: true });

    expect(storage.find).not.toHaveBeenCalled();
    expect(stored.get(DOCUMENT_ID)).toEqual(Buffer.from(nextXml, 'utf-8'));
    expect(digest).toBe(
      createHash('sha256').update(nextXml, 'utf8').digest('hex'),
    );
  });

  it('repetirlo con el XML ya guardado registra la misma huella', async () => {
    const first = await useCase.execute(DOCUMENT_ID, seal);
    const second = await useCase.execute(DOCUMENT_ID, seal);

    expect(second).toBe(first);
    expect(
      sealDocument.persistVerificationRecordDigest.mock.calls.map(
        ([, digest]) => digest,
      ),
    ).toEqual([EXPECTED_DIGEST, EXPECTED_DIGEST]);
  });

  it('no guarda ni registra nada y lanza un error reintentable si el XML no se puede armar', async () => {
    auditXml.build.mockRejectedValue(
      new IncompleteAuditEvidenceException('el PDF firmado', DOCUMENT_ID),
    );

    await expect(useCase.execute(DOCUMENT_ID, seal)).rejects.toThrow(
      VerificationRecordDigestException,
    );
    expect(storage.store).not.toHaveBeenCalled();
    expect(sealDocument.persistVerificationRecordDigest).not.toHaveBeenCalled();
  });

  it('si MinIO no guarda el XML, no registra la huella y lanza el error reintentable', async () => {
    storage.store.mockRejectedValueOnce(new Error('MinIO caído'));

    await expect(useCase.execute(DOCUMENT_ID, seal)).rejects.toThrow(
      VerificationRecordDigestException,
    );
    expect(sealDocument.persistVerificationRecordDigest).not.toHaveBeenCalled();
  });

  it('si MinIO no responde al buscar el XML guardado, no arma otro', async () => {
    storage.find.mockRejectedValueOnce(new Error('MinIO caído'));

    await expect(useCase.execute(DOCUMENT_ID, seal)).rejects.toThrow(
      VerificationRecordDigestException,
    );
    expect(auditXml.build).not.toHaveBeenCalled();
  });

  it('lanza el error reintentable si la huella no se puede registrar', async () => {
    sealDocument.persistVerificationRecordDigest.mockRejectedValue(
      new SealPersistenceException(),
    );

    await expect(useCase.execute(DOCUMENT_ID, seal)).rejects.toThrow(
      VerificationRecordDigestException,
    );
  });
});
