import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { HashService } from 'src/common/hash/hash.service';
import { BUCKET_TYPES_ENUM } from 'src/common/minio/enums/bucket-types.enum';
import { MinioService } from 'src/common/minio/minio.service';

import { RecordVerificationRecordDigestUseCase } from '../audit-xml/record-verification-record-digest.use-case';
import { DocumentService } from '../document.service';
import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DocumentEntity } from '../entities/document.entity';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import { FINAL_DOCUMENT_DIGEST_SOURCE_ENUM } from '../enum/final-document-digest-source.enum';
import { SealEntity } from '../seal/entities/seal.entity';
import {
  SealedEvidencePdfUpdateException,
  SignedPdfIntegrityException,
} from '../seal/exceptions/seal.exceptions';
import { SealedDocumentEvidenceRefresher } from '../seal/interfaces/sealed-document-evidence-refresher.interface';
import { ProcessDocumentSealingJobUseCase } from '../seal/use-cases/process-document-sealing-job.use-case';
import { collaboratorDisplayName } from '../utils/collaborator-display.util';
import { computeFinalDocumentDigest } from '../utils/final-document-digest.util';

/**
 * Fase `UPDATING_EVIDENCE_PDF` del trabajo de sellado: publica la evidencia que reconoce Verify
 * (historia "Registrar evidencia para Verify al completar la certificación").
 *
 * Al cerrar el documento se publicó sólo el PDF firmado, sin hoja de sellos y SIN registrar su
 * huella. Aquí, ya con la constancia persistida:
 * 1. Se anexa la hoja de sellos al PDF firmado y se publica el PDF final en `finalized_documents`
 *    (`DocumentService.attachSignaturesSheet`), y su SHA-256 se registra en
 *    `documents.final_document_digest` y `document_final_digests` (`EVIDENCE_UPDATED`).
 * 2. Se genera el XML de auditoría —que incrusta ese PDF final—, se guarda en el bucket privado
 *    `AUDIT_RECORDS` y su SHA-256 se registra en `document_seals.verification_record_digest`
 *    (`RecordVerificationRecordDigestUseCase`).
 *
 * Sólo cuando todo eso termina el procesador marca el documento `COMPLETED`: cualquier fallo lanza y
 * la fase se reintenta.
 *
 * **Reintentos sin duplicar ni desalinear.** Si un intento anterior ya publicó el PDF final Y registró
 * su huella, se reutiliza ese PDF en vez de generar otro (la hoja no es byte a byte reproducible), y
 * el XML guardado se reutiliza también. Si se publica un PDF nuevo, el XML se arma de nuevo, porque el
 * guardado incrustaría el PDF anterior. El historial de huellas ignora una huella ya registrada.
 *
 * Reglas de siempre:
 * - Se lee el PDF firmado de `signed_documents`, que nunca lleva la hoja: nunca se anexa una hoja
 *   sobre otra.
 * - Antes de anexar se comprueba que ese PDF siga teniendo el `signedHash` del documento: si no, la
 *   hoja certificaría un archivo distinto del que se firmó.
 * - El original, el PDF firmado y `signedHash` no se tocan, y nada se vuelve a firmar.
 *
 * Vive en `DocumentModule` porque depende de `DocumentService`; se registra en el procesador de
 * `SealModule` al arrancar (ver `SealedDocumentEvidenceRefresher`), sin que `SealModule` importe
 * `DocumentModule`.
 */
@Injectable()
export class RefreshSealedDocumentEvidenceService
  implements SealedDocumentEvidenceRefresher, OnModuleInit
{
  private readonly logger = new Logger(
    RefreshSealedDocumentEvidenceService.name,
  );

  constructor(
    private readonly documentService: DocumentService,
    @InjectRepository(CollaboratorEntity)
    private readonly collaboratorRepository: Repository<CollaboratorEntity>,
    private readonly minioService: MinioService,
    private readonly hashService: HashService,
    private readonly processor: ProcessDocumentSealingJobUseCase,
    private readonly recordVerificationRecordDigest: RecordVerificationRecordDigestUseCase,
  ) {}

  /**
   * Se registra como implementación de la fase del PDF en el procesador de trabajos.
   *
   * @returns Nada.
   *
   * @example
   * ```ts
   * // Lo llama Nest al iniciar DocumentModule.
   * service.onModuleInit();
   * ```
   */
  onModuleInit(): void {
    this.processor.useEvidenceRefresher(this);
  }

  /**
   * Publica el PDF final con la hoja de sellos y el XML de auditoría, y registra sus huellas para
   * Verify, en este orden: PDF final → su huella → XML (que incluye ese PDF) → su huella.
   *
   * Si cualquiera falla, lanza y el trabajo no se completa: el documento sigue en certificación y
   * nunca queda `COMPLETED` con evidencia incompleta.
   *
   * @param documentId - Documento firmado por todos, en certificación.
   * @param seal - Constancia persistida.
   * @returns Nada, cuando el PDF final y el XML están publicados y sus dos huellas registradas.
   *
   * @throws {SignedPdfIntegrityException} Si el PDF firmado ya no tiene el `signedHash` registrado.
   * @throws {SealedEvidencePdfUpdateException} Si MinIO, la generación de la hoja o el registro de la
   *   huella del PDF final fallan; repetir sólo vuelve a esta fase.
   * @throws {VerificationRecordDigestException} Si el XML no se pudo armar, guardar o registrar;
   *   repetir vuelve a esta fase.
   * @throws {NotFoundException} Si el documento no existe.
   *
   * @example
   * ```ts
   * await refresher.refresh(job.documentId, seal);
   * ```
   */
  async refresh(documentId: string, seal: SealEntity): Promise<void> {
    const document = await this.documentService.findOne(documentId);

    const alreadyPublished = await this.hasPublishedEvidencePdf(document);
    if (alreadyPublished) {
      this.logger.log(
        `El PDF final del documento ${documentId} ya estaba publicado con su huella; se reutiliza.`,
      );
    } else {
      await this.publishEvidencePdf(document, seal);
    }

    // Con el PDF final publicado y registrado, el XML de auditoría. Un PDF recién publicado obliga a
    // armar el XML de nuevo: el guardado (si lo hay) incrusta el anterior.
    await this.recordVerificationRecordDigest.execute(documentId, seal, {
      rebuild: !alreadyPublished,
    });
  }

  /**
   * Indica si `finalized_documents` ya tiene el PDF final que publicó esta fase y cuya huella quedó
   * registrada: un intento anterior llegó hasta ahí y falló después (en el XML).
   *
   * Se exige que la huella del objeto almacenado sea la vigente (`documents.final_document_digest`)
   * Y que figure en el historial como `EVIDENCE_UPDATED`. Así un documento cerrado antes de este
   * cambio —cuya versión del cierre también tiene huella vigente, pero `DOCUMENT_CLOSED`— recibe su
   * hoja de sellos en vez de quedarse con la del cierre.
   *
   * @param document - Documento en certificación.
   * @returns `true` si se puede reutilizar el PDF final publicado.
   *
   * @throws {SealedEvidencePdfUpdateException} Si MinIO no responde: no se puede decidir sin leerlo.
   *
   * @example
   * ```ts
   * if (await this.hasPublishedEvidencePdf(document)) { ... }
   * ```
   */
  private async hasPublishedEvidencePdf(
    document: DocumentEntity,
  ): Promise<boolean> {
    if (!document.finalDocumentDigest) {
      return false;
    }

    let publishedPdf: Buffer;
    try {
      publishedPdf = await this.minioService.getFileInBytesFormat(
        document.objectKey,
        BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
      );
    } catch (error) {
      this.logger.error(
        `No se pudo leer el PDF publicado del documento ${document.id}: ${errorMessage(error)}`,
      );
      throw new SealedEvidencePdfUpdateException();
    }

    const publishedDigest = computeFinalDocumentDigest(publishedPdf);
    return (
      publishedDigest === document.finalDocumentDigest &&
      (await this.documentService.hasFinalDocumentDigest(
        document.id,
        publishedDigest,
        FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.EVIDENCE_UPDATED,
      ))
    );
  }

  /**
   * Anexa la hoja de sellos al PDF firmado, publica el PDF final y registra su huella.
   *
   * @param document - Documento en certificación.
   * @param seal - Constancia que muestra la hoja.
   * @returns Nada, con el PDF final publicado y su huella registrada.
   *
   * @throws {SignedPdfIntegrityException} Si el PDF firmado ya no tiene el `signedHash` registrado.
   * @throws {SealedEvidencePdfUpdateException} Si falla la lectura, la hoja, la publicación o el
   *   registro de la huella.
   *
   * @example
   * ```ts
   * await this.publishEvidencePdf(document, seal);
   * ```
   */
  private async publishEvidencePdf(
    document: DocumentEntity,
    seal: SealEntity,
  ): Promise<void> {
    const documentId = document.id;
    const signers = await this.collaboratorRepository.find({
      where: { documentId, colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER },
      relations: { account: { user: true } },
      order: { signingOrder: 'ASC', createdAt: 'ASC' },
    });

    let signedPdf: Buffer;
    try {
      signedPdf = await this.minioService.getFileInBytesFormat(
        document.objectKey,
        BUCKET_TYPES_ENUM.SIGNED_DOCUMENTS,
      );
    } catch (error) {
      this.logger.error(
        `No se pudo leer el PDF firmado del documento ${documentId}: ${errorMessage(error)}`,
      );
      throw new SealedEvidencePdfUpdateException();
    }

    if (
      (await this.hashService.generateFileHash(signedPdf)) !==
      document.signedHash
    ) {
      this.logger.error(
        `El PDF firmado del documento ${documentId} no coincide con su signedHash; no se anexa la hoja.`,
      );
      throw new SignedPdfIntegrityException();
    }

    try {
      const finalDocumentDigest =
        await this.documentService.attachSignaturesSheet(
          document,
          signers,
          signedPdf,
          signers.map(collaboratorDisplayName).join(', '),
          seal,
        );
      // En cuanto se reemplaza el PDF final se registra su huella: `final_document_digest` tiene
      // que describir siempre el objeto almacenado, aunque el XML falle después. Si esto falla, la
      // fase se repite completa y vuelve a publicar.
      await this.documentService.persistFinalDocumentDigest(
        documentId,
        finalDocumentDigest,
      );
    } catch (error) {
      this.logger.error(
        `No se pudo publicar el PDF final del documento ${documentId}: ${errorMessage(error)}`,
      );
      throw new SealedEvidencePdfUpdateException();
    }

    this.logger.log(
      `PDF final del documento ${documentId} publicado con su constancia.`,
    );
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
