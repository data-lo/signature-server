// NestJS core
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

// TypeORM
import { FindOptionsRelations, IsNull, Raw, Repository } from 'typeorm';

// Entities
import { DocumentEntity } from './entities/document.entity';
import { CloseBiometricReservationsUseCase } from 'src/billing/credits/close-biometric-reservations.use-case';
import { DOCUMENT_CLOSURE_REASON_ENUM } from 'src/billing/enums/document-closure-reason.enum';
import { CollaboratorEntity } from './entities/collaborator.entity';
import { UserEntity } from 'src/user/entities/user.entity';
import { BiometricSignatureAttemptEntity } from 'src/biometric-signature/entities/biometric-signature-attempt.entity';
import { BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM } from 'src/biometric-signature/enums/biometric-signature-attempt-status.enum';
import { SIGNING_CREDENTIAL_STATUS_ENUM } from 'src/user/enums/signing-credential-status.enum';

// DTOs

// Enums
import { DOCUMENT_STATUS_ENUM } from './enum/document-status.enum';
import { COLABORATOR_TYPE_ENUM } from './enum/colaborator-type.enum';
import { COLLABORATOR_STATUS_ENUM } from './enum/collaborator-status.enum';
import { SIGNATURE_TYPE_ENUM } from './enum/signature-type.enum';
import { stampsVerificationQr } from './utils/verification-qr-stamp.util';
import { BUCKET_TYPES_ENUM } from 'src/common/minio/enums/bucket-types.enum';

// Interfaces & payloads
import { BaseResponse } from 'src/interfaces/api-response.dto';
import { DEFAULT_COORDINATES } from 'src/common/document-signing/interfaces/default-signing-coordinates.interface';
import { SignatureCoordinates } from 'src/common/document-signing/interfaces/signature-coordinates.interface';
import type {
  LegacySignatureCoordinates,
  SignaturePositionRecord,
} from 'src/signature/entities/simple-signature.entity';

// Services
import { MinioService } from '../common/minio/minio.service';
import { HashService } from '../common/hash/hash.service';
import { UserService } from '../user/user.service';
import { PdfSignatureService } from 'src/common/document-signing/document-signing.service';
import { SignatureService } from 'src/signature/signature.service';
import { EmailService } from 'src/common/email/email.service';
import { AuditService } from 'src/audit/audit.service';
import { DocumentEventsProducer } from 'src/kafka/document-events.producer';
import { PublicSignerData } from './interfaces/responses/document-public-view-response';
import { AccountMemberService } from 'src/account/account-member.service';
import { computeFinalDocumentDigest } from './utils/final-document-digest.util';
import { recordFinalDocumentDigest } from './utils/record-final-document-digest.util';
import { DocumentFinalDigestEntity } from './entities/document-final-digest.entity';
import { FINAL_DOCUMENT_DIGEST_SOURCE_ENUM } from './enum/final-document-digest-source.enum';
import { getNextPendingSigner } from './utils/next-signer.util';
import { sendToEachAddress } from './utils/send-to-each-address.util';
import {
  collaboratorDisplayName,
  collaboratorEmail,
} from './utils/collaborator-display.util';
import { isAdvancedSignatureDocument } from './utils/advanced-signature-document.util';
import { toIsoStringOrNull } from './utils/iso-date.util';
import {
  buildAdvancedSignatureUrl,
  buildPublicDocumentUrl,
} from './utils/document-access-url.util';
import { SignatureValidationFailedException } from './exceptions/signing-validation.exceptions';
import { SigningLinkService } from 'src/signing-invitation/signing-link.service';
import { ReminderScheduleService } from './reminders/reminder-schedule.service';
import {
  SignatureQrService,
  type AdvancedSignatureQrData,
} from './services/signature-qr.service';
import { VerificationCodeService } from './verification-code.service';
import { VERIFICATION_EVENT_ENUM } from './enum/verification-event.enum';
import { GUEST_SIGNING_ACCESS_PURPOSE_ENUM } from './enum/guest-signing-access-purpose.enum';
import { revokeOpenGuestSigningAccesses } from './services/guest-signing-access.service';
import { MAX_EFIRMA_FILE_SIZE_BYTES } from 'src/common/constants/file-upload.constants';
import { DocumentTransactionService } from './document-transaction.service';
import { EfirmaService } from 'src/efirma/efirma.service';
import type { SignatureResult } from 'src/efirma/interfaces/signature-result.interface';
import { SealingRequestSnapshotService } from './seal/services/sealing-request-snapshot.service';
import { RegisterDocumentSealingJobUseCase } from './seal/use-cases/register-document-sealing-job.use-case';
import { documentStatusForSealingJob } from './seal/utils/document-status-for-sealing-job.util';
import { toSealSignature } from './seal/mappers/advanced-signature-seal.mapper';
import { resolveSealingType } from './seal/utils/resolve-sealing-type.util';
import { SEALING_TYPE_ENUM } from './seal/enums/sealing-type.enum';
import { ACTIVE_SEALING_JOB_STATUSES } from './seal/enums/sealing-job-status.enum';
import type { SealingRequestSnapshotReference } from './seal/interfaces/sealing-request-snapshot.interface';
import type { SealingJobBlocker } from './seal/use-cases/register-document-sealing-job.use-case';
import { SummaryDocumentService } from './summary-document/summary-document.service';
import { AdvancedSummaryDocumentService } from './summary-document/advanced-summary-document.service';
import type { SummaryDocumentSigner } from './summary-document/interfaces/summary-document.interface';
import type { AdvancedSummaryDocumentSigner } from './summary-document/interfaces/advanced-summary-document.interface';
import type { SealDocumentDto } from './seal/dto/seal-document.dto';
import { SealEntity } from './seal/entities/seal.entity';
import { IncompleteSimpleSignatureDataException } from './seal/exceptions/seal.exceptions';
import { toConservationRecord } from './summary-document/conservation-record.util';
import {
  ADVANCED_SIGNATURE_BACKING_LABEL,
  ADVANCED_SIGNATURE_TYPE_LABEL,
  SIMPLE_SIGNATURE_BACKING_LABEL,
  SIMPLE_SIGNATURE_TYPE_LABEL,
} from './summary-document/signature-legal-text';
import {} from './seal/seal-artifacts';

const SIGNATURE_STAMP_VERTICAL_GAP = 40;

/** .key/.cer suben por separado como multipart (no forman parte de SignDocumentDto). */
export interface AdvancedSignatureInput {
  password?: string;
  keyFile?: Express.Multer.File;
  cerFile?: Express.Multer.File;
}

/**
 * Distingue una posición en el shape nuevo (ratios 0-1, ver historia "Ubicación de firmas por
 * usuario") de una en el shape legacy (píxeles absolutos, pre-migración
 * `ArraySignatureCoordinates`) dentro del mismo arreglo `signatureCoordinates`.
 */
function isRatioSignaturePosition(
  position: SignaturePositionRecord | LegacySignatureCoordinates,
): position is SignaturePositionRecord {
  return 'xRatio' in position;
}

/**
 * Capacidades reutilizables del dominio de documentos.
 *
 * Acá no vive ningún flujo de endpoint: cada acción de negocio —crear, enviar a autorización,
 * firmar, rechazar, cancelar— es un caso de uso de `applications/`, y lo que queda en este
 * servicio son las piezas que esos casos de uso comparten:
 *
 *  - resolver documentos y colaboradores (`findOne`, `resolveMyCollaborator`,
 *    `findOrLinkMySignerCollaborator`, `findMySignerCollaborator`),
 *  - decidir el bucket de cada archivo (`resolveDocumentBucket`, `getDocumentMinioURL`); quién
 *    puede ver o archivar un documento ya no se decide aquí sino en `DocumentReadAccessService`,
 *    contra los permisos de la cuenta,
 *  - firmar con e.firma y congelar la rúbrica del momento (`validateAndSignWithEfirma`,
 *    `snapshotSignatureImage`),
 *  - estampar el PDF, anexar la hoja de firmas y registrar el trabajo de sellado
 *    (`stampSignaturesOnto`, `attachSignaturesSheet`, `finalizeSignedDocument`),
 *  - avisar por correo (`notifyNextSigner`, `sendCompletionEmails`).
 *
 * Varias de ellas las usa más de un caso de uso —`findOrLinkMySignerCollaborator` la comparten
 * firmar y rechazar; `notifyNextSigner`, enviar a autorización y firmar—, y por eso viven acá y
 * no dentro de ninguno de ellos.
 */
@Injectable()
export class DocumentService {
  logger = new Logger(DocumentService.name);

  private readonly STATUS_BUCKET_MAP: Record<
    DOCUMENT_STATUS_ENUM,
    BUCKET_TYPES_ENUM
  > = {
    [DOCUMENT_STATUS_ENUM.CANCELLED]: BUCKET_TYPES_ENUM.CANCELLED_DOCUMENTS,
    [DOCUMENT_STATUS_ENUM.REJECTED]: BUCKET_TYPES_ENUM.REJECTED_DOCUMENTS,
    // Una vez firmado, lo que se sirve es la versión definitiva —documento + hoja de información
    // de firmas— y no la copia de `signed_documents`, que existe solo como insumo interno del
    // `signedHash` (ver `attachSignaturesSheet`). CANCELLATION_PENDING es un estado posterior a la
    // firma, así que muestra esa misma versión mientras se resuelve la solicitud de cancelación.
    // Los tres estados con todas las firmas sirven el PDF final, termine o no la certificación.
    // Mientras se certifica (`CERTIFICATION_PENDING`/`CERTIFICATION_FAILED`) ese objeto es el
    // documento firmado SIN hoja; al terminar el sellado el worker lo reemplaza por la versión con
    // la hoja de evidencia y las constancias (ver `finalizeSignedDocument`).
    [DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING]:
      BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
    [DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED]:
      BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
    [DOCUMENT_STATUS_ENUM.COMPLETED]: BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
    [DOCUMENT_STATUS_ENUM.CANCELLATION_PENDING]:
      BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
    [DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE]:
      BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
    // En espera de aprobación el archivo sigue siendo el original recién cargado: todavía no ha
    // entrado a firma, así que vive en el mismo bucket que un documento creado.
    [DOCUMENT_STATUS_ENUM.PENDING_APPROVAL]:
      BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
    [DOCUMENT_STATUS_ENUM.CREATED]: BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
    [DOCUMENT_STATUS_ENUM.EXPIRED]: BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
  };

  constructor(
    @InjectRepository(DocumentEntity)
    private readonly documentRepository: Repository<DocumentEntity>,
    @InjectRepository(CollaboratorEntity)
    private readonly collaboratorRepository: Repository<CollaboratorEntity>,
    private readonly minioService: MinioService,
    private readonly hashService: HashService,
    private readonly userService: UserService,
    private readonly documentSigningSerivice: PdfSignatureService,
    private readonly signatureService: SignatureService,
    private readonly emailService: EmailService,
    private readonly auditService: AuditService,
    private readonly documentEventsProducer: DocumentEventsProducer,
    private readonly accountMemberService: AccountMemberService,
    private readonly verificationCodeService: VerificationCodeService,
    private readonly documentTransactionService: DocumentTransactionService,
    private readonly efirmaService: EfirmaService,
    private readonly sealingRequestSnapshots: SealingRequestSnapshotService,
    private readonly registerSealingJob: RegisterDocumentSealingJobUseCase,
    private readonly summaryDocumentService: SummaryDocumentService,
    private readonly advancedSummaryDocumentService: AdvancedSummaryDocumentService,
    private readonly signatureQrService: SignatureQrService,
    private readonly signingLinks: SigningLinkService,
    private readonly closeBiometricReservations: CloseBiometricReservationsUseCase,
    private readonly reminderSchedules: ReminderScheduleService,
  ) {}

  async getCollaboratorNames(documentId: string): Promise<{
    signers: string[];
    witnesses: string[];
    reviewers: string[];
  }> {
    const collaborators = await this.collaboratorRepository.find({
      where: { documentId },
      relations: { account: { user: true } },
      order: { signingOrder: 'ASC' },
    });

    const byType = (type: COLABORATOR_TYPE_ENUM) =>
      collaborators
        .filter((c) => c.colaboratorType === type)
        .map(collaboratorDisplayName);

    return {
      signers: byType(COLABORATOR_TYPE_ENUM.SIGNER),
      witnesses: byType(COLABORATOR_TYPE_ENUM.WITNESS),
      reviewers: byType(COLABORATOR_TYPE_ENUM.REVIEWER),
    };
  }

  /**
   * Tipo de firma del documento (`SIMPLE` / `FIEL`) para el listado, o `null` si no se puede
   * determinar — lo consume la columna "Tipo de firma" de las tablas del frontend.
   *
   * El tipo no vive en `DocumentEntity` sino en cada SIGNER: es una decisión del documento que
   * `CreateDocumentSignatureFlowUseCase` copia igual a todos sus firmantes al crearlo, así que basta con
   * mirarlos. Los colaboradores ya vienen en el mismo query del listado, así que esto no agrega
   * ninguna consulta.
   *
   * Se exige que todos coincidan en vez de tomar el primero: los documentos del endpoint viejo
   * (`POST /document`) nunca asignaron tipo, y un `null` explícito es información honesta —el
   * frontend muestra un guion— mientras que el tipo del primer firmante sería una suposición.
   */
  resolveDocumentSignatureType(
    collaborators: CollaboratorEntity[] | undefined,
  ): SIGNATURE_TYPE_ENUM | null {
    const signatureTypes = new Set(
      (collaborators ?? [])
        .filter((c) => c.colaboratorType === COLABORATOR_TYPE_ENUM.SIGNER)
        .map((c) => c.signatureType)
        .filter((type): type is SIGNATURE_TYPE_ENUM => Boolean(type)),
    );

    return signatureTypes.size === 1 ? [...signatureTypes][0] : null;
  }

  /**
   * Colaborador que corresponde al usuario autenticado dentro de un documento, para operaciones
   * de LECTURA.
   *
   * Se resuelve primero por cuenta vinculada y, si no hay, por email (case-insensitive) contra
   * las invitaciones que todavía no tienen `accountId`.
   *
   * Bug corregido: solo se emparejaba por `accountId`, pero ese campo permanece en null hasta que
   * el firmante entra por el enlace del correo (`/access-document` → linkPendingCollaboratorAccount).
   * Como el listado (`GET /document`) empareja también por email, el usuario veía entre los
   * documentos que requieren su firma algunos que el detalle le rechazaba con 403 — quedaba
   * atascado si llegaba por la navegación en vez del correo. Emparejar por email aquí no amplía el modelo de seguridad:
   * `sign()`/`reject()` ya identifican al firmante exactamente así (ver
   * findOrLinkMySignerCollaborator), y el email de la cuenta está verificado por OTP en el
   * registro.
   *
   * Sigue sin vincular nada (ver historia "Vinculación del documento debe postergarse hasta el
   * inicio de sesión y validación de RFC"): una lectura no puede tener el efecto secundario de
   * asociar la cuenta: eso sigue siendo una acción explícita de AccessDocumentView/useLogin, o
   * perezosa dentro de sign()/reject().
   */
  async resolveMyCollaborator(
    collaborators: CollaboratorEntity[],
    currentUserId: string,
  ): Promise<CollaboratorEntity | undefined> {
    const linked = collaborators.find(
      (c) => c.account?.userId === currentUserId,
    );
    if (linked) {
      return linked;
    }

    const pendingInvitations = collaborators.filter((c) => !c.accountId);
    if (pendingInvitations.length === 0) {
      return undefined;
    }

    const user = await this.userService.findOne(currentUserId);
    const userEmail = user.email?.toLowerCase();

    return pendingInvitations.find(
      (c) => Boolean(c.email) && c.email!.toLowerCase() === userEmail,
    );
  }

  /**
   * Vincula al usuario autenticado como Collaborator de un documento al que fue invitado solo
   * por email (accountId todavía null) — ver historia "Notificación por Email para Firma
   * Simple y Vinculación de Cuenta". Empareja por email (case-insensitive) porque, mientras el
   * colaborador no tiene accountId, el email es la única señal disponible para identificarlo.
   *
   * Dos callers:
   *  - PATCH /document/:id/link-collaborator (Casos B/C: recién completado registro/login desde
   *    el enlace del correo, el frontend lo llama explícitamente antes de redirigir al documento).
   *  - sign() (Caso A: sesión ya activa al llegar desde el enlace — vinculación perezosa).
   *
   * No lanza si no hay nada que vincular (`linked: false`): no tener una invitación pendiente
   * con ese email no es un error, es el caso normal para cualquier documento sin este flujo.
   *
   * Reglas (historia "Autorización de invitado para Firma Avanzada con y sin cuenta"):
   *  - El correo es el de la CUENTA autenticada, nunca uno que mande el cliente, y tiene que estar
   *    verificado. Se compara exacto sin distinguir mayúsculas: antes era un `ILIKE`, en el que
   *    `_` y `%` del correo actuaban como comodines y `ana_b@x.mx` reclamaba la invitación de
   *    `anaXb@x.mx`.
   *  - Sólo un colaborador PENDING: una firma ya resuelta como invitado no se reasigna a una
   *    cuenta después.
   *  - Nunca sustituye una cuenta ya vinculada: el `UPDATE` va condicionado a `account_id IS NULL`,
   *    así que de dos vinculaciones simultáneas sólo una gana.
   *  - En la misma transacción revoca los accesos de invitado sin cuenta de ese colaborador: desde
   *    ahora firma con su cuenta, y un token público que ya tuviera deja de servir.
   *
   * @param documentId - Documento de la invitación.
   * @param currentUserId - Usuario autenticado (`sub` del JWT).
   * @returns `linked: true` si vinculó su cuenta personal a una invitación; `linked: false` si no
   *   había ninguna que le correspondiera o si otra petición la vinculó primero.
   *
   * @throws {NotFoundException} Si el usuario no existe o no tiene cuenta PERSONAL.
   *
   * @example
   * ```ts
   * const { data } = await documentService.linkPendingCollaboratorAccount('doc-1', 'user-1');
   * ```
   */
  async linkPendingCollaboratorAccount(
    documentId: string,
    currentUserId: string,
  ): Promise<BaseResponse<{ linked: boolean }>> {
    const notLinked = {
      success: true,
      message: 'No hay ninguna invitación pendiente para vincular',
      data: { linked: false },
    };

    const user = await this.userService.findOne(currentUserId);
    if (!user.email || user.isEmailVerified === false) {
      return notLinked;
    }

    const collaborator = await this.collaboratorRepository.findOne({
      where: {
        documentId,
        email: Raw((column) => `LOWER(${column}) = LOWER(:email)`, {
          email: user.email.trim(),
        }),
        accountId: IsNull(),
        colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
        status: COLLABORATOR_STATUS_ENUM.PENDING,
      },
      order: { signingOrder: 'ASC' },
    });

    if (!collaborator) {
      return notLinked;
    }

    const accountId =
      await this.accountMemberService.findPersonalAccountId(currentUserId);

    const linked = await this.collaboratorRepository.manager.transaction(
      async (manager) => {
        const claim = await manager.getRepository(CollaboratorEntity).update(
          {
            id: collaborator.id,
            accountId: IsNull(),
            status: COLLABORATOR_STATUS_ENUM.PENDING,
          },
          { accountId },
        );
        if (claim.affected !== 1) {
          return false;
        }

        await revokeOpenGuestSigningAccesses(
          manager,
          collaborator.id,
          GUEST_SIGNING_ACCESS_PURPOSE_ENUM.GUEST_ADVANCED_SIGNATURE_ACCESS,
        );
        return true;
      },
    );

    if (!linked) {
      return notLinked;
    }

    return {
      success: true,
      message: 'Cuenta vinculada correctamente al documento',
      data: { linked: true },
    };
  }

  /**
   * Resuelve `myParticipant` (+ el arreglo completo de firmantes) para un documento, e intenta
   * vincular al usuario autenticado por email si todavía no aparece como colaborador — Caso A de
   * "Notificación por Email para Firma Simple y Vinculación de Cuenta": llegó ya autenticado
   * desde el enlace del correo, con su fila de Collaborator aún sin accountId.
   *
   * Bug corregido: antes solo sign() tenía este comportamiento — reject() (y por extensión
   * cualquier firmante que llegara ya autenticado y su primera acción fuera rechazar, no firmar)
   * se topaba con un ForbiddenException aunque su email sí coincidiera con una invitación
   * pendiente. Compartir esta resolución entre ambos flujos cierra esa asimetría.
   */
  async findOrLinkMySignerCollaborator(
    documentId: string,
    currentUserId: string,
    relations: FindOptionsRelations<CollaboratorEntity>,
  ): Promise<{
    signerCollaborators: CollaboratorEntity[];
    myParticipant: CollaboratorEntity | undefined;
  }> {
    let signerCollaborators = await this.collaboratorRepository.find({
      where: { documentId, colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER },
      relations,
      order: { signingOrder: 'ASC' },
    });

    let myParticipant = signerCollaborators.find(
      (c) => c.account?.userId === currentUserId,
    );

    if (!myParticipant) {
      const linkResult = await this.linkPendingCollaboratorAccount(
        documentId,
        currentUserId,
      );
      if (linkResult.data.linked) {
        signerCollaborators = await this.collaboratorRepository.find({
          where: { documentId, colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER },
          relations,
          order: { signingOrder: 'ASC' },
        });
        myParticipant = signerCollaborators.find(
          (c) => c.account?.userId === currentUserId,
        );
      }
    }

    return { signerCollaborators, myParticipant };
  }

  /**
   * Bucket del que se sirve un documento. Es `STATUS_BUCKET_MAP` más la única excepción que el
   * estatus por sí solo no alcanza a expresar: un documento PENDING en el que ya firmó alguien se
   * sirve desde la vista previa con esas firmas estampadas, no desde el original (historia
   * "Actualizar el previsualizador con el avance de firmas"). Mientras no haya firmado nadie no
   * existe vista previa que servir, así que sigue el original.
   *
   * Toda ruta de lectura pasa por acá para que no puedan discrepar entre sí sobre qué versión del
   * archivo le corresponde a un documento.
   */
  resolveDocumentBucket(document: {
    status: DOCUMENT_STATUS_ENUM;
    completedSignersCount?: number | null;
  }): BUCKET_TYPES_ENUM {
    if (
      document.status === DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE &&
      (document.completedSignersCount ?? 0) > 0
    ) {
      return BUCKET_TYPES_ENUM.PARTIALLY_SIGNED_DOCUMENTS;
    }

    return (
      this.STATUS_BUCKET_MAP[document.status] ??
      BUCKET_TYPES_ENUM.CREATED_DOCUMENTS
    );
  }

  /**
   * Genera y retorna la URL segura del archivo en Minio según el estatus del documento.
   *
   * `asAttachment` es lo que distingue descargar de previsualizar, y las dos cosas salen de esta
   * misma ruta. Al descargar, el archivo se nombra con `file_name` —el nombre configurado del
   * documento, el que el usuario reconoce— en vez de con la clave del objeto, que es un UUID. Al
   * previsualizar no se manda nada: una cabecera `attachment` haría que el visor se descargara el
   * PDF en lugar de mostrarlo.
   *
   * El nombre lo resuelve el backend y no el cliente a propósito: es el que está guardado, viaja
   * firmado dentro de la URL, y así ninguna pantalla puede bautizar el archivo por su cuenta.
   */
  async getDocumentMinioURL(
    documentId: string,
    { asAttachment = false }: { asAttachment?: boolean } = {},
  ) {
    try {
      const document = await this.findOne(documentId);
      const bucket = this.resolveDocumentBucket(document);
      /**
       * La rama de previsualización llama EXACTAMENTE como siempre, con dos argumentos. No es
       * cosmético: `getFile` recibe el nombre de descarga en su cuarto parámetro, y pasarlo como
       * `undefined` en el camino del visor volvería vacuas las pruebas que verifican que un
       * documento firmado nunca se sirve desde el bucket equivocado —un `not.toHaveBeenCalledWith`
       * de dos argumentos deja de poder fallar en cuanto la llamada real tiene cuatro—.
       */
      const fileResponse = asAttachment
        ? await this.minioService.getFile(
            document.objectKey,
            bucket,
            undefined,
            document.fileName,
          )
        : await this.minioService.getFile(document.objectKey, bucket);

      return fileResponse;
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      throw new Error(`Error obteniendo URL del Documento: ${error}`);
    }
  }

  /**
   * Firmante de un documento TODAVÍA PENDIENTE: solo su nombre. Los demás campos van en null a
   * propósito y no se omiten del objeto, para que el frontend tenga una sola forma que renderizar
   * en los dos estados.
   */
  toPendingPublicSigner(collaborator: CollaboratorEntity): PublicSignerData {
    return {
      id: collaborator.id,
      name: collaboratorDisplayName(collaborator),
      signatureType: null,
      signatureTypeLabel: '',
      legalBacking: '',
      ipAddress: '',
      signedAt: null,
      otpCode: null,
      certificateSerialNumber: null,
      electronicSignature: null,
    };
  }

  /**
   * Firmante de un documento COMPLETADO, con la evidencia que corresponde a su tipo de firma.
   *
   * Es la misma evidencia que ya imprime la hoja de firmas anexada al PDF (ver `toSummarySigner` /
   * `toAdvancedSummarySigner`), campo por campo — esta pantalla es la versión consultable de esa
   * hoja, no una segunda fuente de verdad con criterios propios.
   *
   * Los campos exclusivos del otro tipo se devuelven en `null`, nunca en cadena vacía: es lo que
   * permite al frontend ocultar el renglón entero en vez de pintarlo sin valor.
   *
   * La geolocalización del firmante ya no viaja en esta respuesta (historia "Ocultar
   * geolocalización en hojas de firma y vistas públicas", ver `PublicSignerData`): la hoja dejó de
   * imprimirla y esta ruta —que abre cualquiera con el id, sin sesión— era el último lugar donde
   * seguía publicándose. Se sigue guardando en `collaborator.geolocation` como evidencia.
   */
  async toCompletedPublicSigner(
    documentId: string,
    collaborator: CollaboratorEntity,
  ): Promise<PublicSignerData> {
    const advancedSignature = collaborator.advancedSignature;

    if (collaborator.signatureType === SIGNATURE_TYPE_ENUM.BIOMETRIC) {
      const attempt = await this.documentRepository.manager
        .getRepository(BiometricSignatureAttemptEntity)
        .findOne({
          where: {
            documentId,
            collaboratorId: collaborator.id,
            status: BIOMETRIC_SIGNATURE_ATTEMPT_STATUS_ENUM.APPROVED,
          },
          order: { completedAt: 'DESC' },
        });
      let imageBase64: string | null = null;
      if (attempt?.livenessImageKey) {
        const bytes = await this.minioService.getSensitiveObject(
          BUCKET_TYPES_ENUM.IDENTITY_DOCUMENTS,
          attempt.livenessImageKey,
        );
        try {
          imageBase64 = bytes.toString('base64');
        } finally {
          bytes.fill(0);
        }
      }
      return {
        id: collaborator.id,
        name: collaboratorDisplayName(collaborator),
        signatureType: SIGNATURE_TYPE_ENUM.BIOMETRIC,
        signatureTypeLabel: 'Firma biométrica',
        legalBacking: SIMPLE_SIGNATURE_BACKING_LABEL,
        ipAddress: collaborator.ipAddress,
        signedAt: toIsoStringOrNull(collaborator.resolvedAt),
        otpCode: null,
        certificateSerialNumber: null,
        electronicSignature: imageBase64,
      };
    }

    if (collaborator.signatureType === SIGNATURE_TYPE_ENUM.FIEL) {
      return {
        id: collaborator.id,
        // El nombre del certificado es el que el SAT tiene registrado para ese RFC — mismo criterio
        // que `getAdvancedSignaturePublicView` y que la hoja de evidencia avanzada.
        name:
          advancedSignature?.certificate?.name ??
          collaboratorDisplayName(collaborator),
        signatureType: SIGNATURE_TYPE_ENUM.FIEL,
        signatureTypeLabel: ADVANCED_SIGNATURE_TYPE_LABEL,
        legalBacking: ADVANCED_SIGNATURE_BACKING_LABEL,
        ipAddress: collaborator.ipAddress,
        // `advancedSignature.signedAt` es el momento real del firmado criptográfico; el del
        // colaborador es cuándo se registró en la base y solo sirve de respaldo.
        signedAt: toIsoStringOrNull(
          advancedSignature?.signedAt ?? collaborator.resolvedAt,
        ),
        otpCode: null,
        certificateSerialNumber:
          advancedSignature?.certificate?.serialNumber ?? null,
        electronicSignature: advancedSignature
          ? String(advancedSignature.signatureBase64)
          : null,
      };
    }

    return {
      id: collaborator.id,
      name: collaboratorDisplayName(collaborator),
      signatureType: SIGNATURE_TYPE_ENUM.SIMPLE,
      signatureTypeLabel: SIMPLE_SIGNATURE_TYPE_LABEL,
      legalBacking: SIMPLE_SIGNATURE_BACKING_LABEL,
      ipAddress: collaborator.ipAddress,
      signedAt: toIsoStringOrNull(collaborator.resolvedAt),
      // Evidencia de con qué código se acreditó su identidad. No siempre existe: la verificación
      // por OTP depende de `document.requiresVerification`, así que un documento que no la exigió
      // se completa sin código y el renglón simplemente no se muestra.
      otpCode: await this.verificationCodeService.findConsumedCode(
        documentId,
        collaborator.id,
        VERIFICATION_EVENT_ENUM.SIGN_DOCUMENT,
      ),
      certificateSerialNumber: null,
      electronicSignature: null,
    };
  }

  /** Busca un documento por su UUID y lanza NotFoundException si no existe. */
  async findOne(documentId: string): Promise<DocumentEntity> {
    const document = await this.documentRepository.findOne({
      where: { id: documentId },
    });
    if (!document) {
      throw new NotFoundException(
        `El documento con id ${documentId} no se encuentra`,
      );
    }
    return document;
  }

  /**
   * Manda las invitaciones de firma simple que quedaron en pausa mientras el documento esperaba
   * aprobación (historia "Implementar flujo de aprobación previo al proceso de firma").
   *
   * Reconstruye desde la base exactamente la misma lista que arma `CreateDocumentSignatureFlowUseCase`
   * al crear un documento sin aprobación: firmantes de firma SIMPLE de un documento sin orden, a
   * los que se invita de inmediato porque no hay turno que esperar. Los demás flujos no entran —
   * en un documento secuencial avisa `notifyNextSigner`, y la firma avanzada no usa este correo.
   *
   * Es best-effort por destinatario, igual que en la creación: un correo que falla no debe
   * impedir que salgan los demás ni deshacer la aprobación que ya quedó registrada.
   *
   * Cada invitación aceptada programa el primer recordatorio del firmante
   * (`ReminderScheduleService.scheduleAfterInvitation`, que decide si aplica y no lanza); una que
   * falla no programa nada.
   *
   * @param documentId - Documento recién aprobado.
   * @returns Nada.
   *
   * @throws Nada: los fallos de correo se registran en el log y no se propagan.
   *
   * @example
   * ```ts
   * await documentService.sendSimpleSignatureInvitations('doc-1');
   * ```
   */
  async sendSimpleSignatureInvitations(documentId: string): Promise<void> {
    const document = await this.findOne(documentId);

    if (document.isSequential) return;

    const signers = await this.collaboratorRepository.find({
      where: {
        documentId,
        colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
        status: COLLABORATOR_STATUS_ENUM.PENDING,
        signatureType: SIGNATURE_TYPE_ENUM.SIMPLE,
      },
    });

    for (const signer of signers) {
      if (!signer.email) continue;

      const accessUrl = await this.signingLinks.signerLink({
        document,
        collaboratorId: signer.id,
        email: signer.email,
      });
      try {
        await this.emailService.sendDocumentInvitationNotification(
          signer.email,
          collaboratorDisplayName(signer),
          document.fileName,
          accessUrl,
        );
      } catch (error) {
        this.logger.error(
          `Error enviando invitación de firma simple a ${signer.email} (documento ${documentId}): ${error}`,
        );
        continue;
      }

      await this.reminderSchedules.scheduleAfterInvitation({
        documentId,
        collaboratorId: signer.id,
      });
    }
  }

  /**
   * Avisa al creador de que su documento no fue autorizado.
   *
   * Reutiliza el correo de rechazo que ya existe —es el mismo hecho desde el punto de vista de
   * quien lo recibe: alguien se negó y aquí está el motivo— en vez de introducir una plantilla
   * nueva para distinguir quién se negó. Lo que sí distingue el sistema es el evento
   * (`document.approval_rejected` frente a `document.rejected`), que es donde esa diferencia
   * tiene consecuencias.
   *
   * **Sólo al creador.** A los firmantes no se les avisa porque nunca supieron que el documento
   * existía: con la aprobación pendiente no se les notificó nada.
   *
   * @param documentId - Documento cuya aprobación se negó.
   * @param resolutionNote - Comentario del reviewer, o `null` si no dejó ninguno.
   * @returns Nada.
   *
   * @throws {NotFoundException} (404) Si el documento o su creador no existen.
   *
   * @example
   * ```ts
   * await documentService.notifyCreatorOfApprovalRejection('doc-1', 'Falta el anexo B');
   * ```
   */
  async notifyCreatorOfApprovalRejection(
    documentId: string,
    resolutionNote: string | null,
  ): Promise<void> {
    const document = await this.findOne(documentId);
    const creator = await this.userService.findOne(document.createdBy);

    const reviewer = await this.collaboratorRepository.findOne({
      where: { documentId, colaboratorType: COLABORATOR_TYPE_ENUM.REVIEWER },
      relations: { account: { user: true } },
    });

    try {
      await this.emailService.sendDocumentRejectedNotification(
        creator.email,
        `${creator.firstName} ${creator.lastName}`,
        reviewer ? collaboratorDisplayName(reviewer) : 'El usuario aprobador',
        document.fileName,
        resolutionNote ?? 'No se indicó un motivo',
      );
    } catch (error) {
      this.logger.error(
        `Error notificando al creador el rechazo de aprobación del documento ${documentId}: ${error}`,
      );
    }
  }

  /**
   * Envía el correo de solicitud de firma al siguiente firmante pendiente en el orden establecido
   * y, si el envío se acepta, programa su primer recordatorio
   * (`ReminderScheduleService.scheduleAfterInvitation`, que decide si aplica y no lanza).
   *
   * @param documentId - Documento cuyo siguiente firmante se avisa.
   * @returns Nada; si no queda firmante pendiente no hace nada.
   *
   * @throws {NotFoundException} (404) Si el documento o su creador no existen.
   * @throws {InternalServerErrorException} Si SendGrid rechaza el envío (desde `EmailService`); en
   *   ese caso no se programa recordatorio.
   *
   * @example
   * ```ts
   * await documentService.notifyNextSigner('doc-1');
   * ```
   */
  async notifyNextSigner(documentId: string): Promise<void> {
    const signerCollaborators = await this.collaboratorRepository.find({
      where: { documentId, colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER },
      relations: { account: { user: true } },
    });
    const nextSigner = getNextPendingSigner(signerCollaborators);

    if (!nextSigner) return;

    const document = await this.findOne(documentId);
    const creator = await this.userService.findOne(document.createdBy);
    const signerEmail = collaboratorEmail(nextSigner);

    await this.emailService.sendDocumentPendingNotification(
      signerEmail,
      collaboratorDisplayName(nextSigner),
      creator.email,
      document.fileName,
      await this.signingLinks.signerLink({
        document,
        collaboratorId: nextSigner.id,
        email: signerEmail,
      }),
    );

    await this.reminderSchedules.scheduleAfterInvitation({
      documentId,
      collaboratorId: nextSigner.id,
    });
  }

  /**
   * Puerta de la firma Simple: sólo se puede firmar con `signingCredentialStatus` en CONFIGURED.
   *
   * Antes se comprobaba a mano que el usuario tuviera `signatureId` y que su fila de `signatures`
   * tuviera la rúbrica y la identificación cargadas. Eso reconstruía, mal y por separado, lo que
   * `signingCredentialStatus` ya sabe: una firma PNG subida no dice nada sobre si la identidad
   * del firmante quedó validada, así que un usuario con la rúbrica puesta pero con la
   * verificación rechazada pasaba este control. La credencial es una sola variable y ésta es la
   * única pregunta que hay que hacerle.
   *
   * No aplica a la firma avanzada: quien firma con e.firma acredita su identidad con el
   * certificado del SAT, y su equivalente es `validateAndSignWithEfirma`.
   */
  assertCanSignWithSimpleSignature(user: UserEntity): void {
    if (
      user.signingCredentialStatus === SIGNING_CREDENTIAL_STATUS_ENUM.CONFIGURED
    ) {
      return;
    }

    throw new BadRequestException(
      'Es necesario configurar tu identidad y firma para poder firmar con firma Simple.',
    );
  }

  /**
   * Valida el `.key`/`.cer`/contraseña de e.firma del firmante FIEL y ejecuta la firma
   * criptográfica sobre el documento actual. Delega toda la validación real (contraseña,
   * vigencia del certificado, cadena de confianza SAT, correspondencia llave/certificado) a
   * `EfirmaService.firmar` — este servicio nunca se expone como endpoint independiente, solo se
   * invoca aquí. Los errores de `EfirmaService` (422, mensajes claros en español) se propagan
   * tal cual, sin envolverlos. Después verifica la firma producida contra el PDF y su hash.
   *
   * @param document - Documento que se firma.
   * @param input - `.key`, `.cer` y contraseña.
   * @returns La firma, el certificado y la evidencia OCSP (si el SAT respondió).
   *
   * @throws {BadRequestException} Si faltan archivos o no tienen la extensión o el tamaño válidos.
   * @throws {UnprocessableEntityException} Si la e.firma no es válida o está revocada.
   * @throws {SignatureValidationFailedException} (422) Si la firma no corresponde al documento o a
   *   su hash.
   *
   * @example
   * ```ts
   * const result = await documentService.validateAndSignWithEfirma(document, { keyFile, cerFile, password });
   * ```
   */
  async validateAndSignWithEfirma(
    document: DocumentEntity,
    input: AdvancedSignatureInput | undefined,
  ): Promise<SignatureResult> {
    const { password, keyFile, cerFile } = input ?? {};

    if (!keyFile) {
      throw new BadRequestException(
        'Falta el archivo de la llave privada (.key)',
      );
    }
    if (!cerFile) {
      throw new BadRequestException('Falta el archivo del certificado (.cer)');
    }
    if (!password) {
      throw new BadRequestException('Falta la contraseña de la llave privada');
    }
    if (!keyFile.originalname.toLowerCase().endsWith('.key')) {
      throw new BadRequestException(
        'El archivo de la llave privada debe tener extensión .key',
      );
    }
    if (!cerFile.originalname.toLowerCase().endsWith('.cer')) {
      throw new BadRequestException(
        'El archivo del certificado debe tener extensión .cer',
      );
    }
    if (keyFile.size > MAX_EFIRMA_FILE_SIZE_BYTES) {
      throw new BadRequestException(
        `El archivo .key excede el tamaño máximo permitido (${Math.floor(MAX_EFIRMA_FILE_SIZE_BYTES / 1024)}KB)`,
      );
    }
    if (cerFile.size > MAX_EFIRMA_FILE_SIZE_BYTES) {
      throw new BadRequestException(
        `El archivo .cer excede el tamaño máximo permitido (${Math.floor(MAX_EFIRMA_FILE_SIZE_BYTES / 1024)}KB)`,
      );
    }

    const documentBuffer = await this.minioService.getFileInBytesFormat(
      document.objectKey,
      BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
    );

    const result = (await this.efirmaService.firmar(
      documentBuffer,
      cerFile.buffer,
      keyFile.buffer,
      password,
    )) as SignatureResult;

    /**
     * La firma recién producida se verifica contra el PDF firmado y su hash antes de registrarla:
     * que corresponda a la llave pública del certificado y que el PDF sea exactamente la versión
     * que se mostró (`originalHash`). Un documento anterior a esa columna sólo verifica la firma.
     */
    const verification = this.efirmaService.verificar(
      documentBuffer,
      document.originalHash ??
        this.efirmaService.calcularHashDocumento(documentBuffer),
      result.signatureBase64,
      result.certificate.certificatePem,
      result.signedAt,
    );
    if (!verification.firmaValida || !verification.hashCoincide) {
      throw new SignatureValidationFailedException();
    }

    return result;
  }

  /**
   * Copia la imagen de firma activa del usuario a un object key nuevo e inmutable en MinIO, y
   * retorna esa clave. Sólo se llama después de `assertCanSignWithSimpleSignature`, así que la
   * credencial ya está en CONFIGURED y la rúbrica existe. Ver docblock de
   * `CollaboratorEntity.signatureSnapshotObjectKey` para el porqué: sin este snapshot, el PDF
   * final quedaría vinculado a lo que sea que el usuario tenga en su perfil al momento en que
   * el ÚLTIMO firmante termine, no a lo que realmente firmó.
   */
  async snapshotSignatureImage(user: UserEntity): Promise<string> {
    const signature = await this.signatureService.findOne(
      user.signatureId as string,
    );
    const signatureBuffer = await this.minioService.getFileInBytesFormat(
      signature.signatureObjectKey,
      BUCKET_TYPES_ENUM.SIGNATURE_IMAGES,
    );
    const snapshot = await this.minioService.uploadObject(
      {
        file: signatureBuffer,
        name: 'signature-snapshot.png',
        mimetype: 'image/png',
      },
      BUCKET_TYPES_ENUM.SIGNATURE_IMAGES,
    );
    return snapshot.fileId;
  }

  /**
   * Encuentra la fila de Collaborator (SIGNER) del usuario autenticado en este documento, o
   * lanza ForbiddenException. Usado por el flujo de verificación (emitir/validar código) —
   * mismo criterio de acceso que sign()/reject().
   *
   * Bug corregido (encontrado probando el flujo completo de Firma Simple de punta a punta): el
   * Caso A de "Notificación por Email para Firma Simple y Vinculación de Cuenta" (usuario ya
   * autenticado, su Collaborator todavía sin accountId) solo estaba resuelto dentro de sign()/
   * reject(), no aquí. Pero Firma Simple SIEMPRE exige 2FA, y el código se solicita ANTES de
   * firmar — un firmante en Caso A nunca lograba pedir su código (se topaba con
   * ForbiddenException aquí primero), así que jamás llegaba a sign() para que la vinculación
   * perezosa de ahí lo rescatara. Se aplica el mismo criterio aquí.
   */
  async findMySignerCollaborator(
    documentId: string,
    currentUserId: string,
  ): Promise<CollaboratorEntity> {
    const relations = { account: { user: true } };
    const findMine = () =>
      this.collaboratorRepository.findOne({
        where: {
          documentId,
          account: { userId: currentUserId },
          colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
        },
        relations,
      });

    let myParticipant = await findMine();

    if (!myParticipant) {
      const linkResult = await this.linkPendingCollaboratorAccount(
        documentId,
        currentUserId,
      );
      if (linkResult.data.linked) {
        myParticipant = await findMine();
      }
    }

    if (!myParticipant) {
      throw new ForbiddenException('No eres firmante de este documento');
    }

    return myParticipant;
  }

  /**
   * Traduce una firma avanzada persistida al contrato de Seal Service. Delegado de
   * `toSealSignature` (`seal/mappers/advanced-signature-seal.mapper.ts`), que también usa el
   * snapshot del trabajo de sellado: los dos caminos deben producir el mismo payload.
   *
   * @param signature - Firma avanzada persistida en `CollaboratorEntity.advancedSignature`.
   * @returns La firma con la forma de `SealDocumentDto.signatures[number]`.
   *
   * @example
   * ```ts
   * documentService.toSealSignature(collaborator.advancedSignature!);
   * ```
   */
  toSealSignature(
    signature: SignatureResult,
  ): SealDocumentDto['signatures'][number] {
    return toSealSignature(signature);
  }

  /**
   * Imagen que se estampa por un firmante, o `null` si no hay nada que dibujar.
   *
   * Los dos tipos de firma se distinguen SOLO acá; de este punto en adelante el estampado es
   * idéntico para ambos —misma caja, mismas coordenadas, mismo `mergeSignatureIntoPdf`—, que es
   * justamente lo que pide la historia "Generar código QR para firmas avanzadas": que el QR sea
   * el equivalente visual de la rúbrica de una firma simple.
   *
   *  - Firma simple: la rúbrica del firmante, tomada del snapshot inmutable del momento de firmar
   *    (ver `signatureSnapshotObjectKey`), no de su perfil en vivo.
   *  - Firma avanzada y biométrica: un código QR que lleva a la verificación pública del
   *    documento y señala al firmante (ver `SignatureQrService`).
   *
   * El QR se genera únicamente cuando la firma YA se completó: mientras el firmante siga
   * pendiente no hay firma que consultar, así que no se dibuja nada y su espacio sigue libre.
   */
  /**
   * Lo que se codifica en el QR de una firma avanzada (historia "Redirigir QR de firma avanzada a
   * la vista pública y resaltar al firmante").
   *
   * Sólo el enlace. Aquí se armaban además el nombre, el RFC, la IP y la fecha, que se imprimían
   * como texto dentro del código; ahora esos datos únicamente se ven en la vista pública, que es
   * la que decide qué publica de cada firmante. La URL señala a ESTE colaborador, así que dos
   * firmas avanzadas del mismo documento nunca codifican el mismo QR.
   */
  toAdvancedSignatureQrData(
    document: DocumentEntity,
    collaborator: CollaboratorEntity,
  ): AdvancedSignatureQrData {
    return {
      verificationUrl: buildAdvancedSignatureUrl(document.id, collaborator.id),
    };
  }

  async resolveStampImage(
    document: DocumentEntity,
    collaborator: CollaboratorEntity,
  ): Promise<Buffer | null> {
    if (stampsVerificationQr(collaborator.signatureType)) {
      if (collaborator.status !== COLLABORATOR_STATUS_ENUM.SIGNED) {
        return null;
      }

      return this.signatureQrService.generateAdvancedSignaturePng(
        this.toAdvancedSignatureQrData(document, collaborator),
      );
    }

    // Los firmantes siempre tienen cuenta de plataforma (accountId no-nulo): solo watchers
    // y reviewers pueden invitarse por email únicamente (ver create()). Fallback defensivo
    // por si la relación account.user no vino cargada (no debería pasar: signerCollaborators
    // siempre se consulta con relations: { account: { user: true } }).
    const signerUser =
      collaborator.account?.user ??
      (await this.userService.findOne(
        (
          await this.collaboratorRepository.findOneOrFail({
            where: { id: collaborator.id },
            relations: { account: { user: true } },
          })
        ).account!.userId,
      ));

    // Usa el snapshot inmutable tomado en el momento real de la firma (ver
    // `signatureSnapshotObjectKey` / `snapshotSignatureImage`) — NO la firma en vivo del
    // perfil del usuario, que pudo haber sido desactivada/reemplazada después de firmar.
    // El fallback a la firma en vivo es solo defensivo, para filas ya firmadas antes de
    // este fix que todavía no tienen snapshot.
    const signatureObjectKey =
      collaborator.signatureSnapshotObjectKey ??
      (await this.signatureService.findOne(signerUser.signatureId))
        .signatureObjectKey;

    return this.minioService.getFileInBytesFormat(
      signatureObjectKey,
      BUCKET_TYPES_ENUM.SIGNATURE_IMAGES,
    );
  }

  /**
   * Cierra un documento cuando firma el último firmante: estampa las firmas, guarda el PDF firmado,
   * publica la versión disponible para consulta y deja el sellado registrado como trabajo
   * persistente en `document_sealing_jobs`.
   *
   * **Sin llamadas al SAT ni a Seal Service.** El sellado ya no ocurre durante la firma: lo ejecuta
   * un worker a partir del trabajo, así que un SAT o un Seal Service caídos, o un reinicio del
   * servidor, ya no dejan documentos sin constancia.
   *
   * **Qué se publica** (historia "Mostrar la hoja de evidencia solo después del sellado"):
   * - Con contrato de sellado, SÓLO el documento con las firmas (`publishSignedDocumentAsFinal`),
   *   sin hoja: una hoja de sellado vacía o «pendiente» no acredita nada y quedaba en el archivo
   *   que se descargaba y se mandaba por correo. Es la versión que se sirve mientras el documento
   *   está en `CERTIFICATION_PENDING` o `CERTIFICATION_FAILED`; el worker la reemplaza por la que
   *   lleva la hoja de evidencia y las constancias en la fase `UPDATING_EVIDENCE_PDF`.
   *   **Su huella NO se registra para Verify** (historia "Registrar evidencia para Verify al
   *   completar la certificación"): `final_document_digest` queda `null` y nada entra a
   *   `document_final_digests` hasta que el sellado publique el PDF final con la hoja de sellos.
   * - Sin contrato (p. ej. una mezcla de tipos de firma) no va a haber constancia que esperar: el
   *   documento queda `COMPLETED` y se publica con la hoja de evidencia, como siempre, con su huella
   *   registrada (`DOCUMENT_CLOSED`): es su versión definitiva.
   *
   * **Orden.** Primero todo lo que habla con MinIO (estampado, PDF firmado, versión final y, en
   * firma simple, el payload congelado), fuera de cualquier transacción. Después, UNA transacción
   * que guarda juntos:
   * - la evidencia definitiva del último firmante (geolocalización, IP y, en FIEL, su firma
   *   avanzada), para que el worker la encuentre en cuanto el trabajo exista;
   * - el documento en `CERTIFICATION_PENDING` (o `CERTIFICATION_FAILED` si el trabajo nació
   *   bloqueado) si requiere certificación, o en `COMPLETED` si no; con `signed_hash`, `signed_at`,
   *   la marca compatible `sealing_pending_at` mientras el trabajo esté pendiente y, sólo sin
   *   contrato de sellado, `final_document_digest` con su entrada en el historial;
   * - el consumo de las reservas biométricas;
   * - el trabajo de sellado, si el documento tiene contrato (ver `resolveSealingType`).
   *
   * Si la transacción falla no queda nada de eso escrito y el payload congelado se borra. Si ya
   * existía un trabajo para el documento (un cierre reintentado), se conserva tal cual.
   *
   * Lo que se estampa es ÚNICAMENTE la imagen de la firma (historia "Eliminar nombre al estampar
   * firma simple"); la identidad del firmante vive en la hoja de evidencia.
   *
   * @param document - Documento en `PENDING_SIGNATURE` cuyo último firmante acaba de firmar.
   * @param signerCollaborators - Todos los firmantes, con cuenta y usuario cargados.
   * @param lastSigner - El firmante que cierra el documento, con su evidencia definitiva en memoria.
   * @returns Nada.
   *
   * @throws {Error} Si falla el estampado, MinIO o la transacción de cierre. El documento queda sin
   *   cerrar y sin trabajo de sellado.
   *
   * @example
   * ```ts
   * await documentService.finalizeSignedDocument(document, signerCollaborators, myParticipant);
   * ```
   */
  async finalizeSignedDocument(
    document: DocumentEntity,
    signerCollaborators: CollaboratorEntity[],
    lastSigner: CollaboratorEntity,
  ): Promise<void> {
    const sealType = resolveSealingType(signerCollaborators);
    let frozenRequest: SealingRequestSnapshotReference | null = null;
    let committed = false;

    try {
      const documentBuffer = await this.stampSignaturesOnto(
        document,
        signerCollaborators,
      );

      const signerNames = signerCollaborators
        .map(collaboratorDisplayName)
        .join(', ');

      await this.minioService.uploadPdfAObject(
        {
          file: documentBuffer,
          name: document.fileName,
          mimetype: 'application/pdf',
        },
        BUCKET_TYPES_ENUM.SIGNED_DOCUMENTS,
        signerNames,
        document.objectKey,
      );

      document.signedHash =
        await this.hashService.generateFileHash(documentBuffer);
      document.signedAt = new Date();

      // Con sellado pendiente se publica sólo el documento firmado: la hoja de evidencia llega con
      // las constancias (fase `UPDATING_EVIDENCE_PDF`). Sin contrato de sellado no hay constancia
      // que esperar y se anexa la hoja ya. Se publica ANTES de la transacción porque sube a MinIO,
      // y si falla el documento no se cierra. Sólo la versión definitiva (sin contrato) registra su
      // huella para Verify; la firmada en espera de sellado no, para que Verify no la reconozca.
      let closingDigest: string | null = null;
      if (sealType) {
        await this.publishSignedDocumentAsFinal(
          document,
          documentBuffer,
          signerNames,
        );
      } else {
        closingDigest = await this.attachSignaturesSheet(
          document,
          signerCollaborators,
          documentBuffer,
          signerNames,
          null,
        );
      }
      // Con sellado queda en null: la huella vigente la escribe el sellado junto con la del historial.
      document.finalDocumentDigest = closingDigest;

      let blocker: SealingJobBlocker | null = null;
      if (sealType === SEALING_TYPE_ENUM.SIMPLE) {
        ({ frozenRequest, blocker } =
          await this.freezeSimpleSealingRequest(document));
      } else if (sealType === SEALING_TYPE_ENUM.BIOMETRIC) {
        frozenRequest =
          await this.sealingRequestSnapshots.freezeBiometricRequest(
            {
              documentId: document.id,
              originalHash: document.originalHash,
              signedHash: document.signedHash,
            },
            signerCollaborators,
          );
      }

      const job = await this.documentRepository.manager.transaction(
        async (manager) => {
          await manager.getRepository(CollaboratorEntity).save(lastSigner);

          const registered = sealType
            ? await this.registerSealingJob.execute(
                {
                  documentId: document.id,
                  sealType,
                  request: frozenRequest,
                  blocker,
                },
                manager,
              )
            : null;

          // Con la última firma, el estado depende de la certificación: sin contrato de sellado
          // (por ejemplo, una mezcla de tipos) termina aquí; con él, sigue el trabajo —en proceso o, si nació
          // bloqueado, requiere atención—.
          document.status = registered
            ? documentStatusForSealingJob(registered.job.status)
            : DOCUMENT_STATUS_ENUM.COMPLETED;

          if (
            registered &&
            ACTIVE_SEALING_JOB_STATUSES.includes(registered.job.status)
          ) {
            // Desde cuándo espera su constancia; un cierre reintentado conserva la marca original.
            document.sealingPendingAt ??= new Date();
          }

          await manager.getRepository(DocumentEntity).save(document);
          // Sólo sin contrato de sellado: esa versión es la definitiva y Verify debe reconocerla.
          // Con sellado, la huella la registra la fase `UPDATING_EVIDENCE_PDF` con la hoja de sellos.
          if (closingDigest) {
            await recordFinalDocumentDigest(
              manager,
              document.id,
              closingDigest,
              FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.DOCUMENT_CLOSED,
            );
          }
          await this.closeBiometricReservations.execute(
            {
              documentId: document.id,
              closureReason: DOCUMENT_CLOSURE_REASON_ENUM.DOCUMENT_SIGNED,
            },
            manager,
          );

          return registered?.job ?? null;
        },
      );
      committed = true;

      // El trabajo ya existía con su propio payload: el que se acaba de congelar sobra.
      if (frozenRequest && job?.requestObjectKey !== frozenRequest.objectKey) {
        await this.sealingRequestSnapshots.discard(frozenRequest.objectKey);
      }
    } catch (error) {
      if (frozenRequest && !committed) {
        await this.sealingRequestSnapshots.discard(frozenRequest.objectKey);
      }
      this.logger.error(`Error estampando documento: ${error}`);
      throw new Error(`Error estampando el documento: ${error}`);
    }

    try {
      await this.sendCompletionEmails(document.id);
    } catch (error) {
      this.logger.error(
        `Error enviando correos de finalización del documento ${document.id}: ${error}`,
      );
    }
  }

  /**
   * Congela el payload de firma simple antes de la transacción de cierre.
   *
   * Si a algún firmante le falta evidencia (CURP, código consumido, INE…), ningún reintento la va a
   * conseguir: el documento se cierra igual y el trabajo nace en `RECONCILIATION_REQUIRED` con el
   * motivo, en vez de tumbar la firma del último firmante. Cualquier otro error (MinIO) se propaga y
   * el documento no se cierra.
   *
   * @param document - Documento con `originalHash` y `signedHash` ya calculados.
   * @returns El payload congelado, o el motivo por el que no se pudo congelar.
   *
   * @throws {Error} Si MinIO no puede guardar el payload.
   *
   * @example
   * ```ts
   * const { frozenRequest, blocker } = await this.freezeSimpleSealingRequest(document);
   * ```
   */
  private async freezeSimpleSealingRequest(document: DocumentEntity): Promise<{
    frozenRequest: SealingRequestSnapshotReference | null;
    blocker: SealingJobBlocker | null;
  }> {
    try {
      const frozenRequest =
        await this.sealingRequestSnapshots.freezeSimpleSignatureRequest({
          documentId: document.id,
          originalHash: document.originalHash,
          signedHash: document.signedHash,
        });
      return { frozenRequest, blocker: null };
    } catch (error) {
      if (!(error instanceof IncompleteSimpleSignatureDataException)) {
        throw error;
      }
      this.logger.warn(
        `El documento ${document.id} se cierra con su sellado en revisión: ${error.message}`,
      );
      return {
        frozenRequest: null,
        blocker: { code: 'SIMPLE_EVIDENCE_INCOMPLETE', message: error.message },
      };
    }
  }

  /**
   * Dibuja sobre el PDF ORIGINAL las rúbricas de los colaboradores recibidos y devuelve el buffer
   * resultante. Siempre parte del original y nunca de una versión ya estampada: así el resultado
   * depende solo de quiénes se le pasen, y estampar dos veces no puede superponer una firma sobre
   * otra ni desplazarla.
   *
   * Qué se dibuja por cada colaborador lo decide `resolveStampImage` —rúbrica para firma simple,
   * código QR para firma avanzada ya completada—; acá solo se resuelve DÓNDE va.
   *
   * Lo usan los dos caminos que producen un PDF con firmas —el documento final
   * (`finalizeSignedDocument`) y la vista previa del avance (`refreshPartiallySignedPreview`)—
   * para que ambos coloquen cada rúbrica exactamente en el mismo lugar: la vista previa no es una
   * aproximación de cómo va a quedar el documento, es literalmente el mismo estampado con menos
   * firmantes.
   */
  async stampSignaturesOnto(
    document: DocumentEntity,
    signerCollaborators: CollaboratorEntity[],
  ): Promise<Buffer> {
    let documentBuffer = await this.minioService.getFileInBytesFormat(
      document.objectKey,
      BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
    );

    const baseCoordinates: SignatureCoordinates =
      document.signatureCoordinates ?? DEFAULT_COORDINATES;
    const verticalStep = baseCoordinates.height + SIGNATURE_STAMP_VERTICAL_GAP;

    // Coordenadas por colaborador (ver Fase 4 del plan de migración ER-V2): quien tiene
    // simpleSignature explícita se estampa ahí; el resto se apila automáticamente desde el
    // ancla del documento, exactamente como antes — el índice de apilado solo avanza para
    // los colaboradores SIN coordenadas explícitas, para que no colisionen entre sí.
    let autoStackIndex = 0;
    for (const collaborator of signerCollaborators) {
      const signatureBuffer = await this.resolveStampImage(
        document,
        collaborator,
      );

      // Nada que estampar por este firmante: firma avanzada todavía pendiente (su QR no existe
      // hasta que firma) o firma simple sin rúbrica resoluble.
      if (!signatureBuffer) {
        continue;
      }

      // La caja de firma es apaisada porque está pensada para una rúbrica; un QR estirado ahí
      // deja de ser cuadrado. Todo QR de verificación —e.firma y biométrica— se encaja centrado,
      // sin deformarlo, con la misma regla que decide estampar el QR (`stampsVerificationQr`).
      // Las rúbricas siguen ocupando la caja completa, exactamente como antes.
      const stampOptions = {
        preserveAspectRatio: stampsVerificationQr(collaborator.signatureType),
      };

      if (collaborator.simpleSignature) {
        // Firmante creado por el flujo nuevo (ver historia "Ubicación de firmas por
        // usuario"): un arreglo vacío significa que no colocó ninguna posición — se firma
        // sin estampar nada visualmente, y el loop de abajo simplemente no itera. Con
        // elementos, se estampa UNA vez por cada posición (páginas/zonas distintas).
        for (const position of collaborator.simpleSignature
          .signatureCoordinates) {
          if (isRatioSignaturePosition(position)) {
            const { coordinates, pageIndex } =
              await this.documentSigningSerivice.resolveRatioPosition(
                documentBuffer,
                position,
              );
            documentBuffer =
              await this.documentSigningSerivice.mergeSignatureIntoPdf(
                documentBuffer,
                signatureBuffer,
                coordinates,
                pageIndex,
                {
                  ...stampOptions,
                  /**
                   * El tamaño ya está decidido: sale de la caja que el usuario dibujó sobre la
                   * página y se calculó contra las dimensiones reales de ESA hoja. El resize
                   * automático existe para tamaños sin respaldo (ver `mergeSignatureIntoPdf`), y
                   * aplicarlo acá sustituiría la caja configurada por el tamaño por defecto —la
                   * firma aparecería con otro tamaño y desplazada respecto de donde se la ve
                   * colocada, sin ningún error de por medio—.
                   */
                  normalizeSize: false,
                },
              );
          } else {
            // Dato legacy (pre-migración `ArraySignatureCoordinates`, en píxeles absolutos,
            // sin ratios) — se respeta el comportamiento de siempre: página por defecto
            // (última), sin intentar una conversión a ratios con pérdida de precisión.
            const legacyCoordinates: SignatureCoordinates = {
              x: position.x,
              y: position.y,
              width: position.width,
              height: position.height,
              opacity: position.opacity,
            };
            documentBuffer =
              await this.documentSigningSerivice.mergeSignatureIntoPdf(
                documentBuffer,
                signatureBuffer,
                legacyCoordinates,
                undefined,
                stampOptions,
              );
          }
        }
      } else {
        // Colaborador creado por el endpoint POST /document más antiguo (nunca asigna
        // simpleSignatureId) — apilado automático sin cambios respecto al comportamiento
        // previo a esta historia.
        const coordinates: SignatureCoordinates = {
          ...baseCoordinates,
          y: baseCoordinates.y + autoStackIndex * verticalStep,
        };
        autoStackIndex += 1;

        documentBuffer =
          await this.documentSigningSerivice.mergeSignatureIntoPdf(
            documentBuffer,
            signatureBuffer,
            coordinates,
            undefined,
            stampOptions,
          );
      }
    }

    return documentBuffer;
  }

  /**
   * Regenera la vista previa del documento con las firmas registradas hasta ahora (historia
   * "Actualizar el previsualizador con el avance de firmas"). Se llama después de cada firma que
   * NO cierra el documento: quien lo abra mientras faltan firmantes ve las rúbricas de los que ya
   * firmaron, en su posición definitiva, y los espacios de quienes faltan siguen vacíos.
   *
   * Se reconstruye entera desde el original en vez de agregarle una rúbrica a la vista previa
   * anterior: estampar de forma incremental acumularía el resultado de cada pasada, y un
   * reintento o una firma repetida terminaría dibujando dos veces sobre el mismo lugar.
   *
   * Nunca interrumpe la firma: es una copia de conveniencia, y quien acaba de firmar ya tiene su
   * firma registrada en la base pase lo que pase acá. Si falla, el visor sigue mostrando la vista
   * previa anterior (o el original) y la próxima firma vuelve a intentarlo.
   */
  async refreshPartiallySignedPreview(
    document: DocumentEntity,
    signerCollaborators: CollaboratorEntity[],
  ): Promise<void> {
    const signed = signerCollaborators.filter(
      (collaborator) => collaborator.status === COLLABORATOR_STATUS_ENUM.SIGNED,
    );
    if (signed.length === 0) {
      return;
    }

    try {
      const previewBuffer = await this.stampSignaturesOnto(document, signed);

      await this.minioService.uploadPdfAObject(
        {
          file: previewBuffer,
          name: document.fileName,
          mimetype: 'application/pdf',
        },
        BUCKET_TYPES_ENUM.PARTIALLY_SIGNED_DOCUMENTS,
        signed.map(collaboratorDisplayName).join(', '),
        document.objectKey,
      );
    } catch (error) {
      this.logger.error(
        `Error generando la vista previa con el avance de firmas del documento ${document.id}: ${error}`,
      );
    }
  }

  /**
   * Publica el documento firmado, SIN hoja de evidencia, como versión disponible en el bucket de
   * documentos finalizados (historia "Mostrar la hoja de evidencia solo después del sellado").
   *
   * Es la versión que se consulta, se descarga y se adjunta en el correo de finalización mientras
   * el sellado está pendiente o requiere atención. Usa la misma ruta (`objectKey`) que la versión
   * con la hoja, así que todo lo que lee `finalized_documents` según el estado del documento sirve
   * ésta sin cambios, y la fase `UPDATING_EVIDENCE_PDF` del sellado la reemplaza en su lugar.
   *
   * Los bytes son los mismos de `signed_documents` (los del `signedHash`). Su huella NO se calcula
   * ni se registra (historia "Registrar evidencia para Verify al completar la certificación"): Verify
   * sólo reconoce el PDF final con la hoja de sellos, que publica el sellado.
   *
   * @param document - Documento que se está cerrando.
   * @param signedDocument - PDF con las firmas estampadas.
   * @param signerNames - Nombres para los metadatos del objeto.
   * @returns Nada; si regresa, la versión quedó publicada.
   *
   * @throws {Error} Si MinIO rechaza la subida; el documento no se cierra.
   *
   * @example
   * ```ts
   * await this.publishSignedDocumentAsFinal(document, pdf, names);
   * ```
   */
  async publishSignedDocumentAsFinal(
    document: DocumentEntity,
    signedDocument: Buffer,
    signerNames: string,
  ): Promise<void> {
    await this.minioService.uploadPdfAObject(
      {
        file: signedDocument,
        name: document.fileName,
        mimetype: 'application/pdf',
      },
      BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
      signerNames,
      document.objectKey,
    );
  }

  /**
   * Anexa la hoja de información de firmas al documento firmado y guarda ese resultado en el
   * bucket de documentos finalizados (historia "Anexar hoja existente de información de firmas al
   * documento final"). Esa copia es la versión definitiva que el usuario ve y descarga; con
   * sellado, se publica cuando hay constancia (antes se sirve la de `publishSignedDocumentAsFinal`).
   *
   * Cada tipo de firma tiene su propia hoja (historia "Crear hoja de evidencia específica para
   * firma avanzada"): `SummaryDocumentService` para la firma simple y
   * `AdvancedSummaryDocumentService` para la avanzada, que acredita cosas distintas —certificado
   * del SAT, número de serie y la firma electrónica de cada firmante, en vez de OTP y cifrado del
   * Audit Trail—. La elección es lo único que se decide acá; de ahí en adelante solo se concatenan
   * páginas, igual para ambas.
   *
   * Nada de lo que entra se modifica: el original sigue intacto en `created_documents` y el
   * documento firmado en `signed_documents` —que es el insumo con el que se calculó `signedHash`,
   * y por eso no puede llevar la hoja encima—. Esto solo escribe una tercera copia.
   *
   * Devuelve el SHA-256 de esa copia, calculado sobre los MISMOS bytes que se suben: quien publica
   * el PDF final es quien persiste `final_document_digest`, para que siempre corresponda al objeto
   * almacenado.
   *
   * @param document - Documento con `signedHash` ya calculado.
   * @param signerCollaborators - Firmantes, en el orden de la hoja.
   * @param signedDocument - PDF firmado de `signed_documents` (sin hoja).
   * @param signerNames - Nombres para los metadatos del objeto.
   * @param seal - Constancia que la hoja debe mostrar, o `null` si todavía no existe.
   * @returns El SHA-256 hex (64 caracteres) del PDF final publicado.
   *
   * @throws {InternalServerErrorException} Si la hoja no se puede generar o MinIO rechaza la subida.
   *
   * @example
   * ```ts
   * document.finalDocumentDigest = await this.attachSignaturesSheet(document, signers, pdf, names);
   * ```
   */
  async attachSignaturesSheet(
    document: DocumentEntity,
    signerCollaborators: CollaboratorEntity[],
    signedDocument: Buffer,
    signerNames: string,
    seal: SealEntity | null = null,
  ): Promise<string> {
    const creator = await this.userService.findOne(document.createdBy);

    const sheetDocumentInfo = {
      id: document.id,
      documentName: document.fileName,
      hash: document.signedHash,
      totalPages: document.totalPages,
      createdBy: creator.email,
      verificationUrl: buildPublicDocumentUrl(document.id),
      // La constancia va en las DOS hojas: los dos tipos de firma se sellan ante el PSC y las dos
      // plantillas llevan su tabla NOM-151. Estaba sólo en la avanzada, y por eso la de la firma
      // simple se imprimía vacía aunque el sello existiera.
      conservationRecord: toConservationRecord(seal),
    };

    const summarySheet = isAdvancedSignatureDocument(signerCollaborators)
      ? await this.advancedSummaryDocumentService.generateAdvancedSummaryPdf(
          sheetDocumentInfo,
          signerCollaborators.map((collaborator) =>
            this.toAdvancedSummarySigner(collaborator),
          ),
        )
      : await this.summaryDocumentService.generateSummaryPdf(
          sheetDocumentInfo,
          // Cada firmante requiere una consulta para recuperar su OTP consumido, que es su prueba
          // de identidad en una firma simple.
          await Promise.all(
            signerCollaborators.map((collaborator) =>
              this.toSummarySigner(document.id, collaborator),
            ),
          ),
        );

    const finalizedDocument = await this.documentSigningSerivice.appendPdfPages(
      signedDocument,
      summarySheet,
    );

    await this.minioService.uploadPdfAObject(
      {
        file: finalizedDocument,
        name: document.fileName,
        mimetype: 'application/pdf',
      },
      BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
      signerNames,
      document.objectKey,
    );

    return computeFinalDocumentDigest(finalizedDocument);
  }

  /**
   * Guarda el SHA-256 del PDF final recién publicado.
   *
   * Lo usa la fase `UPDATING_EVIDENCE_PDF` del sellado, que vuelve a publicar el PDF final con la
   * constancia (el cierre lo guarda en su propia transacción, ver `finalizeSignedDocument`), y el
   * backfill de huellas de documentos firmados antes de que existieran.
   *
   * Reemplaza la versión vigente (`documents.final_document_digest`) y AGREGA la huella al
   * historial `document_final_digests` en la misma transacción: las versiones anteriores del PDF
   * final (p. ej. la del correo de cierre) siguen verificando.
   *
   * @param documentId - Documento.
   * @param digest - SHA-256 hex que devolvió `attachSignaturesSheet`.
   * @param source - Qué publicación produjo esa versión; por omisión la del sellado.
   * @returns Nada.
   *
   * @throws {NotFoundException} Si el documento ya no existe.
   * @throws {QueryFailedError} Si el valor no cumple el `CHECK` o falla la base.
   *
   * @example
   * ```ts
   * await documentService.persistFinalDocumentDigest(document.id, digest);
   * ```
   */
  async persistFinalDocumentDigest(
    documentId: string,
    digest: string,
    source: FINAL_DOCUMENT_DIGEST_SOURCE_ENUM = FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.EVIDENCE_UPDATED,
  ): Promise<void> {
    await this.documentRepository.manager.transaction(async (manager) => {
      const result = await manager
        .getRepository(DocumentEntity)
        .update({ id: documentId }, { finalDocumentDigest: digest });

      if (!result.affected) {
        throw new NotFoundException(
          `El documento con id ${documentId} no se encuentra`,
        );
      }

      await recordFinalDocumentDigest(manager, documentId, digest, source);
    });
  }

  /**
   * Indica si una huella del PDF final ya está en el historial del documento, opcionalmente con un
   * origen concreto. La usa la fase `UPDATING_EVIDENCE_PDF` para saber si un intento anterior ya
   * publicó y registró el PDF final con la hoja de sellos, y reutilizarlo en vez de generar otro.
   *
   * @param documentId - Documento.
   * @param digest - SHA-256 hex del PDF.
   * @param source - Si se da, la huella debe haberse registrado con ese origen.
   * @returns `true` si la huella está registrada.
   *
   * @throws {QueryFailedError} Si falla la base.
   *
   * @example
   * ```ts
   * await documentService.hasFinalDocumentDigest(id, digest, FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.EVIDENCE_UPDATED);
   * ```
   */
  async hasFinalDocumentDigest(
    documentId: string,
    digest: string,
    source?: FINAL_DOCUMENT_DIGEST_SOURCE_ENUM,
  ): Promise<boolean> {
    return this.documentRepository.manager
      .getRepository(DocumentFinalDigestEntity)
      .exists({
        where: { documentId, digest, ...(source ? { source } : {}) },
      });
  }

  /** Traduce un colaborador firmante a un renglón de la sección "Firmas" de la hoja. */
  /**
   * Traduce un colaborador que firmó con firma simple a una tabla de la sección "Firmas".
   *
   * **El OTP se resuelve aquí, no se hereda del colaborador.** El renglón "OTP Code" salía vacío
   * en todas las hojas de firma simple porque este método nunca lo llenaba, pese a que la
   * interfaz lo declara y la vista pública sí lo publica. En una firma simple ese código ES la
   * prueba de identidad —no hay certificado que lo acredite—, así que la hoja sin él pierde
   * justo la evidencia que la sostiene.
   *
   * Puede no existir: la verificación por OTP depende de `document.requiresVerification`, y un
   * documento que no la exigió se completa sin código. En ese caso el renglón queda vacío, que es
   * correcto.
   */
  async toSummarySigner(
    documentId: string,
    collaborator: CollaboratorEntity,
  ): Promise<SummaryDocumentSigner> {
    return {
      name: collaboratorDisplayName(collaborator),
      ipAddress: collaborator.ipAddress,
      signedAt: collaborator.resolvedAt,
      otpCode: await this.verificationCodeService.findConsumedCode(
        documentId,
        collaborator.id,
        VERIFICATION_EVENT_ENUM.SIGN_DOCUMENT,
      ),
    };
  }

  /**
   * Traduce un colaborador que firmó con e.firma a una tabla de la sección "Firmas" de la hoja de
   * evidencia avanzada.
   *
   * Todo lo específico de la firma avanzada sale de `advancedSignature` —el resultado no sensible
   * que `EfirmaService.firmar` dejó guardado al validar la e.firma—, nunca de algo que se vuelva a
   * resolver en vivo: la hoja tiene que describir la firma tal como ocurrió.
   *
   * El nombre preferido es el del certificado (el que el SAT tiene registrado para ese RFC, el más
   * fiel a quién firmó), con el del perfil como respaldo — mismo criterio que
   * `getAdvancedSignaturePublicView`.
   */
  toAdvancedSummarySigner(
    collaborator: CollaboratorEntity,
  ): AdvancedSummaryDocumentSigner {
    const advancedSignature = collaborator.advancedSignature;

    return {
      name:
        advancedSignature?.certificate?.name ??
        collaboratorDisplayName(collaborator),
      ipAddress: collaborator.ipAddress,
      certificateSerialNumber:
        advancedSignature?.certificate?.serialNumber ?? null,
      electronicSignature: advancedSignature
        ? String(advancedSignature.signatureBase64)
        : null,
      // `advancedSignature.signedAt` es el momento real del firmado criptográfico; `signedAt` del
      // colaborador es cuando se registró en la base y solo se usa como respaldo.
      signedAt: advancedSignature?.signedAt ?? collaborator.resolvedAt,
    };
  }

  /**
   * Envía el PDF final firmado por correo a todos los colaboradores (firmantes, testigos y
   * reviewers) y, por separado, a quien creó el documento — que no siempre es también un
   * colaborador, así que sin esto se quedaba sin ningún aviso de que ya se completó la firma.
   *
   * Un correo por dirección y por evento (historia "Corregir notificaciones por correo para
   * testigos"): si la misma persona aparece en dos colaboradores, o si el creador es además
   * firmante o testigo, recibe uno solo — el creador, el suyo. Cada envío falla por su cuenta y
   * se registra; antes un `Promise.all` hacía que el primer fallo ocultara los demás.
   */
  async sendCompletionEmails(documentId: string): Promise<void> {
    const document = await this.findOne(documentId);
    const collaborators = await this.collaboratorRepository.find({
      where: { documentId },
      relations: { account: { user: true } },
    });
    const creator = await this.userService.findOne(document.createdBy);

    // Se adjunta la versión publicada en `finalized_documents`, la misma que verían en la
    // plataforma: el correo de finalización es, para la mayoría de los colaboradores, la única
    // copia que van a conservar. Antes del sellado es el documento firmado sin hoja; su huella
    // queda en `document_final_digests` y sigue verificando después del sellado.
    const signedBuffer = await this.minioService.getFileInBytesFormat(
      document.objectKey,
      BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
    );

    const signerNames = collaborators
      .filter((c) => c.colaboratorType === COLABORATOR_TYPE_ENUM.SIGNER)
      .map(collaboratorDisplayName);

    const logFailure = (to: string, error: unknown) =>
      this.logger.error(
        `Error enviando el correo de finalización del documento ${documentId} a ${to}: ${error}`,
      );

    const notifyCreator = async () => {
      try {
        await this.emailService.sendDocumentCompletedToCreatorNotification(
          creator.email,
          `${creator.firstName} ${creator.lastName}`,
          document.fileName,
          signerNames,
          signedBuffer,
        );
      } catch (error) {
        logFailure(creator.email, error);
      }
    };

    await Promise.all([
      sendToEachAddress(
        collaborators,
        (collaborator, to) =>
          this.emailService.sendDocumentSignedNotification(
            to,
            collaboratorDisplayName(collaborator),
            document.fileName,
            signedBuffer,
          ),
        logFailure,
        [creator.email],
      ),
      notifyCreator(),
    ]);
  }
}
