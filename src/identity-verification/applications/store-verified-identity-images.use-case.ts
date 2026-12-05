import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserEntity } from 'src/user/entities/user.entity';
import { PersonalInformationEntity } from 'src/user/entities/personal-information.entity';
import { MinioService } from 'src/common/minio/minio.service';
import { BUCKET_TYPES_ENUM } from 'src/common/minio/enums/bucket-types.enum';
import { IDENTITY_DOCUMENT_TYPE_ENUM } from 'src/user/enums/identity-document-type.enum';
import {
  extractIdentityDocumentImageUrls,
  toIdentityDocumentType,
  type IdentityDocumentImageUrls,
} from '../didit/didit-identity-images';
import {
  DiditMediaDownloaderService,
  type DownloadedIdentityImage,
} from '../didit/didit-media-downloader.service';
import { IdentityDocumentImagesProcessingException } from '../exceptions/identity-verification.exceptions';

export interface StoreVerifiedIdentityImagesInput {
  /** Usuario cuya identidad aprobó Didit. */
  userId: string;
  /** Intento local (`identity_verifications.id`) que se aprobó. */
  verificationId: string;
  /** `decision` del webhook de Didit, con las URLs de las imágenes. */
  decision: Record<string, unknown> | null;
}

/**
 * Guarda en el bucket privado las imágenes del documento de identidad que Didit verificó (frontal
 * y trasera de la INE, o la página de datos del pasaporte), y deja sus llaves y el tipo de
 * documento en `personal_information`.
 *
 * @remarks
 * Flujo:
 *
 * 1. Resuelve la información personal del usuario.
 * 2. Si ya tiene las llaves de ESTE intento, termina: es un reintento del webhook.
 * 3. Extrae del veredicto las URLs y el tipo de documento, y decide qué imágenes exige
 *    (`resolveIdentityDocumentToStore`); si falta alguna, falla.
 * 4. Descarga y valida cada una (host, protocolo, tipo, tamaño y bytes mágicos).
 * 5. Las sube a `identity-documents` y, sólo con TODAS guardadas, actualiza llaves y tipo.
 *
 * **Llaves deterministas por intento**: `{personalInformationId}/{verificationId}/front.jpg`. Dos
 * UUID y nada del titular. Un reintento que falló a medias sobrescribe los mismos objetos en vez
 * de dejar huérfanos, y un intento YA guardado no se vuelve a descargar ni a sobrescribir. Un
 * intento NUEVO (el usuario volvió a verificarse) escribe bajo su propio prefijo y sólo entonces
 * pasa a ser la INE vigente.
 *
 * **No registra URLs, llaves, contenido ni datos del titular**: sólo el id del intento. Los bytes
 * descargados se borran de memoria en cuanto se suben.
 */
@Injectable()
export class StoreVerifiedIdentityImagesUseCase {
  private readonly logger = new Logger(StoreVerifiedIdentityImagesUseCase.name);

  constructor(
    @InjectRepository(UserEntity)
    private readonly userRepository: Repository<UserEntity>,
    @InjectRepository(PersonalInformationEntity)
    private readonly personalInformationRepository: Repository<PersonalInformationEntity>,
    private readonly mediaDownloader: DiditMediaDownloaderService,
    private readonly minioService: MinioService,
  ) {}

  /**
   * Descarga, guarda y enlaza las imágenes del documento de identidad de una identidad aprobada.
   *
   * @param input - Usuario, intento aprobado y veredicto de Didit.
   * @returns Nada; si regresa, las llaves de este intento y el tipo de documento quedaron guardados.
   *
   * @throws {IdentityDocumentImagesProcessingException} Si el usuario no tiene información personal,
   *   el veredicto no trae las imágenes que exige su tipo (dos caras de INE, o la página de datos
   *   del pasaporte), alguna no se puede descargar o validar, o no se pueden guardar en MinIO. No
   *   deja llaves a medias: sin todas guardadas no se actualiza nada.
   *
   * @example
   * ```ts
   * await storeVerifiedIdentityImages.execute({ userId, verificationId: attempt.id, decision });
   * ```
   */
  async execute(input: StoreVerifiedIdentityImagesInput): Promise<void> {
    const personalInformation = await this.findPersonalInformation(
      input.userId,
    );
    const keyPrefix = `${personalInformation.id}/${input.verificationId}/`;

    if (isAlreadyStored(personalInformation, keyPrefix)) {
      this.logger.log(
        `Las imágenes del documento de identidad de la verificación ${input.verificationId} ya estaban guardadas; no se vuelven a descargar.`,
      );
      return;
    }

    const plan = resolveIdentityDocumentToStore(
      extractIdentityDocumentImageUrls(input.decision),
    );

    if (plan.unrecognizedDocumentType) {
      // El tipo no es dato del titular ("Driver's License"…): se puede registrar.
      this.logger.warn(
        `Didit reportó el tipo de documento "${plan.unrecognizedDocumentType}" en la verificación ${input.verificationId}; se guardan sus imágenes sin tipo y el sellado de firma simple lo rechazará.`,
      );
    }

    const [front, back] = await this.downloadImages(
      plan.frontUrl,
      plan.backUrl,
    );
    const frontImageKey = `${keyPrefix}front.${front.extension}`;
    const backImageKey = back ? `${keyPrefix}back.${back.extension}` : null;

    try {
      await this.minioService.putSensitiveObject(
        BUCKET_TYPES_ENUM.IDENTITY_DOCUMENTS,
        frontImageKey,
        front.content,
        front.contentType,
      );
      if (back && backImageKey) {
        await this.minioService.putSensitiveObject(
          BUCKET_TYPES_ENUM.IDENTITY_DOCUMENTS,
          backImageKey,
          back.content,
          back.contentType,
        );
      }
    } catch (error) {
      throw new IdentityDocumentImagesProcessingException(
        `no se pudieron guardar en el almacenamiento privado (${
          error instanceof Error ? error.message : 'error desconocido'
        })`,
      );
    } finally {
      front.content.fill(0);
      back?.content.fill(0);
    }

    // Un pasaporte deja la trasera en `null`: la de una INE anterior ya no es el documento vigente.
    await this.personalInformationRepository.update(personalInformation.id, {
      frontImageKey,
      backImageKey,
      identityDocumentType: plan.documentType,
    });

    this.logger.log(
      `Imágenes del documento de identidad (${plan.documentType ?? 'tipo no reconocido'}) de la verificación ${input.verificationId} guardadas en el almacenamiento privado.`,
    );
  }

  /**
   * Información personal del usuario con sus llaves actuales, que no se cargan por defecto.
   *
   * @param userId - Usuario aprobado.
   * @returns La fila con `id`, `frontImageKey` y `backImageKey`.
   *
   * @throws {IdentityDocumentImagesProcessingException} Si el usuario o su información personal no existen.
   *
   * @example
   * ```ts
   * const personalInformation = await this.findPersonalInformation('user-1');
   * ```
   */
  private async findPersonalInformation(
    userId: string,
  ): Promise<PersonalInformationEntity> {
    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: { id: true, personalInformationId: true },
    });

    const personalInformation = user?.personalInformationId
      ? await this.personalInformationRepository.findOne({
          where: { id: user.personalInformationId },
          select: {
            id: true,
            frontImageKey: true,
            backImageKey: true,
            identityDocumentType: true,
          },
        })
      : null;

    if (!personalInformation) {
      throw new IdentityDocumentImagesProcessingException(
        'el usuario no tiene información personal registrada',
      );
    }

    return personalInformation;
  }

  /**
   * Descarga las caras en paralelo; si una falla, borra la otra antes de propagar el error.
   *
   * @param frontUrl - URL de la cara frontal (o de la página de datos del pasaporte).
   * @param backUrl - URL de la cara trasera, o `null` si no se guarda (pasaporte).
   * @returns Las imágenes validadas, en orden frontal y trasera; la trasera `null` si no se pidió.
   *
   * @throws {IdentityDocumentImagesProcessingException} El primer fallo de descarga o validación.
   *
   * @example
   * ```ts
   * const [front, back] = await this.downloadImages(plan.frontUrl, plan.backUrl);
   * ```
   */
  private async downloadImages(
    frontUrl: string,
    backUrl: string | null,
  ): Promise<[DownloadedIdentityImage, DownloadedIdentityImage | null]> {
    const [front, back] = await Promise.allSettled([
      this.mediaDownloader.download(frontUrl, 'frontal'),
      backUrl
        ? this.mediaDownloader.download(backUrl, 'trasera')
        : Promise.resolve(null),
    ]);

    if (front.status === 'fulfilled' && back.status === 'fulfilled') {
      return [front.value, back.value];
    }

    [front, back].forEach((result) => {
      if (result.status === 'fulfilled') {
        result.value?.content.fill(0);
      }
    });

    throw front.status === 'rejected'
      ? front.reason
      : (back as PromiseRejectedResult).reason;
  }
}

/** Qué imágenes del documento verificado se guardan y con qué tipo. */
export interface IdentityDocumentStoragePlan {
  /** Tipo con el que queda la ficha; `null` si Didit reportó uno que no reconocemos. */
  documentType: IDENTITY_DOCUMENT_TYPE_ENUM | null;
  /** URL de la cara frontal o de la página de datos del pasaporte. */
  frontUrl: string;
  /** URL de la cara trasera; `null` en un pasaporte. */
  backUrl: string | null;
  /** `document_type` crudo de Didit cuando no se reconoce, para el aviso en el log. */
  unrecognizedDocumentType: string | null;
}

/**
 * Decide qué imágenes de una verificación aprobada se guardan, según el tipo de documento que
 * reportó Didit.
 *
 * - **Pasaporte:** exige la página de datos (la imagen frontal) y no guarda trasera.
 * - **INE o tipo ausente:** exige frontal y trasera. Sin `document_type` se asume INE, que es lo
 *   único que aceptaba el flujo hasta ahora (y lo que envía el doble de Didit de las e2e).
 * - **Tipo no reconocido** (licencia, permiso de residencia…): exige las dos caras, como antes, pero
 *   la ficha queda sin tipo y el sellado de firma simple la rechaza con un error explícito.
 *
 * @param urls - Imágenes y tipo extraídos del veredicto.
 * @returns El plan de guardado.
 *
 * @throws {IdentityDocumentImagesProcessingException} Si falta una imagen que el tipo exige.
 *
 * @example
 * ```ts
 * resolveIdentityDocumentToStore({ front: 'https://…/p.jpg', back: null, documentType: 'Passport' });
 * // { documentType: 'PASSPORT', frontUrl: 'https://…/p.jpg', backUrl: null, unrecognizedDocumentType: null }
 * ```
 */
export function resolveIdentityDocumentToStore(
  urls: IdentityDocumentImageUrls,
): IdentityDocumentStoragePlan {
  const recognized = toIdentityDocumentType(urls.documentType);

  if (recognized === IDENTITY_DOCUMENT_TYPE_ENUM.PASSPORT) {
    if (!urls.front) {
      throw new IdentityDocumentImagesProcessingException(
        'el veredicto aprobado no incluye la imagen de la página de datos del pasaporte',
      );
    }
    return {
      documentType: IDENTITY_DOCUMENT_TYPE_ENUM.PASSPORT,
      frontUrl: urls.front,
      backUrl: null,
      unrecognizedDocumentType: null,
    };
  }

  if (!urls.front || !urls.back) {
    throw new IdentityDocumentImagesProcessingException(
      'el veredicto aprobado no incluye las imágenes frontal y trasera de la INE',
    );
  }

  const unrecognizedDocumentType =
    !recognized && urls.documentType ? urls.documentType : null;

  return {
    documentType: unrecognizedDocumentType
      ? null
      : IDENTITY_DOCUMENT_TYPE_ENUM.NATIONAL_ID,
    frontUrl: urls.front,
    backUrl: urls.back,
    unrecognizedDocumentType,
  };
}

/**
 * Indica si la ficha ya tiene guardadas las imágenes de ESTE intento: la frontal y, salvo en un
 * pasaporte, la trasera, ambas bajo el prefijo del intento.
 *
 * @param personalInformation - Ficha con sus llaves y tipo cargados.
 * @param keyPrefix - `{personalInformationId}/{verificationId}/`.
 * @returns `true` si es un reintento del webhook que no hay que volver a descargar.
 *
 * @example
 * ```ts
 * isAlreadyStored({ frontImageKey: 'p/v/front.jpg', backImageKey: null, identityDocumentType: 'PASSPORT' }, 'p/v/'); // true
 * ```
 */
export function isAlreadyStored(
  personalInformation: Pick<
    PersonalInformationEntity,
    'frontImageKey' | 'backImageKey' | 'identityDocumentType'
  >,
  keyPrefix: string,
): boolean {
  if (!personalInformation.frontImageKey?.startsWith(keyPrefix)) {
    return false;
  }
  return (
    personalInformation.identityDocumentType ===
      IDENTITY_DOCUMENT_TYPE_ENUM.PASSPORT ||
    Boolean(personalInformation.backImageKey?.startsWith(keyPrefix))
  );
}
