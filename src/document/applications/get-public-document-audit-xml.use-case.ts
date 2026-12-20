import { Injectable, NotFoundException } from '@nestjs/common';

import {
  AUDIT_RECORD_CONTENT_TYPE,
  AuditRecordStorageService,
} from '../audit-xml/audit-record-storage.service';
import { DocumentAuditXmlService } from '../audit-xml/document-audit-xml.service';
import { DocumentService } from '../document.service';
import { isFullySignedDocumentStatus } from '../enum/document-status.enum';

/** El XML de auditoría listo para responder por HTTP. */
export interface PublicDocumentAuditXml {
  content: Buffer;
  contentType: string;
  fileName: string;
}

/**
 * Tipo MIME de la descarga, sin `charset`.
 *
 * La declaración `<?xml version="1.0" encoding="UTF-8"?>` del propio archivo ya fija la
 * codificación, y RFC 7303 dice que para `application/xml` sin `charset` manda esa declaración.
 * Un parámetro de más aquí sería redundante y contradecirlo sería peor que omitirlo.
 */
const AUDIT_XML_CONTENT_TYPE = AUDIT_RECORD_CONTENT_TYPE;

/**
 * `GET /document/public/:id/audit-xml`: entrega el expediente de auditoría completo del documento
 * —sus tres PDFs, la evidencia del sello y la acreditación de cada firmante— como un XML descargable.
 *
 * **Documento certificado: el archivo guardado.** Desde la historia "Registrar evidencia para Verify
 * al completar la certificación", la fase `UPDATING_EVIDENCE_PDF` guarda el XML en el bucket privado
 * `AUDIT_RECORDS` y registra el SHA-256 de esos bytes en `document_seals.verification_record_digest`.
 * La descarga entrega esos mismos bytes, sin volver a armarlos: el XML depende de datos vivos
 * (perfil, imágenes) y un armado posterior podría no coincidir con la huella que reconoce Verify.
 *
 * **Sin XML guardado: se arma en el momento**, como antes. Es el caso de un documento cuya
 * certificación sigue pendiente o falló (no hay huella registrada: Verify no lo reconoce) y el de los
 * certificados antes de este cambio, cuya huella histórica se calculó sobre este mismo armado. No
 * lleva `generatedAt` ni ningún valor del momento de la descarga.
 *
 * En los dos casos se exige primero que el documento esté firmado por todos: el XML guardado no se
 * sirve de un documento que después se canceló o rechazó, igual que no se armaría.
 *
 * Pública como el resto de la vista pública (ver `GetPublicSealArtifactUseCase`): es el mismo
 * material de verificación que ya sirven los botones de esa pantalla, reunido en un solo archivo.
 * Lo que sí es nuevo respecto de esos botones es cuánto se publica —los PDFs completos, la CURP,
 * el IP y la ubicación de cada firmante— sobre una URL que sólo exige conocer el UUID; si eso se
 * quiere restringir, el cambio es quitar `@SkipJwtAuth()` de la ruta, no tocar este caso de uso.
 */
@Injectable()
export class GetPublicDocumentAuditXmlUseCase {
  constructor(
    private readonly auditXml: DocumentAuditXmlService,
    private readonly auditRecords: AuditRecordStorageService,
    private readonly documentService: DocumentService,
  ) {}

  /**
   * Genera la descarga del XML de auditoría.
   *
   * @param documentId - Documento firmado.
   * @returns El archivo (los bytes guardados si el documento está certificado), su tipo MIME y su
   *   nombre.
   *
   * @throws {NotFoundException} Si el documento no existe o todavía le falta alguna firma.
   * @throws {IncompleteAuditEvidenceException} Si hay que armarlo y falta evidencia obligatoria.
   * @throws {Error} Si MinIO falla al leer el XML guardado (distinto de «no existe»).
   *
   * @example
   * ```ts
   * const { content, fileName } = await useCase.execute(documentId);
   * ```
   */
  async execute(documentId: string): Promise<PublicDocumentAuditXml> {
    const document = await this.documentService.findOne(documentId);
    if (!isFullySignedDocumentStatus(document.status)) {
      throw new NotFoundException(
        'El documento todavía no se ha completado de firmar',
      );
    }

    const content =
      (await this.auditRecords.find(documentId)) ??
      Buffer.from(await this.auditXml.build(documentId), 'utf-8');

    return {
      content,
      contentType: AUDIT_XML_CONTENT_TYPE,
      fileName: `auditoria-${documentId}.xml`,
    };
  }
}
