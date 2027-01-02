import 'reflect-metadata';
import * as dotenv from 'dotenv';
dotenv.config();

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';

import { BUCKET_TYPES_ENUM } from '../common/minio/enums/bucket-types.enum';
import { MinioService } from '../common/minio/minio.service';
import { RecordVerificationRecordDigestUseCase } from '../document/audit-xml/record-verification-record-digest.use-case';
import { DocumentService } from '../document/document.service';
import { FINAL_DOCUMENT_DIGEST_SOURCE_ENUM } from '../document/enum/final-document-digest-source.enum';
import { SealEntity } from '../document/seal/entities/seal.entity';
import { computeFinalDocumentDigest } from '../document/utils/final-document-digest.util';

/**
 * Calcula las huellas de verificación que faltan en documentos firmados ANTES de que existieran
 * (migraciones 100 y 101), para que `/verify` los encuentre.
 *
 * Sin esto, cualquier documento firmado antes del despliegue de la consulta pública responde
 * `NOT_FOUND` aunque el archivo sea el original: no hay contra qué comparar.
 *
 * Dos fases, en este orden (el XML de auditoría incluye el PDF final):
 *
 * 1. **PDF final** — documentos en `COMPLETED` o `CANCELLATION_PENDING` sin `final_document_digest`
 *    y sin un trabajo de sellado sin terminar: se lee el objeto de `finalized_documents` (el que se
 *    descarga), se calcula su SHA-256 y se guarda como versión vigente y en el historial (`BACKFILL`).
 * 2. **XML de auditoría** — sellos sin `verification_record_digest` de documentos en las mismas
 *    condiciones: se arma el XML (igual que la descarga pública), se guarda en `AUDIT_RECORDS` y se
 *    registra su SHA-256 (ver `RecordVerificationRecordDigestUseCase`).
 *
 * **Nunca registra un documento en certificación** (`CERTIFICATION_PENDING`/`CERTIFICATION_FAILED`
 * o con un trabajo de sellado sin completar): historia "Registrar evidencia para Verify al completar
 * la certificación". Lo que se publica mientras tanto es el PDF firmado sin hoja de sellos, y Verify
 * no debe reconocerlo; esas huellas las registra el sellado al terminar.
 *
 * Límite conocido: el XML se arma con datos vivos del perfil (ver `DocumentAuditXmlService`); la
 * huella describe el XML tal como se descarga HOY.
 *
 * Repetirlo es seguro: un documento con huella deja de ser candidato, y el historial ignora
 * duplicados. Con `--dry-run` sólo informa; no escribe en la base.
 *
 *   npm run verification:backfill -- --dry-run
 *   npm run verification:backfill -- --limit=200
 *   npm run verification:backfill:prod -- --dry-run   # sobre dist/
 */

/**
 * Condición SQL (sobre el alias `d` de `documents`): el documento no tiene un trabajo de sellado sin
 * completar. Un documento sin trabajo (sellado anterior a los trabajos, o sin contrato de sellado)
 * también la cumple.
 */
export const WITHOUT_UNFINISHED_SEALING_JOB = `NOT EXISTS (
          SELECT 1 FROM document_sealing_jobs j
           WHERE j.document_id = d.id AND j.status <> 'COMPLETED'
        )`;

/** Cómo terminó cada candidato. */
export type DigestBackfillOutcome = 'WOULD_RECORD' | 'RECORDED' | 'FAILED';

/** Qué huella se calculó. */
export type DigestBackfillKind = 'FINAL_DOCUMENT' | 'AUDIT_XML';

export interface DigestBackfillResult {
  documentId: string;
  kind: DigestBackfillKind;
  outcome: DigestBackfillOutcome;
  /** Motivo de un `FAILED`; sin datos personales ni llaves de objeto. */
  reason?: string;
}

export interface DigestBackfillSummary {
  dryRun: boolean;
  counts: Record<DigestBackfillKind, Record<DigestBackfillOutcome, number>>;
  documents: DigestBackfillResult[];
}

export interface DigestBackfillOptions {
  dryRun: boolean;
  /** Candidatos como máximo por fase en esta corrida. */
  limit: number;
}

export interface DigestBackfillDependencies {
  dataSource: DataSource;
  minio: Pick<MinioService, 'getFileInBytesFormat'>;
  documents: Pick<DocumentService, 'persistFinalDocumentDigest'>;
  recordVerificationRecordDigest: Pick<
    RecordVerificationRecordDigestUseCase,
    'execute'
  >;
  logger: Pick<Logger, 'log' | 'warn'>;
}

interface FinalDocumentCandidate {
  id: string;
  object_key: string;
}

interface AuditXmlCandidate {
  document_id: string;
  seal_id: string;
}

/**
 * Corre las dos fases del backfill (o sólo informa, con `dryRun`).
 *
 * Un candidato que falla no detiene la corrida: se informa y se sigue.
 *
 * @param deps - Base, MinIO, servicio de documentos, registro del digest del XML y logger.
 * @param options - `dryRun` y `limit`.
 * @returns El resumen por fase y resultado, y el detalle por documento.
 *
 * @throws {QueryFailedError} Si falla la consulta de candidatos.
 *
 * @example
 * ```ts
 * const summary = await backfillVerificationDigests(deps, { dryRun: true, limit: 500 });
 * summary.counts.FINAL_DOCUMENT.WOULD_RECORD; // 200
 * ```
 */
export async function backfillVerificationDigests(
  deps: DigestBackfillDependencies,
  options: DigestBackfillOptions,
): Promise<DigestBackfillSummary> {
  const summary: DigestBackfillSummary = {
    dryRun: options.dryRun,
    counts: {
      FINAL_DOCUMENT: { WOULD_RECORD: 0, RECORDED: 0, FAILED: 0 },
      AUDIT_XML: { WOULD_RECORD: 0, RECORDED: 0, FAILED: 0 },
    },
    documents: [],
  };
  const report = (result: DigestBackfillResult) => {
    summary.counts[result.kind][result.outcome] += 1;
    summary.documents.push(result);
    deps.logger.log(
      JSON.stringify({ event: 'verification_backfill.document', ...result }),
    );
  };

  const finalDocuments = (await deps.dataSource.query(
    `SELECT d.id, d.object_key
       FROM documents d
      WHERE d.status IN ('COMPLETED', 'CANCELLATION_PENDING')
        AND d.final_document_digest IS NULL
        AND ${WITHOUT_UNFINISHED_SEALING_JOB}
      ORDER BY d.signed_at NULLS LAST, d.id
      LIMIT $1`,
    [options.limit],
  )) as FinalDocumentCandidate[];

  for (const candidate of finalDocuments) {
    report(await backfillFinalDocument(deps, candidate, options.dryRun));
  }

  const auditXmls = (await deps.dataSource.query(
    `SELECT s.document_id, s.id AS seal_id
       FROM document_seals s
       JOIN documents d ON d.id = s.document_id
      WHERE d.status IN ('COMPLETED', 'CANCELLATION_PENDING')
        AND d.sealing_pending_at IS NULL
        AND s.verification_record_digest IS NULL
        AND ${WITHOUT_UNFINISHED_SEALING_JOB}
      ORDER BY s.created_at, s.id
      LIMIT $1`,
    [options.limit],
  )) as AuditXmlCandidate[];

  for (const candidate of auditXmls) {
    report(await backfillAuditXml(deps, candidate, options.dryRun));
  }

  return summary;
}

/**
 * Calcula y guarda la huella del PDF final de un documento.
 *
 * @param deps - Dependencias.
 * @param candidate - Documento sin `final_document_digest`.
 * @param dryRun - Si sólo se informa.
 * @returns Su resultado.
 *
 * @example
 * ```ts
 * await backfillFinalDocument(deps, { id, object_key }, false); // { outcome: 'RECORDED', … }
 * ```
 */
async function backfillFinalDocument(
  deps: DigestBackfillDependencies,
  candidate: FinalDocumentCandidate,
  dryRun: boolean,
): Promise<DigestBackfillResult> {
  const documentId = candidate.id;
  const kind: DigestBackfillKind = 'FINAL_DOCUMENT';

  let finalPdf: Buffer;
  try {
    finalPdf = await deps.minio.getFileInBytesFormat(
      candidate.object_key,
      BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
    );
  } catch {
    deps.logger.warn(
      `No se pudo leer el PDF final del documento ${documentId}.`,
    );
    return {
      documentId,
      kind,
      outcome: 'FAILED',
      reason: 'FINAL_DOCUMENT_UNAVAILABLE',
    };
  }
  if (dryRun) return { documentId, kind, outcome: 'WOULD_RECORD' };

  try {
    await deps.documents.persistFinalDocumentDigest(
      documentId,
      computeFinalDocumentDigest(finalPdf),
      FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.BACKFILL,
    );
    return { documentId, kind, outcome: 'RECORDED' };
  } catch (error) {
    return failed(deps, documentId, kind, error);
  }
}

/**
 * Arma el XML de auditoría de un documento sellado y guarda su huella.
 *
 * @param deps - Dependencias.
 * @param candidate - Sello sin `verification_record_digest`.
 * @param dryRun - Si sólo se informa.
 * @returns Su resultado.
 *
 * @example
 * ```ts
 * await backfillAuditXml(deps, { document_id, seal_id }, false); // { outcome: 'RECORDED', … }
 * ```
 */
async function backfillAuditXml(
  deps: DigestBackfillDependencies,
  candidate: AuditXmlCandidate,
  dryRun: boolean,
): Promise<DigestBackfillResult> {
  const documentId = candidate.document_id;
  const kind: DigestBackfillKind = 'AUDIT_XML';
  if (dryRun) return { documentId, kind, outcome: 'WOULD_RECORD' };

  try {
    const seal = await deps.dataSource
      .getRepository(SealEntity)
      .findOneByOrFail({ id: candidate.seal_id });
    await deps.recordVerificationRecordDigest.execute(documentId, seal);
    return { documentId, kind, outcome: 'RECORDED' };
  } catch (error) {
    return failed(deps, documentId, kind, error);
  }
}

/**
 * Resultado `FAILED` con sólo el nombre del error (el mensaje puede llevar datos del documento).
 *
 * @param deps - Para el logger.
 * @param documentId - Documento.
 * @param kind - Fase.
 * @param error - Lo que se capturó.
 * @returns El resultado fallido.
 *
 * @example
 * ```ts
 * failed(deps, id, 'AUDIT_XML', new Error('x')); // { outcome: 'FAILED', reason: 'Error' }
 * ```
 */
function failed(
  deps: DigestBackfillDependencies,
  documentId: string,
  kind: DigestBackfillKind,
  error: unknown,
): DigestBackfillResult {
  const reason = error instanceof Error ? error.name : 'Error';
  deps.logger.warn(
    `No se pudo registrar la huella ${kind} del documento ${documentId}: ${reason}`,
  );
  return { documentId, kind, outcome: 'FAILED', reason };
}

/**
 * Lee `--dry-run` y `--limit=N`.
 *
 * @param argv - Argumentos de la línea de comandos (sin `node` ni el script).
 * @returns Las opciones; `limit` por omisión 500.
 *
 * @throws {Error} Si `--limit` no es un entero positivo o hay un argumento desconocido.
 *
 * @example
 * ```ts
 * parseDigestBackfillArgs(['--dry-run', '--limit=50']); // { dryRun: true, limit: 50 }
 * ```
 */
export function parseDigestBackfillArgs(argv: string[]): DigestBackfillOptions {
  const options: DigestBackfillOptions = { dryRun: false, limit: 500 };
  for (const arg of argv) {
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg.startsWith('--limit=')) {
      const value = arg.slice('--limit='.length);
      if (!/^\d+$/.test(value) || Number(value) < 1) {
        throw new Error(
          `--limit debe ser un entero positivo (recibido "${value}").`,
        );
      }
      options.limit = Number(value);
    } else {
      throw new Error(`Argumento desconocido: ${arg}`);
    }
  }
  return options;
}

/**
 * Punto de entrada: arma el contexto de Nest sin el worker de sellado y corre el backfill.
 *
 * @returns Nada; el código de salida es 1 si algún documento falló.
 *
 * @example
 * ```ts
 * await main();
 * ```
 */
async function main(): Promise<void> {
  const logger = new Logger('BackfillVerificationDigests');
  const options = parseDigestBackfillArgs(process.argv.slice(2));

  // El worker podría estar reescribiendo las mismas huellas; el script no lo necesita.
  process.env.SEALING_WORKER_ENABLED = 'false';

  const { AppModule } = await import('../app.module');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const summary = await backfillVerificationDigests(
      {
        dataSource: app.get(DataSource),
        minio: app.get(MinioService),
        documents: app.get(DocumentService),
        recordVerificationRecordDigest: app.get(
          RecordVerificationRecordDigestUseCase,
        ),
        logger,
      },
      options,
    );
    logger.log(
      JSON.stringify({
        event: 'verification_backfill.summary',
        dryRun: summary.dryRun,
        ...summary.counts,
      }),
    );
    if (
      summary.counts.FINAL_DOCUMENT.FAILED + summary.counts.AUDIT_XML.FAILED >
      0
    ) {
      process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}

// `require.main` distingue ejecutar el script de importarlo desde una prueba.
if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
