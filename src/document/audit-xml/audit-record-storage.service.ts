import { Injectable } from '@nestjs/common';

import { BUCKET_TYPES_ENUM } from 'src/common/minio/enums/bucket-types.enum';
import { MinioService } from 'src/common/minio/minio.service';

/** Tipo MIME con el que se guarda el XML de auditoría (sin `charset`, ver la descarga pública). */
export const AUDIT_RECORD_CONTENT_TYPE = 'application/xml';

/**
 * Llave del XML de auditoría de un documento en el bucket privado `AUDIT_RECORDS`.
 *
 * Es determinista —una por documento— para que el reintento de la certificación encuentre el XML
 * que guardó un intento anterior sin necesitar una columna que lo apunte.
 *
 * @param documentId - Documento certificado.
 * @returns La llave del objeto.
 * @throws Nunca lanza.
 * @example
 * auditRecordObjectKey('2f1c…'); // '2f1c….xml'
 */
export function auditRecordObjectKey(documentId: string): string {
  return `${documentId}.xml`;
}

/**
 * Guarda y lee el XML de auditoría de cada documento certificado (historia "Registrar evidencia para
 * Verify al completar la certificación").
 *
 * El XML se arma con datos vivos (perfil, imágenes, PDFs), así que dos armados en momentos distintos
 * pueden no dar los mismos bytes. Guardarlo es lo que permite que la descarga entregue EXACTAMENTE el
 * archivo cuya huella reconoce Verify (`document_seals.verification_record_digest`). El bucket es
 * privado: el XML lleva los PDFs, la CURP y la INE de los firmantes.
 */
@Injectable()
export class AuditRecordStorageService {
  constructor(private readonly minioService: MinioService) {}

  /**
   * Guarda el XML de auditoría del documento, reemplazando el que hubiera.
   *
   * @param documentId - Documento certificado.
   * @param content - Bytes exactos del XML cuya huella se va a registrar.
   * @returns Nada; si regresa, el objeto quedó guardado.
   *
   * @throws {Error} Si MinIO no lo pudo guardar (mensaje genérico, sin la llave).
   *
   * @example
   * ```ts
   * await storage.store(documentId, Buffer.from(xml, 'utf-8'));
   * ```
   */
  async store(documentId: string, content: Buffer): Promise<void> {
    await this.minioService.putSensitiveObject(
      BUCKET_TYPES_ENUM.AUDIT_RECORDS,
      auditRecordObjectKey(documentId),
      content,
      AUDIT_RECORD_CONTENT_TYPE,
    );
  }

  /**
   * Lee el XML de auditoría guardado del documento.
   *
   * @param documentId - Documento.
   * @returns Los bytes guardados, o `null` si el documento todavía no tiene XML guardado (sin
   *   certificar, o certificado antes de que existiera este almacenamiento).
   *
   * @throws {Error} Ante cualquier fallo de MinIO que no sea «no existe».
   *
   * @example
   * ```ts
   * const xml = await storage.find(documentId);
   * ```
   */
  find(documentId: string): Promise<Buffer | null> {
    return this.minioService.findSensitiveObject(
      BUCKET_TYPES_ENUM.AUDIT_RECORDS,
      auditRecordObjectKey(documentId),
    );
  }
}
