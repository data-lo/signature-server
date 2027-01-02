import { Injectable, Logger } from '@nestjs/common';

import { SealEntity } from '../seal/entities/seal.entity';
import { VerificationRecordDigestException } from '../seal/exceptions/seal.exceptions';
import { SealDocumentUseCase } from '../seal/use-cases/seal-document.use-case';
import { AuditRecordStorageService } from './audit-record-storage.service';
import { DocumentAuditXmlService } from './document-audit-xml.service';
import { computeVerificationRecordDigest } from './verification-record-digest.util';

/** Opciones de `RecordVerificationRecordDigestUseCase.execute`. */
export interface RecordVerificationRecordDigestOptions {
  /**
   * `true` para volver a armar el XML aunque ya haya uno guardado. Lo pide la fase de evidencia
   * cuando acaba de publicar un PDF final nuevo: el XML guardado incrusta el PDF anterior y su
   * huella ya no describiría la evidencia publicada. Por omisión se reutiliza lo guardado.
   */
  rebuild?: boolean;
}

/**
 * Genera, guarda y registra para Verify el XML de auditoría de un documento sellado (historia
 * "Registrar evidencia para Verify al completar la certificación").
 *
 * Se llama al final de la fase `UPDATING_EVIDENCE_PDF` (ver `RefreshSealedDocumentEvidenceService`),
 * con la constancia de Seal Service y el PDF final con la hoja de sellos ya publicados, porque el XML
 * incrusta ese PDF. El orden es: armar → guardar en el bucket privado `AUDIT_RECORDS` → registrar el
 * SHA-256 de ESOS bytes en `document_seals.verification_record_digest`. Así la descarga, que entrega
 * lo guardado, siempre coincide con la huella.
 *
 * **Reintentos.** Si un intento guardó el XML y falló al registrar la huella, el siguiente reutiliza
 * el XML guardado en vez de armar otro: el XML depende de datos vivos (perfil, imágenes) y un
 * segundo armado podría no dar los mismos bytes. Registrar la huella es una actualización de la
 * misma columna, así que repetirla no duplica nada.
 */
@Injectable()
export class RecordVerificationRecordDigestUseCase {
  private readonly logger = new Logger(
    RecordVerificationRecordDigestUseCase.name,
  );

  constructor(
    private readonly auditXml: DocumentAuditXmlService,
    private readonly sealDocument: SealDocumentUseCase,
    private readonly auditRecords: AuditRecordStorageService,
  ) {}

  /**
   * Asegura que el XML de auditoría del documento esté guardado y que su huella esté registrada.
   *
   * @param documentId - Documento firmado por todos, con el PDF final ya publicado.
   * @param seal - Constancia persistida del documento.
   * @param options - `rebuild` fuerza un XML nuevo aunque haya uno guardado.
   * @returns El digest registrado (64 caracteres hexadecimales), el de los bytes guardados.
   *
   * @throws {VerificationRecordDigestException} Si el XML no se pudo armar (evidencia ilegible,
   *   documento al que le falta alguna firma…), guardar o leer en MinIO, o si la huella no se pudo
   *   registrar. Reintentable: el documento no se completa.
   *
   * @example
   * ```ts
   * const digest = await recordDigest.execute(documentId, seal, { rebuild: true });
   * digest.length; // 64
   * ```
   */
  async execute(
    documentId: string,
    seal: SealEntity,
    options: RecordVerificationRecordDigestOptions = {},
  ): Promise<string> {
    let digest: string;
    let reused = false;

    try {
      let auditRecord = options.rebuild
        ? null
        : await this.auditRecords.find(documentId);
      reused = auditRecord !== null;

      if (!auditRecord) {
        const auditXml = await this.auditXml.build(documentId, { seal });
        auditRecord = Buffer.from(auditXml, 'utf-8');
        await this.auditRecords.store(documentId, auditRecord);
      }

      digest = computeVerificationRecordDigest(auditRecord);
      await this.sealDocument.persistVerificationRecordDigest(seal.id, digest);
    } catch (error) {
      // Sólo el motivo: el XML lleva la CURP y la INE de los firmantes y nunca se registra.
      this.logger.error(
        `No se pudo registrar el XML de auditoría del documento ${documentId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new VerificationRecordDigestException();
    }

    this.logger.log(
      `XML de auditoría ${reused ? 'reutilizado' : 'guardado'} y huella registrada para el documento ${documentId}.`,
    );

    return digest;
  }
}
