import { StandardizeDocumentStatuses1784300000110 } from '../src/migrations/1784300000110-StandardizeDocumentStatuses';
import { SealingTestDatabase } from './fixtures/sealing/sealing-test-database';

jest.setTimeout(120_000);

/**
 * Migración `StandardizeDocumentStatuses` sobre una base real: se revierte a `SIGNED`, se siembran
 * documentos "firmados" en cada situación de certificación y se vuelve a aplicar. Es lo que
 * garantiza que los documentos existentes —los que consultan las integraciones— queden con el
 * estado que les corresponde, sin suponer que todos están certificados.
 */
describe('Migración de los estados del documento (e2e)', () => {
  const db = new SealingTestDatabase('status_migration');
  const migration = new StandardizeDocumentStatuses1784300000110();

  beforeAll(async () => {
    await db.create();
  });

  afterAll(async () => {
    await db.destroy();
  });

  /** Ejecuta `up` o `down` con un queryRunner de la base de prueba. */
  async function run(direction: 'up' | 'down'): Promise<void> {
    const queryRunner = db.dataSource.createQueryRunner();
    try {
      await migration[direction](queryRunner);
    } finally {
      await queryRunner.release();
    }
  }

  /** Documento `SIGNED` con firmantes de los tipos dados. */
  async function signedDocument(options: {
    signerTypes: (string | null)[];
    sealingPending?: boolean;
  }): Promise<string> {
    const documentId = await db.insertDocument({
      status: 'SIGNED',
      sealingPending: options.sealingPending ?? false,
      signatureType: options.signerTypes[0] ?? 'SIMPLE',
    });
    for (const signatureType of options.signerTypes) {
      await db.dataSource.query(
        `INSERT INTO collaborators (document_id, ip_address, colaborator_type, signature_type, status)
         VALUES ($1, '127.0.0.1', 'SIGNER', $2, 'SIGNED')`,
        [documentId, signatureType],
      );
    }
    return documentId;
  }

  async function withJob(documentId: string, status: string): Promise<void> {
    await db.dataSource.query(
      `INSERT INTO document_sealing_jobs (document_id, seal_type, phase, status)
       VALUES ($1, 'ADVANCED', 'VERIFYING_OCSP', $2)`,
      [documentId, status],
    );
  }

  async function withSeal(documentId: string): Promise<void> {
    await db.dataSource.query(
      `INSERT INTO document_seals (document_id, signature_hash, canonical_payload, timestamp_evidence, integrity_evidence, sealed_at)
       VALUES ($1, 'h', 'c', '{}', '{}', now())`,
      [documentId],
    );
  }

  async function statusOf(documentId: string): Promise<string> {
    const [row] = await db.dataSource.query(
      `SELECT status FROM documents WHERE id = $1`,
      [documentId],
    );
    return row.status as string;
  }

  it('clasifica cada documento firmado según su certificación y deja intactos los demás', async () => {
    await run('down');

    const cases = {
      jobPending: await signedDocument({ signerTypes: ['FIEL'] }),
      jobRetry: await signedDocument({ signerTypes: ['FIEL'] }),
      jobDead: await signedDocument({ signerTypes: ['FIEL'] }),
      jobReconciliation: await signedDocument({ signerTypes: ['FIEL'] }),
      jobCompleted: await signedDocument({ signerTypes: ['FIEL'] }),
      sealedWithoutJob: await signedDocument({ signerTypes: ['SIMPLE'] }),
      markedPending: await signedDocument({
        signerTypes: ['FIEL'],
        sealingPending: true,
      }),
      biometric: await signedDocument({ signerTypes: ['BIOMETRIC'] }),
      mixed: await signedDocument({ signerTypes: ['FIEL', 'SIMPLE'] }),
      undeterminedSimple: await signedDocument({ signerTypes: ['SIMPLE'] }),
      undeterminedLegacy: await signedDocument({ signerTypes: [null] }),
      pendingSignature: await db.insertDocument({
        status: 'PENDING_SIGNATURE',
        sealingPending: false,
      }),
    };
    await withJob(cases.jobPending, 'PENDING');
    await withJob(cases.jobRetry, 'RETRY_SCHEDULED');
    await withJob(cases.jobDead, 'DEAD');
    await withJob(cases.jobReconciliation, 'RECONCILIATION_REQUIRED');
    await withJob(cases.jobCompleted, 'COMPLETED');
    await withSeal(cases.sealedWithoutJob);

    await run('up');

    const expected: Record<keyof typeof cases, string> = {
      jobPending: 'CERTIFICATION_PENDING',
      jobRetry: 'CERTIFICATION_PENDING',
      jobDead: 'CERTIFICATION_FAILED',
      jobReconciliation: 'CERTIFICATION_FAILED',
      jobCompleted: 'COMPLETED',
      sealedWithoutJob: 'COMPLETED',
      markedPending: 'CERTIFICATION_PENDING',
      // Sin contrato de sellado: la certificación no le corresponde.
      biometric: 'COMPLETED',
      mixed: 'COMPLETED',
      // Indeterminados: no se afirma una certificación que no consta.
      undeterminedSimple: 'CERTIFICATION_FAILED',
      undeterminedLegacy: 'CERTIFICATION_FAILED',
      pendingSignature: 'PENDING_SIGNATURE',
    };
    const actual = Object.fromEntries(
      await Promise.all(
        Object.entries(cases).map(async ([name, id]) => [
          name,
          await statusOf(id),
        ]),
      ),
    );
    expect(actual).toEqual(expected);
  });

  it('el enum queda sin SIGNED y con CREATED por omisión', async () => {
    const [{ labels }] = await db.dataSource.query(
      `SELECT enum_range(NULL::documents_status_enum)::text AS labels`,
    );
    expect(labels).toBe(
      '{CREATED,PENDING_APPROVAL,PENDING_SIGNATURE,CERTIFICATION_PENDING,CERTIFICATION_FAILED,COMPLETED,REJECTED,EXPIRED,CANCELLATION_PENDING,CANCELLED}',
    );
    const [{ column_default }] = await db.dataSource.query(
      `SELECT column_default FROM information_schema.columns WHERE table_name = 'documents' AND column_name = 'status'`,
    );
    expect(column_default).toContain("'CREATED'");
  });

  it('down vuelve a SIGNED los tres estados con todas las firmas', async () => {
    const completed = await db.insertDocument({ status: 'COMPLETED' });
    const failed = await db.insertDocument({ status: 'CERTIFICATION_FAILED' });

    await run('down');

    expect(await statusOf(completed)).toBe('SIGNED');
    expect(await statusOf(failed)).toBe('SIGNED');

    await run('up');
  });
});
