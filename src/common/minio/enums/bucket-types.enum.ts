export enum BUCKET_TYPES_ENUM {
  CREATED_DOCUMENTS = 'created_documents',
  SIGNED_DOCUMENTS = 'signed_documents',
  /**
   * Versión definitiva que ve el usuario: el documento firmado MÁS la hoja de información de
   * firmas anexada (ver historia "Anexar hoja existente de información de firmas al documento
   * final"). Vive en un bucket aparte de `signed_documents` a propósito — ahí queda intacto el
   * documento firmado sin la hoja, que es el insumo con el que se calculó `signedHash`.
   */
  FINALIZED_DOCUMENTS = 'finalized_documents',
  /**
   * Vista previa del documento con las firmas registradas HASTA AHORA (ver historia "Actualizar
   * el previsualizador con el avance de firmas"). Se regenera desde el original cada vez que
   * alguien firma, así que solo existe mientras el documento está pendiente y al menos un
   * firmante ya firmó.
   *
   * Es una copia desechable, no una pieza legal: no se le calcula hash, no se anexa la hoja de
   * firmas y nada la referencia una vez que el documento queda SIGNED (a partir de ahí se sirve
   * `finalized_documents`). Vive en su propio bucket justamente para que no pueda confundirse
   * con `signed_documents`, cuyo contenido es el insumo de `signedHash` y no admite versiones
   * intermedias.
   */
  PARTIALLY_SIGNED_DOCUMENTS = 'partially_signed_documents',
  CANCELLED_DOCUMENTS = 'cancelled_documents',
  REJECTED_DOCUMENTS = 'rejected_documents',
  OFICIAL_CARDS = 'oficial_cards',
  SIGNATURE_IMAGES = 'signature_images',
  /**
   * Imágenes frontal y trasera de la INE verificadas por Didit. Bucket PRIVADO: sólo lo leen y
   * escriben servicios internos (el guardado tras el webhook y el envío a Seal Service), y nunca se
   * firman URLs permanentes sobre él. Ver `MinioService.putSensitiveObject`.
   */
  IDENTITY_DOCUMENTS = 'identity_documents',
  /**
   * Payloads congelados que un trabajo de sellado envía a Seal Service (ver
   * `SealingRequestSnapshotService`). Bucket PRIVADO como `IDENTITY_DOCUMENTS`: lleva CURP, correo,
   * el código de verificación consumido y referencias a la INE y la rúbrica. Sólo lo leen y escriben
   * servicios internos con `putSensitiveObject` / `getSensitiveObject`.
   */
  SEALING_REQUESTS = 'sealing_requests',
  /**
   * XML de auditoría de cada documento certificado, tal como se registró su huella para Verify
   * (`document_seals.verification_record_digest`). Bucket PRIVADO como `SEALING_REQUESTS`: el XML
   * incrusta los PDFs, la CURP y la INE de los firmantes. Lo escribe la fase `UPDATING_EVIDENCE_PDF`
   * y lo lee la descarga pública del XML con `findSensitiveObject`, para entregar exactamente los
   * bytes registrados. Ver `AuditRecordStorageService`.
   */
  AUDIT_RECORDS = 'audit_records',
}
