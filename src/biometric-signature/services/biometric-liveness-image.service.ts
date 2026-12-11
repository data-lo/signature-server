import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { MinioService } from 'src/common/minio/minio.service';
import { BUCKET_TYPES_ENUM } from 'src/common/minio/enums/bucket-types.enum';
import { DiditApiService } from 'src/identity-verification/didit/didit-api.service';
import { DiditMediaDownloaderService } from 'src/identity-verification/didit/didit-media-downloader.service';
import { BiometricSignatureAttemptEntity } from '../entities/biometric-signature-attempt.entity';

/** Conserva la captura viva de la sesión de firma, no el retrato de identidad de referencia. */
@Injectable()
export class BiometricLivenessImageService {
  constructor(
    private readonly didit: DiditApiService,
    private readonly downloader: DiditMediaDownloaderService,
    private readonly minio: MinioService,
  ) {}

  async store(attempt: BiometricSignatureAttemptEntity): Promise<string> {
    if (!attempt.providerSessionId)
      throw new Error('La sesión biométrica no tiene identificador de Didit');
    const decision = await this.didit.getSessionDecision(
      attempt.providerSessionId,
    );
    const checks = decision.liveness_checks ?? decision.liveness;
    const entries = Array.isArray(checks) ? checks : [checks];
    const approved = entries.find(
      (entry) =>
        entry &&
        typeof entry === 'object' &&
        typeof entry.status === 'string' &&
        entry.status.toLowerCase() === 'approved' &&
        typeof entry.reference_image === 'string' &&
        entry.reference_image.length > 0,
    );
    if (!approved)
      throw new Error(
        'Didit no entregó la captura de la prueba de vida aprobada',
      );
    /**
     * El descargador es el de las imágenes de la INE y su error dice "No se pudieron procesar las
     * imágenes de la INE verificada: la imagen retrato…". En una firma biométrica eso manda a
     * buscar el problema en la verificación de identidad; se reenvuelve con el contexto real.
     */
    const image = await this.downloader
      .download(approved.reference_image, 'retrato')
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(
          `No se pudo descargar la captura de la prueba de vida de la firma biométrica (intento ${attempt.id}): ${reason}`,
        );
      });
    const digest = createHash('sha256').update(image.content).digest('hex');
    const key = `biometric-signatures/${attempt.documentId}/${attempt.id}/${digest}.${image.extension}`;
    try {
      await this.minio.putSensitiveObject(
        BUCKET_TYPES_ENUM.IDENTITY_DOCUMENTS,
        key,
        image.content,
        image.contentType,
      );
      return key;
    } finally {
      image.content.fill(0);
    }
  }
}
