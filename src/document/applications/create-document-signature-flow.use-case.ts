import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { v4 as uuid4 } from 'uuid';

import { DocumentEntity } from '../entities/document.entity';
import { OrganizationEntity } from 'src/account/entities/organization.entity';
import { AccountEntity } from 'src/account/entities/account.entity';
import { CollaboratorEntity } from '../entities/collaborator.entity';
import { NotificationEntity } from '../entities/notification.entity';
import { SimpleSignatureEntity } from 'src/signature/entities/simple-signature.entity';

import {
  collaboratorSourceViolations,
  CollaboratorPayloadDto,
  CreateDocumentSignaturesDto,
  isDirectoryCollaborator,
  PAYLOAD_COLABORATOR_TYPE_ENUM,
  PAYLOAD_SIGNATURE_TYPE_ENUM,
  REQUIRES_DIFFERENT_SIGNATURES_ENUM,
  SignaturePositionDto,
} from '../dto/create-document-signatures.dto';
import { assertNoOverlappingSignaturePositions } from '../utils/signature-collision.util';
import { assertSignaturePositionsInsideDocument } from '../utils/signature-position.util';
import { assertPdfFile } from '../utils/pdf-file.util';

import { DOCUMENT_STATUS_ENUM } from '../enum/document-status.enum';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import { SIGNATURE_TYPE_ENUM } from '../enum/signature-type.enum';
import { COLLABORATOR_STATUS_ENUM } from '../enum/collaborator-status.enum';
import { ACTOR_TYPE_ENUM } from '../enum/actor-type.enum';
import { NOTIFICATION_CHANNEL_ENUM } from '../enum/notification-channel.enum';
import { VERIFICATION_EVENT_ENUM } from '../enum/verification-event.enum';
import { BUCKET_TYPES_ENUM } from 'src/common/minio/enums/bucket-types.enum';
import { FILE_STATUS_ENUM } from 'src/common/minio/enums/file-status-enum';

import { MinioService } from 'src/common/minio/minio.service';
import { HashService } from 'src/common/hash/hash.service';
import { PdfSignatureService } from 'src/common/document-signing/document-signing.service';
import { AccountMemberService } from 'src/account/account-member.service';
import { ACCOUNT_TYPE_ENUM } from 'src/account/enums/account-type.enum';
import { VerificationCodeService } from '../verification-code.service';
import { NotificationEventsProducer } from 'src/kafka/notification-events.producer';
import { DocumentEventsProducer } from 'src/kafka/document-events.producer';
import { BaseResponse } from 'src/interfaces/api-response.dto';
import { MAX_PDF_FILE_SIZE_BYTES } from 'src/common/constants/file-upload.constants';
import { DocumentTransactionService } from '../document-transaction.service';
import { ConsumeDocumentCreditUseCase } from 'src/billing/credits/consume-document-credit.use-case';
import { ReserveDocumentCreditUseCase } from 'src/billing/credits/reserve-document-credit.use-case';
import { AssertBiometricCreditsAvailableUseCase } from 'src/billing/credits/assert-biometric-credits-available.use-case';
import { ReserveBiometricSignatureCreditsUseCase } from 'src/billing/credits/reserve-biometric-signature-credits.use-case';
import { BILLING_SIGNATURE_TYPE_ENUM } from 'src/billing/enums/billing-signature-type.enum';
import { DOCUMENT_KAFKA_TOPICS } from 'src/kafka/document-events.topics';
import { DocumentReviewerService } from '../services/document-reviewer.service';
import { DocumentIndexRequestService } from '../services/document-index-request.service';
import { AssertPlanActionUseCase } from 'src/billing/entitlements/assert-plan-action.use-case';
import { PLAN_ACTION_ENUM } from 'src/billing/entitlements/plan-entitlements.types';
import {
  CollaboratorIdentity,
  DirectoryCollaboratorsService,
} from 'src/directory/directory-collaborators.service';

const COLABORATOR_TYPE_PAYLOAD_TO_DOMAIN: Record<
  PAYLOAD_COLABORATOR_TYPE_ENUM,
  COLABORATOR_TYPE_ENUM
> = {
  [PAYLOAD_COLABORATOR_TYPE_ENUM.SIGNER]: COLABORATOR_TYPE_ENUM.SIGNER,
  [PAYLOAD_COLABORATOR_TYPE_ENUM.WITNESS]: COLABORATOR_TYPE_ENUM.WITNESS,
};

const SIGNATURE_TYPE_PAYLOAD_TO_DOMAIN: Record<
  PAYLOAD_SIGNATURE_TYPE_ENUM,
  SIGNATURE_TYPE_ENUM
> = {
  [PAYLOAD_SIGNATURE_TYPE_ENUM.SIMPLE]: SIGNATURE_TYPE_ENUM.SIMPLE,
  [PAYLOAD_SIGNATURE_TYPE_ENUM.ADVANCED]: SIGNATURE_TYPE_ENUM.FIEL,
  [PAYLOAD_SIGNATURE_TYPE_ENUM.BIOMETRIC]: SIGNATURE_TYPE_ENUM.BIOMETRIC,
};

/**
 * Vocabulario de documentos -> vocabulario comercial. `FIEL` y `ADVANCED` son el mismo tipo de
 * firma con el nombre que le da cada módulo: el dominio de documentos habla de la FIEL del SAT y
 * facturación habla de firma avanzada. `BIOMETRIC` se llama igual en los dos: el recibo dice con
 * qué se firma el documento, y el crédito que consume es el mismo que el de los demás tipos.
 */
const SIGNATURE_TYPE_DOMAIN_TO_BILLING: Record<
  SIGNATURE_TYPE_ENUM,
  BILLING_SIGNATURE_TYPE_ENUM | null
> = {
  [SIGNATURE_TYPE_ENUM.SIMPLE]: BILLING_SIGNATURE_TYPE_ENUM.SIMPLE,
  [SIGNATURE_TYPE_ENUM.FIEL]: BILLING_SIGNATURE_TYPE_ENUM.ADVANCED,
  [SIGNATURE_TYPE_ENUM.BIOMETRIC]: BILLING_SIGNATURE_TYPE_ENUM.BIOMETRIC,
};

/**
 * Traduce el tipo de firma de un documento al vocabulario de facturación.
 *
 * Es el único punto que cruza esa frontera: el resto del módulo de documentos usa
 * `SIGNATURE_TYPE_ENUM` y facturación no conoce ese enum. Un documento sin tipo de firma se
 * traduce a `null` en vez de a un valor por defecto — el recibo debe decir "no se decidió" y no
 * inventar una firma simple que nadie eligió.
 *
 * @param signatureType - Tipo de firma tal como está guardado en `documents.signature_type`.
 * @returns El tipo equivalente para el recibo de crédito, o `null` si el documento no tiene uno.
 *
 * @example
 * ```ts
 * toBillingSignatureType(SIGNATURE_TYPE_ENUM.FIEL); // BILLING_SIGNATURE_TYPE_ENUM.ADVANCED
 * toBillingSignatureType(null); // null
 * ```
 */
function toBillingSignatureType(
  signatureType: SIGNATURE_TYPE_ENUM | null,
): BILLING_SIGNATURE_TYPE_ENUM | null {
  return signatureType ? SIGNATURE_TYPE_DOMAIN_TO_BILLING[signatureType] : null;
}

/**
 * `requiresDifferentSignatures` es el mismo dato que `documentData.signatureType` con otro
 * vocabulario (ver DTO): esta tabla existe solo para verificar que un cliente no mande los dos
 * campos contradiciéndose.
 */
const EXPECTED_REQUIRES_DIFFERENT_SIGNATURES: Record<
  PAYLOAD_SIGNATURE_TYPE_ENUM,
  REQUIRES_DIFFERENT_SIGNATURES_ENUM
> = {
  [PAYLOAD_SIGNATURE_TYPE_ENUM.SIMPLE]:
    REQUIRES_DIFFERENT_SIGNATURES_ENUM.SIMPLE,
  [PAYLOAD_SIGNATURE_TYPE_ENUM.ADVANCED]:
    REQUIRES_DIFFERENT_SIGNATURES_ENUM.FIEL,
  [PAYLOAD_SIGNATURE_TYPE_ENUM.BIOMETRIC]:
    REQUIRES_DIFFERENT_SIGNATURES_ENUM.BIOMETRIC,
};

/**
 * Cómo nombrar a un colaborador en un mensaje de error, antes de haber resuelto su identidad.
 *
 * @param collaborator - Colaborador del payload.
 * @returns Su correo si es manual; "un firmante del Directorio" si viene del Directorio, que no
 *   trae correo en el payload.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * describeCollaborator({ email: 'ana@example.com' } as CollaboratorPayloadDto); // 'ana@example.com'
 * ```
 */
function describeCollaborator(collaborator: CollaboratorPayloadDto): string {
  return isDirectoryCollaborator(collaborator)
    ? 'un firmante del Directorio'
    : (collaborator.email ?? 'un firmante');
}

/**
 * Desde dónde se crea el documento, cuando no es la plataforma: hoy, la API de integración con
 * una API key de organización.
 *
 * Es el único punto de extensión del flujo para ese origen. La validación, la carga, el cobro, la
 * outbox y los eventos son los mismos; lo que cambia es que el documento queda marcado con su
 * llave, el evento de creación dice por qué integración llegó y el llamador puede escribir algo
 * propio —la clave de idempotencia— dentro de la MISMA transacción.
 */
export interface DocumentCreationOrigin {
  /** `api_keys.id` con la que se crea; queda en `documents.created_via_api_key_id`. */
  apiKeyId: string;

  /** Nombre de la llave, para el evento de creación ("vía Integración ERP"). Nunca su secreto. */
  apiKeyName: string;

  /**
   * Se ejecuta dentro de la transacción, justo después de guardar el documento y ANTES de cobrar
   * el crédito. Si lanza, la transacción entera se deshace: ni documento ni crédito.
   */
  onDocumentSaved?: (
    manager: EntityManager,
    document: DocumentEntity,
  ) => Promise<void>;

  /**
   * Cuenta a la que se vincula un firmante al crearlo, dentro de la misma transacción. La usa la
   * API de integración para el usuario provisional de los firmantes de firma simple (que firman
   * desde `/sign/:token` sin iniciar sesión). `null` deja al firmante sin cuenta, como siempre.
   */
  resolveSignerAccountId?: (
    manager: EntityManager,
    signer: {
      email: string;
      firstName: string;
      lastName: string;
      signatureType: SIGNATURE_TYPE_ENUM;
    },
  ) => Promise<string | null>;
}

export interface CreateDocumentSignaturesResult {
  id: string;
  status: DOCUMENT_STATUS_ENUM;
  collaboratorsCount: number;
  notificationsCount: number;
  verificationCodesCount: number;
}

/**
 * Orquesta POST /api/v1/signing-workflows (ver historias "Backend: Orquestación para
 * Creación de Documento y Flujo de Firmas" + "Frontend: Carga de Documentos y Configuración de
 * Firmantes" — la segunda redefinió el contrato de la primera: un solo arreglo `collaborators`
 * con collaboratorType SIGNER/WITNESS, en vez de dos arreglos separados, y multipart con el
 * archivo real en vez de un objectKey pre-subido).
 *
 * Trata a todos los colaboradores como invitación por email (accountId siempre null) — no
 * intenta resolver si ese correo ya tiene cuenta en la plataforma.
 *
 * La identidad de cada colaborador sale de uno de dos orígenes (historia "Enviar colaboradores
 * desde Directorio mediante usuario vinculado al crear un documento"): `MANUAL`, con nombre,
 * apellido y correo tal como llegan, o `DIRECTORY`, donde el payload sólo trae `linkedUserId` y
 * la identidad se resuelve desde ese usuario (`DirectoryCollaboratorsService`), ANTES de crear el
 * colaborador y, por tanto, de notificarlo. Los manuales con `addToDirectory` quedan además en el
 * Directorio activo, dentro de la misma transacción.
 *
 * El tipo de firma es del documento, no de cada firmante (historia "Selección de tipo de firma al
 * crear documentos"): llega en `documentData.signatureType`, admite SIMPLE, ADVANCED o
 * BIOMETRIC, y se copia igual a todos los SIGNER — no existe el documento con firmas de tipos distintos. Desde
 * `AddSignatureTypeToDocuments1784300000049` se guarda además en el propio documento, que es de
 * donde lo lee el recibo de crédito.
 *
 * Crea Document -> Collaborator (+ SimpleSignature por firmante, con su arreglo `signatures` —
 * ver historia "Ubicación de firmas por usuario") -> Notification -> verification_code dentro de
 * UNA transacción; los eventos de Kafka (uno por notificación) solo se publican si la
 * transacción hizo commit.
 */
@Injectable()
export class CreateDocumentSignatureFlowUseCase {
  private readonly logger = new Logger(CreateDocumentSignatureFlowUseCase.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly minioService: MinioService,
    private readonly hashService: HashService,
    private readonly documentSigningService: PdfSignatureService,
    private readonly accountMemberService: AccountMemberService,
    private readonly verificationCodeService: VerificationCodeService,
    private readonly notificationEventsProducer: NotificationEventsProducer,
    private readonly documentEventsProducer: DocumentEventsProducer,
    private readonly documentTransactionService: DocumentTransactionService,
    private readonly consumeDocumentCredit: ConsumeDocumentCreditUseCase,
    private readonly reserveDocumentCredit: ReserveDocumentCreditUseCase,
    private readonly documentReviewerService: DocumentReviewerService,
    private readonly assertPlanAction: AssertPlanActionUseCase,
    private readonly directoryCollaborators: DirectoryCollaboratorsService,
    private readonly documentIndexRequest: DocumentIndexRequestService,
    private readonly assertBiometricCredits: AssertBiometricCreditsAvailableUseCase,
    private readonly reserveBiometricCredits: ReserveBiometricSignatureCreditsUseCase,
  ) {}

  async execute(
    createdBy: string,
    accountId: string,
    dto: CreateDocumentSignaturesDto,
    file: Express.Multer.File,
    ip: string,
    origin?: DocumentCreationOrigin,
  ): Promise<BaseResponse<CreateDocumentSignaturesResult>> {
    if (!accountId) {
      throw new BadRequestException(
        'Falta el header X-Account-Id de la cuenta activa',
      );
    }
    if (!file) {
      throw new BadRequestException('Archivo no proporcionado');
    }
    if (file.size > MAX_PDF_FILE_SIZE_BYTES) {
      throw new BadRequestException(
        `El documento debe pesar menos de ${Math.floor(MAX_PDF_FILE_SIZE_BYTES / (1024 * 1024))}MB`,
      );
    }
    // Tipo declarado y bytes reales, antes de leer páginas o subir nada (ver `assertPdfFile`).
    assertPdfFile(file);

    // Historia "Selección de tipo de firma al crear documentos": el tipo de firma es UNA decisión
    // del documento (SIMPLE, ADVANCED o BIOMETRIC) y se aplica igual a todos sus firmantes. Se
    // resuelve acá arriba, una sola vez, para que ningún punto del flujo pueda derivar un tipo
    // distinto por colaborador.
    const payloadSignatureType = dto.documentData.signatureType;
    const documentSignatureType =
      SIGNATURE_TYPE_PAYLOAD_TO_DOMAIN[payloadSignatureType];

    // `requiresDifferentSignatures` quedó como espejo redundante del campo de arriba: si un
    // cliente manda los dos y no coinciden, no hay forma de saber cuál refleja la intención real
    // — se rechaza en vez de elegir uno en silencio.
    if (
      dto.requiresDifferentSignatures &&
      dto.requiresDifferentSignatures !==
        EXPECTED_REQUIRES_DIFFERENT_SIGNATURES[payloadSignatureType]
    ) {
      throw new BadRequestException(
        `requiresDifferentSignatures (${dto.requiresDifferentSignatures}) contradice el tipo de firma del documento (${payloadSignatureType})`,
      );
    }

    const totalSigners = dto.collaborators.filter(
      (c) => c.collaboratorType === PAYLOAD_COLABORATOR_TYPE_ENUM.SIGNER,
    ).length;

    // `ArrayMinSize(1)` del DTO solo garantiza que haya colaboradores: un documento con puros
    // WITNESS nace en PENDING y no puede completarse nunca porque no hay a quién pedirle una firma.
    if (totalSigners === 0) {
      throw new BadRequestException(
        'El documento debe tener al menos un colaborador de tipo SIGNER',
      );
    }

    // El RFC se compara contra el certificado de la e.firma: sin firma avanzada no hay contra qué.
    if (
      payloadSignatureType !== PAYLOAD_SIGNATURE_TYPE_ENUM.ADVANCED &&
      dto.collaborators.some(
        (c) =>
          c.collaboratorType === PAYLOAD_COLABORATOR_TYPE_ENUM.SIGNER &&
          c.signerTaxId,
      )
    ) {
      throw new BadRequestException(
        'El RFC del firmante sólo se admite en documentos con firma avanzada',
      );
    }

    /**
     * Historia "Hacer obligatorias las coordenadas de posición de firma". El DTO ya lo exige para
     * las peticiones HTTP; se repite aquí porque el caso de uso no debe depender de que alguien
     * lo haya llamado a través del `ValidationPipe`. Un firmante sin posición firmaba sin que su
     * firma apareciera en el PDF.
     */
    const signerWithoutPosition = dto.collaborators.find(
      (c) =>
        c.collaboratorType === PAYLOAD_COLABORATOR_TYPE_ENUM.SIGNER &&
        !c.signatures?.length,
    );
    if (signerWithoutPosition) {
      throw new BadRequestException(
        `Es obligatorio indicar la ubicación de la firma de cada firmante: falta la de ${describeCollaborator(signerWithoutPosition)}`,
      );
    }

    const activeAccount = await this.accountMemberService.assertIsActiveMember(
      createdBy,
      accountId,
    );

    // Bug corregido: "requiere aprobación" depende de que exista alguien con permisos dentro de
    // una organización para aprobarlo — una cuenta PERSONAL no tiene miembros ni permisos que
    // ejercer esa aprobación. El frontend ya oculta la opción para cuentas PERSONAL; esto la
    // rechaza también aquí para que un cliente distinto (u otro bug en el frontend) no pueda
    // colar un documento personal con requiresApproval=true que nunca podría aprobarse.
    if (
      dto.documentData.requiresApproval === true &&
      activeAccount.accountType !== ACCOUNT_TYPE_ENUM.ORGANIZATION
    ) {
      throw new BadRequestException(
        'Solo las cuentas de tipo ORGANIZATION pueden requerir aprobación en un documento',
      );
    }

    const requiresApproval = dto.documentData.requiresApproval === true;

    /**
     * La firma biométrica es una capacidad del plan (`graphSignatureBiometrics`), y la pantalla
     * esconde la opción cuando falta; esto la rechaza para el cliente que no la esconda. Va antes
     * de subir el archivo, como el resto de las validaciones baratas. Sin `requiredCredits`: el
     * saldo lo decide la reserva documental dentro de la transacción (`reserveDocumentCredit`),
     * igual que el consumo en los otros tipos.
     */
    if (documentSignatureType === SIGNATURE_TYPE_ENUM.BIOMETRIC) {
      await this.assertPlanAction.execute({
        userId: createdBy,
        accountId,
        action: PLAN_ACTION_ENUM.GRAPH_SIGNATURE_BIOMETRICS,
      });
    }

    /**
     * Cada firmante de un documento biométrico necesita su crédito biométrico. Se comprueba aquí,
     * antes de subir el PDF y de abrir la transacción: sin saldo para todos, el documento no se
     * crea, no se reserva nada y Didit no se llama. 402 `INSUFFICIENT_BIOMETRIC_CREDITS` con
     * cuántos hacen falta y cuántos hay. Se repite dentro de la transacción por si el saldo cambió
     * mientras se subía el archivo.
     */
    const biometricSigners =
      documentSignatureType === SIGNATURE_TYPE_ENUM.BIOMETRIC
        ? totalSigners
        : 0;
    await this.assertBiometricCredits.execute({
      accountId,
      userId: createdBy,
      biometricSigners,
    });

    /**
     * Mandar aprobador y a la vez decir que no hace falta aprobación es una contradicción, y se
     * rechaza en vez de resolverla en silencio: ignorar el campo crearía un documento que sale
     * directo a firma cuando quien lo mandó creía haber pedido una revisión, y honrarlo crearía
     * lo contrario. Mismo criterio con el que este flujo ya trata `requiresDifferentSignatures`
     * cuando contradice al tipo de firma.
     */
    if (!requiresApproval && dto.documentData.reviewerUserId) {
      throw new BadRequestException(
        'reviewerUserId solo puede enviarse cuando requiresApproval es true',
      );
    }

    /**
     * Se valida ANTES de subir el archivo y de abrir la transacción: si el aprobador elegido ya
     * no puede aprobar, lo barato es enterarse aquí y no después de haber escrito el PDF en
     * Minio y cobrado un crédito.
     */
    const reviewerAccountId = requiresApproval
      ? await this.documentReviewerService.resolveReviewerAccountId(
          dto.documentData.reviewerUserId!,
          activeAccount.organizationId,
        )
      : null;

    /**
     * Se resuelve aquí, antes de subir el archivo y de abrir la transacción: un `linkedUserId` que
     * no está en el Directorio activo es un error del payload, y lo barato es enterarse antes de
     * escribir el PDF en Minio y de cobrar el crédito.
     */
    const identities = await this.resolveCollaboratorIdentities(
      activeAccount,
      dto.collaborators,
    );

    const totalPages = await this.documentSigningService.getPdfPages(file);

    // Antes de subir el archivo: una posición fuera del documento es un error del payload, y
    // enterarse después dejaría un PDF huérfano en Minio.
    assertSignaturePositionsInsideDocument(
      dto.collaborators.flatMap((c) =>
        c.collaboratorType === PAYLOAD_COLABORATOR_TYPE_ENUM.SIGNER
          ? (c.signatures ?? [])
          : [],
      ),
      totalPages,
    );

    const originalHash = await this.hashService.generateFileHash(file);

    const uploadResponse = await this.minioService.uploadObject(
      { file, name: file.originalname },
      BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
    );
    if (uploadResponse.status !== FILE_STATUS_ENUM.FILE_CREATED) {
      throw new Error('Error guardando archivo en bucket Minio');
    }

    const isSequential = dto.documentData.isSequential ?? true;

    /**
     * El default vive acá y no sólo en la columna: `documentRepo.create()` sí respeta el default
     * de la entidad cuando la propiedad viene `undefined`, pero un `false` explícito y un campo
     * ausente se distinguen mal a simple vista más abajo. Resolverlo en una línea con nombre deja
     * la regla —"quien no opina, indexa"— escrita donde se lee, y no deducida del esquema.
     *
     * Por encima de la casilla del documento manda el interruptor de la organización
     * (`organizations.index_documents`): apagado, nada entra a Búsqueda Inteligente aunque el
     * cliente mande `isIndexable: true`. La pantalla ya esconde la opción en ese caso; esto cubre
     * a un cliente que no la esconda o que tenga el catálogo de cuentas desactualizado.
     */
    const { allowsIndexing, organizationName } =
      await this.findOrganizationIndexing(activeAccount.organizationId);
    const isIndexable =
      allowsIndexing && (dto.documentData.isIndexable ?? true);

    // Defensa en profundidad (ver signature-collision.util.ts): valida ANTES de tocar la base de
    // datos, agrupando por página todas las posiciones de todos los firmantes del payload.
    const positionsByPage = new Map<number, SignaturePositionDto[]>();
    for (const participant of dto.collaborators) {
      for (const position of participant.signatures ?? []) {
        const positionsOnPage = positionsByPage.get(position.page) ?? [];
        positionsOnPage.push(position);
        positionsByPage.set(position.page, positionsOnPage);
      }
    }
    assertNoOverlappingSignaturePositions(positionsByPage);

    const created = await this.dataSource.transaction(async (manager) => {
      const documentRepo = manager.getRepository(DocumentEntity);
      const collaboratorRepo = manager.getRepository(CollaboratorEntity);
      const notificationRepo = manager.getRepository(NotificationEntity);
      const simpleSignatureRepo = manager.getRepository(SimpleSignatureEntity);

      const document = await documentRepo.save(
        documentRepo.create({
          objectKey: uploadResponse.fileId,
          fileName: dto.documentData.fileName,
          fileType: file.mimetype,
          totalPages,
          ipAddress: ip,
          originalHash,
          /**
           * Con aprobación el documento nace esperando al reviewer, no a los firmantes: es la
           * distinción que hace posible bloquear la firma (ver `SignDocumentUseCase`, que sólo
           * admite `PENDING_SIGNATURE`) sin depender de que nadie se acuerde de comprobar
           * `requiresApproval` en cada camino.
           */
          status: requiresApproval
            ? DOCUMENT_STATUS_ENUM.PENDING_APPROVAL
            : DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
          createdBy,
          accountId,
          organizationId: activeAccount.organizationId,
          requiresApproval,
          totalSigners,
          isSequential,
          isIndexable,
          /**
           * Sólo el alta interna decide los recordatorios: un alta por API key guarda `false`
           * aunque el contrato de integración llegara a traer el campo. Comparar con `=== true`
           * deja el campo ausente en `false` sin depender del default de la columna.
           */
          remindersEnabled:
            !origin?.apiKeyId && dto.documentData.remindersEnabled === true,
          /**
           * El tipo de firma se guarda EN el documento, y no sólo copiado en cada firmante como
           * hasta ahora: es una decisión del documento y quien la necesite —el recibo de crédito,
           * aquí abajo— debe poder leerla de una sola fila en vez de deducirla de sus
           * colaboradores.
           */
          signatureType: documentSignatureType,
          createdViaApiKeyId: origin?.apiKeyId ?? null,
        }),
      );

      /**
       * Antes del cobro a propósito: si el gancho del origen falla —p. ej. la clave de idempotencia
       * ya la usó otra petición—, la transacción se deshace sin haber tocado el saldo.
       */
      await origin?.onDocumentSaved?.(manager, document);

      /**
       * El crédito se cobra AQUÍ: con el documento ya guardado —hace falta su id para el recibo—
       * y dentro de la misma transacción, así que si no hay saldo el documento se deshace con
       * ella. Al revés (cobrar antes) haría falta inventar un id, y un fallo posterior dejaría un
       * crédito gastado sin documento que lo justifique.
       *
       * Se le pasa el `manager` a propósito: con transacción propia, el consumo quedaría
       * confirmado aunque el resto del alta —los colaboradores, las notificaciones— reventara
       * después, y el usuario habría pagado por un documento que no existe.
       */
      const creditInput = {
        documentId: document.id,
        accountId,
        userId: createdBy,
        /**
         * Del documento ya guardado, no de `documentSignatureType` ni del payload: el recibo
         * tiene que decir con qué se firma el documento que realmente quedó escrito. Si una
         * regla futura corrigiera el tipo al guardar, el cobro seguiría contando lo mismo que
         * la fila.
         */
        signatureType: toBillingSignatureType(document.signatureType),
      };

      /**
       * Un documento biométrico no se cobra al crearse: su crédito documental queda RESERVADO y se
       * consume cuando el documento se completa, o vuelve al saldo si se rechaza o se cancela antes
       * (ver `FinalizeBiometricSignatureCreditsUseCase`). Los demás tipos se cobran en el acto, como
       * siempre. Los dos caminos corren en esta misma transacción: sin saldo, no hay documento.
       *
       * El perfil de esa reserva es el que paga también los créditos biométricos de los firmantes,
       * que se apartan más abajo, cuando ya existen los colaboradores.
       */
      let biometricBillingProfileId: string | null = null;
      if (document.signatureType === SIGNATURE_TYPE_ENUM.BIOMETRIC) {
        await this.assertBiometricCredits.execute(
          { accountId, userId: createdBy, biometricSigners },
          manager,
        );
        const documentReservation = await this.reserveDocumentCredit.execute(
          creditInput,
          manager,
        );
        biometricBillingProfileId = documentReservation.billingProfileId;
      } else {
        await this.consumeDocumentCredit.execute(creditInput, manager);
      }

      await this.documentTransactionService.createInitial(
        document.id,
        originalHash,
        manager,
      );

      const notificationEvents: {
        notification: NotificationEntity;
        collaboratorId: string;
      }[] = [];
      let verificationCodesCount = 0;
      let anyRequiresVerification = false;
      /** Firmantes biométricos ya guardados: a cada uno se le aparta un crédito biométrico. */
      const biometricCollaboratorIds: string[] = [];
      // Bug corregido: este loop nunca asignaba signingOrder a los firmantes (a diferencia de
      // DocumentService.create(), que sí lo hace vía signerIds.map((_, index) => ...)) — con
      // signingOrder siempre null, getNextPendingSigner() (base de "a quién le toca firmar" en
      // sign()/reject()/las notificaciones) no tenía ningún orden real que respetar para
      // documentos isSequential=true creados por este endpoint, que es el único que usa el
      // frontend. Se numera solo entre los SIGNER, en el orden en que vienen en el payload.
      let signerIndex = 0;

      // Historia "Habilitar ordenamiento Drag and Drop para firmantes requeridos": el frontend
      // manda orderIndex reflejando el orden tras el arrastre manual — si viene en todos los
      // colaboradores, se ordena explícitamente sobre esa base en vez de confiar en que el
      // arreglo ya llegó en el orden correcto (si algún colaborador no lo trae, se conserva el
      // orden de aparición en el payload, comportamiento previo a esta historia).
      const orderedCollaborators = dto.collaborators.every(
        (c) => typeof c.orderIndex === 'number',
      )
        ? [...dto.collaborators].sort((a, b) => a.orderIndex! - b.orderIndex!)
        : dto.collaborators;

      for (const participant of orderedCollaborators) {
        const isSigner =
          participant.collaboratorType === PAYLOAD_COLABORATOR_TYPE_ENUM.SIGNER;
        // Ya resuelta: la del payload para MANUAL, la del usuario vinculado para DIRECTORY.
        const identity = identities.get(participant)!;

        // Se crea para todo SIGNER de este flujo — `simpleSignatureId` asignado distingue a estos
        // colaboradores de los creados por el endpoint POST /document más antiguo (que nunca lo
        // asigna y sigue cayendo al apilado automático en finalizeSignedDocument, sin cambios).
        // Desde la historia "Hacer obligatorias las coordenadas de posición de firma" el arreglo
        // nunca llega vacío (se rechaza arriba); los documentos anteriores sí pueden tenerlo, y
        // para ellos sigue significando "se firma sin estampado visual".
        let simpleSignatureId: string | null = null;
        if (isSigner) {
          const simpleSignature = await simpleSignatureRepo.save(
            simpleSignatureRepo.create({
              signatureCoordinates: (participant.signatures ?? []).map(
                (position) => ({
                  signatureId: position.signatureId ?? uuid4(),
                  page: position.page,
                  xRatio: position.xRatio,
                  yRatio: position.yRatio,
                  widthRatio: position.widthRatio,
                  heightRatio: position.heightRatio,
                }),
              ),
            }),
          );
          simpleSignatureId = simpleSignature.id;
        }

        // Sólo con origen que lo pida (integración): el resto sigue creando firmantes sin cuenta.
        const signerAccountId =
          isSigner && origin?.resolveSignerAccountId
            ? await origin.resolveSignerAccountId(manager, {
                email: identity.email.toLowerCase(),
                firstName: identity.firstName,
                lastName: identity.lastName,
                signatureType: documentSignatureType,
              })
            : null;

        const collaborator = await collaboratorRepo.save(
          collaboratorRepo.create({
            documentId: document.id,
            accountId: signerAccountId,
            // Normalizado igual que `users.email` (ver UserService): mientras el colaborador no
            // tiene cuenta vinculada, este correo es su única identidad, y todo lo que lo
            // empareja después —listado "Por firmar", vinculación de cuenta, firma y rechazo—
            // lo compara contra el correo ya normalizado del usuario. Guardarlo tal cual se
            // tecleó dejaba invisibles en "Por firmar" a los firmantes invitados con
            // mayúsculas (ver el bug corregido en DocumentService.findWithFilters).
            email: identity.email.toLowerCase(),
            firstName: identity.firstName,
            lastName: identity.lastName,
            // El WITNESS guarda su identificador fiscal; para un firmante se descarta lo que mande
            // el cliente en `taxId` (ver `CollaboratorPayloadDto.taxId`). La única excepción es el
            // RFC registrado para un firmante avanzado (`signerTaxId`): no se
            // captura por capturar, es contra lo que se compara el titular de su certificado.
            taxId: isSigner
              ? (participant.signerTaxId ?? null)
              : (participant.taxId ?? null),
            colaboratorType:
              COLABORATOR_TYPE_PAYLOAD_TO_DOMAIN[participant.collaboratorType],
            signatureType: isSigner ? documentSignatureType : null,
            simpleSignatureId,
            signingOrder: isSigner ? signerIndex : null,
            status: COLLABORATOR_STATUS_ENUM.PENDING,
            ipAddress: ip,
          }),
        );
        if (isSigner) {
          signerIndex += 1;
        }
        if (
          isSigner &&
          collaborator.signatureType === SIGNATURE_TYPE_ENUM.BIOMETRIC
        ) {
          biometricCollaboratorIds.push(collaborator.id);
        }

        const notification = await notificationRepo.save(
          notificationRepo.create({
            collaboratorId: collaborator.id,
            documentId: document.id,
            isNotified: false,
            // Siempre WATCHER: este endpoint trata a todos los colaboradores como invitación
            // por email (accountId null) — el criterio es "¿tiene cuenta?", no su rol.
            actorType: ACTOR_TYPE_ENUM.WATCHER,
            notificationChannelSource: NOTIFICATION_CHANNEL_ENUM.EMAIL,
            delivered: false,
          }),
        );
        notificationEvents.push({
          notification,
          collaboratorId: collaborator.id,
        });
        /**
         * El evento va a la outbox, en esta misma transacción: si el alta revierte, el evento
         * desaparece con ella. El correo —de firmante o de testigo según `colaboratorType`, incluida
         * la invitación inmediata de firma SIMPLE sin orden— lo manda después del commit
         * `SendPendingSignatureNotificationUseCase`, al consumirlo. Nada de este flujo envía
         * correo directamente.
         */
        await this.notificationEventsProducer.enqueueCreated(manager, {
          notificationId: notification.id,
          documentId: document.id,
          collaboratorId: collaborator.id,
          actorType: notification.actorType,
          notificationChannelSource: notification.notificationChannelSource,
          actorUserId: createdBy,
        });

        if (isSigner) {
          // Regla de negocio reforzada en el backend, no solo confiada del payload (ver
          // historia): un documento de firma SIMPLE siempre requiere 2FA sin importar lo que
          // mande el cliente; en ADVANCED y BIOMETRIC el código inicial se envía a quien marcó
          // la casilla. OJO: si al menos uno la marca, el documento queda con
          // `requiresVerification` y TODOS sus firmantes deben validar un código antes de
          // firmar (los demás lo piden con `POST /document/:id/verification-codes`). Es el
          // comportamiento esperado, confirmado en la revisión de la firma biométrica.
          const needsVerification =
            documentSignatureType === SIGNATURE_TYPE_ENUM.SIMPLE
              ? true
              : participant.requiresTwoFactorAuth === true;

          if (needsVerification) {
            anyRequiresVerification = true;
            verificationCodesCount += 1;
            await this.verificationCodeService.issue(
              document.id,
              collaborator.id,
              VERIFICATION_EVENT_ENUM.SIGN_DOCUMENT,
              ip,
              manager,
            );
          }
        }
      }

      if (anyRequiresVerification) {
        await documentRepo.update(document.id, {
          requiresVerification: true,
        });
      }

      /**
       * Bug corregido: el crédito biométrico de cada firmante se apartaba hasta que abría su sesión
       * de Didit, así que el saldo no bajaba al crear el documento —y otro documento podía gastarse
       * los créditos que éste ya necesitaba—. `reserveForCollaborators` existía desde la 098, pero
       * el alta nunca lo llamaba; el resto del ciclo (intento, firma, rechazo, cancelación) ya
       * suponía que la reserva venía de aquí.
       *
       * Uno por firmante biométrico, en esta misma transacción: sin saldo para todos (402), el
       * documento no se crea. Es idempotente por documento y colaborador, así que reprocesar el
       * alta del mismo documento no aparta otro crédito; cuando el firmante abre su sesión, el
       * intento se asocia a esta reserva en vez de crear otra.
       */
      if (biometricCollaboratorIds.length > 0) {
        await this.reserveBiometricCredits.reserveForCollaborators(
          {
            documentId: document.id,
            collaboratorIds: biometricCollaboratorIds,
            billingProfileId: biometricBillingProfileId ?? undefined,
          },
          manager,
        );
      }

      /**
       * Dentro de la transacción: si el documento no llega a crearse, tampoco quedan contactos
       * nuevos en el Directorio. `addToDirectory` sólo cuenta para los capturados a mano; los del
       * Directorio ya están en él.
       */
      await this.directoryCollaborators.addManualCollaboratorsToDirectory(
        manager,
        activeAccount,
        dto.collaborators
          .filter(
            (participant) =>
              !isDirectoryCollaborator(participant) &&
              participant.addToDirectory === true,
          )
          .map((participant) => identities.get(participant)!),
      );

      /**
       * El reviewer es un colaborador más —misma tabla, misma transacción— y no una columna del
       * documento: así la decisión que tome queda registrada con su fecha y su nota en la misma
       * fila que todo lo demás, y el día que se admita más de un aprobador no hay que cambiar el
       * modelo. Va al final del arreglo a propósito: no tiene `signingOrder`, así que no compite
       * por el turno de firma.
       */
      if (reviewerAccountId) {
        const reviewer = await collaboratorRepo.save(
          collaboratorRepo.create({
            documentId: document.id,
            accountId: reviewerAccountId,
            colaboratorType: COLABORATOR_TYPE_ENUM.REVIEWER,
            status: COLLABORATOR_STATUS_ENUM.PENDING,
            // Sin `signatureType` ni `signingOrder`: el reviewer no firma, autoriza.
            ipAddress: ip,
          }),
        );

        const reviewerNotification = await notificationRepo.save(
          notificationRepo.create({
            collaboratorId: reviewer.id,
            documentId: document.id,
            isNotified: false,
            // ACCOUNT y no WATCHER como el resto: al aprobador se le eligió de la lista de
            // miembros de la organización, así que tiene cuenta en la plataforma por definición.
            actorType: ACTOR_TYPE_ENUM.ACCOUNT,
            notificationChannelSource: NOTIFICATION_CHANNEL_ENUM.EMAIL,
            delivered: false,
          }),
        );
        notificationEvents.push({
          notification: reviewerNotification,
          collaboratorId: reviewer.id,
        });
        await this.notificationEventsProducer.enqueueCreated(manager, {
          notificationId: reviewerNotification.id,
          documentId: document.id,
          collaboratorId: reviewer.id,
          actorType: reviewerNotification.actorType,
          notificationChannelSource:
            reviewerNotification.notificationChannelSource,
          actorUserId: createdBy,
        });
        /**
         * El anuncio de que hay una aprobación esperando se registra dentro de esta transacción y
         * se publica después del commit (ver `OutboxService`): un documento que no llegue a
         * guardarse no puede haber pedido aprobación a nadie.
         */
        await this.documentEventsProducer.enqueueApprovalEvent(
          manager,
          DOCUMENT_KAFKA_TOPICS.APPROVAL_REQUESTED,
          {
            organization: organizationName,
            documentId: document.id,
            fileName: document.fileName,
            actorUserId: createdBy,
            collaboratorId: reviewer.id,
          },
        );
      }

      await this.documentIndexRequest.enqueue(
        manager,
        document,
        organizationName,
        createdBy,
      );

      return {
        document,
        notificationEvents,
        verificationCodesCount,
      };
    });

    const { document, notificationEvents, verificationCodesCount } = created;

    this.documentEventsProducer.emitCreated({
      documentId: document.id,
      fileName: document.fileName,
      organization: organizationName,
      actorUserId: createdBy,
      ...(origin && {
        createdViaApiKeyId: origin.apiKeyId,
        createdViaApiKeyName: origin.apiKeyName,
      }),
    });

    /**
     * Publica lo que la transacción dejó en la outbox: las notificaciones de cada colaborador,
     * con aprobación el `document.approval_requested` y, si es indexable, el `document.index`. Después del commit y best-effort: si Kafka
     * falla, las filas quedan pendientes y las publica el siguiente `flush` (ver `OutboxService`),
     * así que un fallo aquí nunca deshace un documento que ya quedó creado.
     */
    try {
      await this.documentEventsProducer.flushOutbox();
    } catch (error) {
      this.logger.error(
        `No se pudo publicar la outbox tras crear el documento ${document.id}; queda pendiente para el siguiente flush: ${error}`,
      );
    }

    return {
      success: true,
      message: 'Documento y flujo de firmas creados correctamente',
      data: {
        id: document.id,
        status: document.status,
        collaboratorsCount: notificationEvents.length,
        notificationsCount: notificationEvents.length,
        verificationCodesCount,
      },
    };
  }

  /**
   * Resuelve la identidad (nombre, apellido y correo) de cada colaborador del payload.
   *
   * - `MANUAL`: la del payload. Se exige aquí también —no sólo en el DTO— porque el caso de uso no
   *   debe depender de que lo hayan llamado a través del `ValidationPipe`.
   * - `DIRECTORY`: la del usuario vinculado, resuelta en una sola consulta para todos, siempre
   *   dentro del Directorio de la cuenta activa.
   *
   * Antes de resolver nada comprueba la coherencia de cada colaborador con su `source`
   * (`collaboratorSourceViolations`): la misma regla del DTO, para no depender del `ValidationPipe`.
   *
   * @param activeAccount - Cuenta activa ya validada; define el Directorio.
   * @param collaborators - Colaboradores del payload.
   * @returns Un mapa del colaborador del payload (por referencia) a su identidad.
   *
   * @throws {BadRequestException} (400) Si a un colaborador manual le falta nombre, apellido o
   *   correo, si uno del Directorio no trae `linkedUserId`, o si ese usuario no existe o no está
   *   vinculado a un contacto vigente del Directorio activo.
   *
   * @example
   * ```ts
   * const identities = await this.resolveCollaboratorIdentities(activeAccount, dto.collaborators);
   * identities.get(dto.collaborators[0])!.email; // 'ana@example.com'
   * ```
   */
  private async resolveCollaboratorIdentities(
    activeAccount: Pick<AccountEntity, 'id' | 'accountType' | 'organizationId'>,
    collaborators: readonly CollaboratorPayloadDto[],
  ): Promise<Map<CollaboratorPayloadDto, CollaboratorIdentity>> {
    for (const participant of collaborators) {
      const [violation] = collaboratorSourceViolations(participant);
      if (violation) throw new BadRequestException(violation);
    }

    const fromDirectory = collaborators.filter(isDirectoryCollaborator);
    if (fromDirectory.some((participant) => !participant.linkedUserId)) {
      throw new BadRequestException(
        'Un colaborador del Directorio debe traer linkedUserId; un contacto sin usuario vinculado se envía como MANUAL',
      );
    }

    const linkedIdentities =
      await this.directoryCollaborators.resolveLinkedCollaborators(
        activeAccount,
        fromDirectory.map((participant) => participant.linkedUserId!),
      );

    return new Map(
      collaborators.map((participant) => {
        if (isDirectoryCollaborator(participant)) {
          return [
            participant,
            linkedIdentities.get(participant.linkedUserId!)!,
          ];
        }
        if (
          !participant.firstName ||
          !participant.lastName ||
          !participant.email
        ) {
          throw new BadRequestException(
            'Un colaborador capturado a mano debe traer nombre, apellido y correo',
          );
        }
        return [
          participant,
          {
            firstName: participant.firstName,
            lastName: participant.lastName,
            email: participant.email,
          },
        ];
      }),
    );
  }

  /**
   * Lee de la organización de la cuenta activa lo que la indexación necesita: si permite que sus
   * documentos entren a Búsqueda Inteligente y su nombre, que viaja en `document.index`.
   *
   * Una cuenta PERSONAL no tiene organización y no está sujeta a este interruptor: decide sólo la
   * casilla de cada documento. Tampoco se bloquea si la organización no aparece —la membresía se
   * acaba de validar contra ella, así que no debería pasar—: el error correcto para ese caso no es
   * un documento sin indexar.
   *
   * @param organizationId - Organización de la cuenta activa, o `null` en cuentas PERSONAL.
   * @returns `allowsIndexing` en `false` sólo si la organización existe y tiene `indexDocuments`
   *   apagado; `organizationName` en `null` si no hay organización.
   *
   * @example
   * ```ts
   * await this.findOrganizationIndexing('org-1'); // { allowsIndexing: true, organizationName: 'Acme' }
   * await this.findOrganizationIndexing(null); // { allowsIndexing: true, organizationName: null }
   * ```
   */
  private async findOrganizationIndexing(
    organizationId: string | null,
  ): Promise<{ allowsIndexing: boolean; organizationName: string | null }> {
    if (!organizationId) {
      return { allowsIndexing: true, organizationName: null };
    }

    const organization = await this.dataSource
      .getRepository(OrganizationEntity)
      .findOne({
        where: { id: organizationId },
        select: { id: true, name: true, indexDocuments: true },
      });

    return {
      allowsIndexing: organization?.indexDocuments ?? true,
      organizationName: organization?.name ?? null,
    };
  }
}
