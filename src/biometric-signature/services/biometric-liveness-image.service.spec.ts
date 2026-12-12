import { BiometricLivenessImageService } from './biometric-liveness-image.service';
import { BUCKET_TYPES_ENUM } from 'src/common/minio/enums/bucket-types.enum';
import { createHash } from 'crypto';

describe('BiometricLivenessImageService', () => {
  const attempt = {
    id: 'a-1',
    documentId: 'd-1',
    providerSessionId: 'session-1',
  } as never;
  it('guarda la captura viva aprobada de la sesión de firma en el bucket privado', async () => {
    const bytes = Buffer.from('imagen');
    const didit = {
      getSessionDecision: jest
        .fn()
        .mockResolvedValue({
          liveness_checks: [
            {
              status: 'Approved',
              reference_image: 'https://didit.me/live.jpg',
            },
          ],
        }),
    };
    const downloader = {
      download: jest
        .fn()
        .mockResolvedValue({
          content: bytes,
          contentType: 'image/jpeg',
          extension: 'jpg',
        }),
    };
    const minio = {
      putSensitiveObject: jest.fn().mockResolvedValue(undefined),
    };
    const service = new BiometricLivenessImageService(
      didit as never,
      downloader as never,
      minio as never,
    );
    const key = `biometric-signatures/d-1/a-1/${createHash('sha256').update(bytes).digest('hex')}.jpg`;
    await expect(service.store(attempt)).resolves.toBe(key);
    expect(didit.getSessionDecision).toHaveBeenCalledWith('session-1');
    expect(downloader.download).toHaveBeenCalledWith(
      'https://didit.me/live.jpg',
      'retrato',
    );
    expect(minio.putSensitiveObject).toHaveBeenCalledWith(
      BUCKET_TYPES_ENUM.IDENTITY_DOCUMENTS,
      key,
      bytes,
      'image/jpeg',
    );
    expect([...bytes]).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('no sustituye una captura ausente con el retrato de la identificación', async () => {
    const didit = {
      getSessionDecision: jest
        .fn()
        .mockResolvedValue({
          id_verifications: [
            { status: 'Approved', portrait_image: 'https://didit.me/id.jpg' },
          ],
        }),
    };
    const downloader = { download: jest.fn() };
    const service = new BiometricLivenessImageService(
      didit as never,
      downloader as never,
      {} as never,
    );
    await expect(service.store(attempt)).rejects.toThrow(
      'Didit no entregó la captura',
    );
    expect(downloader.download).not.toHaveBeenCalled();
  });

  it('nombra la captura de la prueba de vida, no la INE, cuando la descarga falla', async () => {
    const didit = {
      getSessionDecision: jest.fn().mockResolvedValue({
        liveness_checks: [
          { status: 'Approved', reference_image: 'https://didit.me/live.jpg' },
        ],
      }),
    };
    const downloader = {
      download: jest
        .fn()
        .mockRejectedValue(
          new Error(
            'No se pudieron procesar las imágenes de la INE verificada: la imagen retrato respondió HTTP 500.',
          ),
        ),
    };
    const minio = { putSensitiveObject: jest.fn() };
    const service = new BiometricLivenessImageService(
      didit as never,
      downloader as never,
      minio as never,
    );

    await expect(service.store(attempt)).rejects.toThrow(
      'No se pudo descargar la captura de la prueba de vida de la firma biométrica (intento a-1)',
    );
    expect(minio.putSensitiveObject).not.toHaveBeenCalled();
  });
});
