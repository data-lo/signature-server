import { createHash } from 'crypto';
import { CloseBiometricReservationsUseCase } from 'src/billing/credits/close-biometric-reservations.use-case';
import { ReminderScheduleService } from 'src/document/reminders/reminder-schedule.service';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { IsNull } from 'typeorm';
import { GuestSigningAccessService } from '../services/guest-signing-access.service';
import { SigningLinkService } from 'src/signing-invitation/signing-link.service';
import { SigningInvitationService } from 'src/signing-invitation/signing-invitation.service';
import { BiometricSignatureAttemptEntity } from 'src/biometric-signature/entities/biometric-signature-attempt.entity';
import { GUEST_SIGNING_ACCESS_PURPOSE_ENUM } from '../enum/guest-signing-access-purpose.enum';
import { DocumentService } from '../document.service';
import { WitnessNotificationService } from '../services/witness-notification.service';
import { DocumentEntity } from '../entities/document.entity';
import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DOCUMENT_STATUS_ENUM } from '../enum/document-status.enum';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import { COLLABORATOR_STATUS_ENUM } from '../enum/collaborator-status.enum';
import { FILE_STATUS_ENUM } from 'src/common/minio/enums/file-status-enum';
import { BUCKET_TYPES_ENUM } from 'src/common/minio/enums/bucket-types.enum';
import { MinioService } from 'src/common/minio/minio.service';
import { HashService } from 'src/common/hash/hash.service';
import { UserService } from 'src/user/user.service';
import { PdfSignatureService } from 'src/common/document-signing/document-signing.service';
import { SignatureService } from 'src/signature/signature.service';
import { EmailService } from 'src/common/email/email.service';
import { AuditService } from 'src/audit/audit.service';
import { DocumentEventsProducer } from 'src/kafka/document-events.producer';
import { AccountMemberService } from 'src/account/account-member.service';
import { VerificationCodeService } from '../verification-code.service';
import { MAX_PDF_FILE_SIZE_BYTES } from 'src/common/constants/file-upload.constants';
import { DocumentTransactionService } from '../document-transaction.service';
import { collaboratorDisplayName } from '../utils/collaborator-display.util';
import { EfirmaService } from 'src/efirma/efirma.service';
import { SealDocumentUseCase } from '../seal/use-cases/seal-document.use-case';
import { DocumentSealingJobEntity } from '../seal/entities/document-sealing-job.entity';
import { PUBLIC_SEALING_STATUS_ENUM } from '../interfaces/responses/document-public-view-response';
import { SealingRequestSnapshotService } from '../seal/services/sealing-request-snapshot.service';
import { RegisterDocumentSealingJobUseCase } from '../seal/use-cases/register-document-sealing-job.use-case';
import { SEALING_TYPE_ENUM } from '../seal/enums/sealing-type.enum';
import { SEALING_JOB_STATUS_ENUM } from '../seal/enums/sealing-job-status.enum';
import { IncompleteSimpleSignatureDataException } from '../seal/exceptions/seal.exceptions';
import { SealEntity } from '../seal/entities/seal.entity';
import { SEAL_ARTIFACT_ENUM } from '../seal/seal-artifacts';
import { VERIFICATION_EVENT_ENUM } from '../enum/verification-event.enum';
import {
  ADVANCED_SIGNATURE_BACKING_LABEL,
  ADVANCED_SIGNATURE_TYPE_LABEL,
  SIMPLE_SIGNATURE_BACKING_LABEL,
  SIMPLE_SIGNATURE_TYPE_LABEL,
} from '../summary-document/signature-legal-text';
import { SummaryDocumentService } from '../summary-document/summary-document.service';
import { AdvancedSummaryDocumentService } from '../summary-document/advanced-summary-document.service';
import { SignatureQrService } from '../services/signature-qr.service';
import { SIGNATURE_TYPE_ENUM } from '../enum/signature-type.enum';
import { DOCUMENT_VIEW_ENUM } from '../enum/document-view.enum';
import { DOCUMENT_SORT_FIELD_ENUM } from '../enum/document-sort-field.enum';
import { DOCUMENT_PARTICIPATION_ENUM } from '../enum/document-participation.enum';
import { SIGNING_CREDENTIAL_STATUS_ENUM } from 'src/user/enums/signing-credential-status.enum';

// Use cases
import { CreateDocumentUseCase } from './create-document.use-case';
import { GetDocumentsUseCase } from './get-documents.use-case';
import { GetDocumentUseCase } from './get-document.use-case';
import { SignDocumentUseCase } from './sign-document.use-case';
import { RejectDocumentUseCase } from './reject-document.use-case';
import { FinalizeBiometricSignatureCreditsUseCase } from 'src/billing/credits/finalize-biometric-signature-credits.use-case';
import { DOCUMENT_CLOSURE_REASON_ENUM } from 'src/billing/enums/document-closure-reason.enum';
import { RequestDocumentVerificationCodeUseCase } from './request-document-verification-code.use-case';
import { VerifyDocumentCodeUseCase } from './verify-document-code.use-case';
import { SubmitDocumentForCancellationUseCase } from './submit-document-for-cancellation.use-case';
import { ConfirmDocumentCancellationUseCase } from './confirm-document-cancellation.use-case';
import { GetPublicDocumentUseCase } from './get-public-document.use-case';
import { GetPublicSealArtifactUseCase } from './get-public-seal-artifact.use-case';
import { GetPublicAdvancedSignatureUseCase } from './get-public-advanced-signature.use-case';
import { LinkDocumentCollaboratorUseCase } from './link-document-collaborator.use-case';
import { UpdateDocumentUseCase } from './update-document.use-case';
import { DeleteDocumentUseCase } from './delete-document.use-case';
import { SubmitDocumentForAuthorizationUseCase } from './submit-document-for-authorization.use-case';
import { GetDocumentFileUrlUseCase } from './get-document-file-url.use-case';
import { DocumentAuthorizationPolicy } from '../policies/document-authorization.policy';
import { DocumentReadAccessService } from '../services/document-read-access.service';
import { AuthorizationService } from 'src/authorization/services/authorization.service';
import { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { ACTION_KEY_ENUM } from 'src/roles/enums/action-key.enum';
import { PERMISSION_SCOPE_ENUM } from 'src/roles/enums/permission-scope.enum';
import { RESOURCE_KEY_ENUM } from 'src/roles/enums/resource-key.enum';

/**
 * El contexto que `PermissionsGuard` dejaría en la petición para un miembro raso: puede leer
 * documentos, pero sólo los propios o aquellos en los que participa (`DOCUMENT.READ_OWN`).
 *
 * Es el alcance con el que estas pruebas ejercitan `GET /signing-workflows/:workflowId`, porque es el que hace
 * trabajo: con `ORGANIZATION` la Policy dejaría pasar cualquier documento del tenant y estos
 * escenarios —creador, firmante, invitado por correo, ajeno— dejarían de distinguirse.
 */
/**
 * Instancia REAL de `DocumentEntity`, no un objeto plano.
 *
 * `DocumentAuthorizationPolicy` cae en `document.isAccessibleBy()` cuando el caso de uso no
 * resolvió ninguna participación —el escenario del usuario ajeno—, y un literal con forma de
 * documento no trae ese método: la prueba fallaría con un `TypeError` en vez de con el 403 que
 * está comprobando.
 */
function asDocumentEntity(fields: Partial<DocumentEntity>): DocumentEntity {
  return Object.assign(new DocumentEntity(), fields);
}

function readOwnAuthorization(userId: string): AuthorizationContext {
  return {
    userId,
    organizationId: null,
    accountId: `account-${userId}`,
    roleId: 'member-role-1',
    resource: RESOURCE_KEY_ENUM.DOCUMENT,
    action: ACTION_KEY_ENUM.READ,
    scopes: [PERMISSION_SCOPE_ENUM.OWN],
  };
}

/** Contexto de un miembro de `organizationId`, con los alcances de lectura que le dé su rol. */
function organizationReadAuthorization(
  userId: string,
  organizationId: string,
  scopes: PERMISSION_SCOPE_ENUM[],
): AuthorizationContext {
  return {
    userId,
    organizationId,
    accountId: `account-${userId}-${organizationId}`,
    roleId: 'role-1',
    resource: RESOURCE_KEY_ENUM.DOCUMENT,
    action: ACTION_KEY_ENUM.READ,
    scopes,
  };
}

/** Payload de firma simple congelado que devuelven los dobles de `SealingRequestSnapshotService`. */
const FROZEN_REQUEST = {
  objectKey: 'doc-1/snapshot.json',
  hash: 'a'.repeat(64),
};

function createMockRepository() {
  const repository = {
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn((data) => data),
    save: jest.fn(async (data) => data),
    // { affected: 1 } por defecto: simula un UPDATE condicional exitoso (ver el claim atómico
    // en sign()/reject()/confirmCancellation()) — los tests que quieren simular una carrera
    // perdida sobreescriben esto explícitamente con { affected: 0 }.
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    delete: jest.fn(),
    createQueryBuilder: jest.fn(),
    // La vinculación de cuenta (y la firma de invitado) escriben en transacción: dentro de ella,
    // cualquier `getRepository` devuelve este mismo mock, así que las aserciones sobre `update`
    // siguen viendo esas escrituras.
    manager: { transaction: jest.fn() },
  };
  repository.manager.transaction.mockImplementation(
    async (work: (manager: unknown) => unknown) =>
      work({
        getRepository: () => repository,
        // Historial de huellas del PDF final (`recordFinalDocumentDigest`): insert().into().values().orIgnore().execute().
        createQueryBuilder: () => {
          const insert: Record<string, jest.Mock> = {};
          for (const step of ['insert', 'into', 'values', 'orIgnore']) {
            insert[step] = jest.fn(() => insert);
          }
          insert.execute = jest.fn().mockResolvedValue(undefined);
          return insert;
        },
      }),
  );
  return repository;
}

/**
 * Firmante que sí puede firmar: su credencial está en CONFIGURED, que es lo único que la firma
 * Simple exige (ver `assertCanSignWithSimpleSignature`). Las pruebas que quieren el caso
 * contrario pasan `signingCredentialStatus` en `overrides`.
 */
function buildSigner(
  overrides: Partial<CollaboratorEntity> & {
    userId?: string;
    signingCredentialStatus?: SIGNING_CREDENTIAL_STATUS_ENUM;
  } = {},
) {
  const userId = overrides.userId ?? 'user-1';
  const {
    userId: _omit,
    signingCredentialStatus = SIGNING_CREDENTIAL_STATUS_ENUM.CONFIGURED,
    ...entityOverrides
  } = overrides;
  return {
    id: overrides.id ?? 'collaborator-1',
    documentId: 'doc-1',
    accountId: `account-of-${userId}`,
    email: null,
    colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
    status: COLLABORATOR_STATUS_ENUM.PENDING,
    signingOrder: overrides.signingOrder ?? 0,
    ipAddress: '127.0.0.1',
    account: {
      id: `account-of-${userId}`,
      userId,
      user: {
        id: userId,
        firstName: 'Firmante',
        lastName: 'Uno',
        email: 'firmante@correo.com',
        signatureId: 'signature-1',
        signingCredentialStatus,
      },
    },
    ...entityOverrides,
  } as unknown as CollaboratorEntity;
}

/**
 * Ubicación válida por defecto para las pruebas de firma. La geolocalización es obligatoria para
 * firmar, así que toda llamada a `sign()` que espere completarse debe incluirla.
 */
const TEST_GEOLOCATION = {
  latitude: 19.4326,
  longitude: -99.1332,
  accuracy: 15,
};

describe('casos de uso de documentos', () => {
  let service: DocumentService;
  let documentRepository: ReturnType<typeof createMockRepository>;
  let collaboratorRepository: ReturnType<typeof createMockRepository>;
  let minioService: Record<string, jest.Mock>;
  let hashService: Record<string, jest.Mock>;
  let userService: Record<string, jest.Mock>;
  let documentSigningService: Record<string, jest.Mock>;
  let signatureService: Record<string, jest.Mock>;
  let emailService: Record<string, jest.Mock>;
  let auditService: Record<string, jest.Mock>;
  let documentEventsProducer: Record<string, jest.Mock>;
  let authorizationService: { authorize: jest.Mock };
  let accountMemberService: Record<string, jest.Mock>;
  let witnessNotificationService: { notifyWitnessesOfRejection: jest.Mock };
  let verificationCodeService: Record<string, jest.Mock>;
  let documentTransactionService: Record<string, jest.Mock>;
  let efirmaService: Record<string, jest.Mock>;
  let sealDocumentUseCase: Record<string, jest.Mock>;
  let sealingJobRepository: { findOne: jest.Mock };
  let sealingRequestSnapshots: Record<string, jest.Mock>;
  let registerSealingJob: { execute: jest.Mock };
  let summaryDocumentService: Record<string, jest.Mock>;
  let advancedSummaryDocumentService: Record<string, jest.Mock>;
  let signatureQrService: Record<string, jest.Mock>;
  let guestSigningAccessService: Record<string, jest.Mock>;
  let finalizeBiometricCredits: { onDocumentClosed: jest.Mock };
  let closeBiometricReservations: { execute: jest.Mock };
  let signingInvitations: { issue: jest.Mock };
  let biometricAttemptRepository: ReturnType<typeof createMockRepository>;
  let createDocument: CreateDocumentUseCase;
  let getDocuments: GetDocumentsUseCase;
  let getDocument: GetDocumentUseCase;
  let signDocument: SignDocumentUseCase;
  let rejectDocument: RejectDocumentUseCase;
  let requestDocumentVerificationCode: RequestDocumentVerificationCodeUseCase;
  let verifyDocumentCode: VerifyDocumentCodeUseCase;
  let submitForCancellation: SubmitDocumentForCancellationUseCase;
  let confirmCancellation: ConfirmDocumentCancellationUseCase;
  let getPublicDocument: GetPublicDocumentUseCase;
  let getPublicSealArtifact: GetPublicSealArtifactUseCase;
  let getPublicAdvancedSignature: GetPublicAdvancedSignatureUseCase;
  let linkDocumentCollaborator: LinkDocumentCollaboratorUseCase;
  let updateDocument: UpdateDocumentUseCase;
  let deleteDocument: DeleteDocumentUseCase;
  let submitForAuthorization: SubmitDocumentForAuthorizationUseCase;
  let getDocumentFileUrl: GetDocumentFileUrlUseCase;

  beforeEach(async () => {
    documentRepository = createMockRepository();
    collaboratorRepository = createMockRepository();
    minioService = {
      uploadObject: jest.fn().mockResolvedValue({
        status: FILE_STATUS_ENUM.FILE_CREATED,
        fileId: 'object-key-1',
      }),
      getFile: jest.fn().mockResolvedValue({
        secureUrl: 'https://minio/file',
        expiresIn: 3600,
      }),
      getFileInBytesFormat: jest.fn().mockResolvedValue(Buffer.from('pdf')),
      uploadPdfAObject: jest.fn().mockResolvedValue(undefined),
      deleteFile: jest.fn(),
      replaceFile: jest.fn(),
    };
    hashService = {
      generateFileHash: jest.fn().mockResolvedValue('hash123'),
      // Alimenta el campo "Cifrado" de la hoja de información de firmas.
      generateCiperHash: jest.fn().mockResolvedValue('cifrado-reversible'),
    };
    userService = {
      findOne: jest.fn().mockResolvedValue({
        id: 'creator-1',
        firstName: 'Creador',
        lastName: 'Uno',
        email: 'creador@correo.com',
      }),
    };
    documentSigningService = {
      getPdfPages: jest.fn().mockResolvedValue(3),
      mergeSignatureIntoPdf: jest.fn().mockResolvedValue(Buffer.from('pdf')),
      stampRejectedWatermark: jest.fn().mockResolvedValue(Buffer.from('pdf')),
      stampCancelledWatermark: jest.fn().mockResolvedValue(Buffer.from('pdf')),
      appendPdfPages: jest
        .fn()
        .mockResolvedValue(Buffer.from('pdf-con-hoja-anexada')),
      // Página de prueba fija de 600x800pt — suficiente para verificar que la conversión
      // ratio→puntos y el pageIndex correcto llegan a mergeSignatureIntoPdf sin necesitar un
      // PDF real (eso ya lo cubre document-signing.service.spec.ts).
      resolveRatioPosition: jest.fn(async (_buffer: Buffer, position: any) => ({
        pageIndex: position.page - 1,
        coordinates: {
          x: position.xRatio * 600,
          y: 800 - (position.yRatio + position.heightRatio) * 800,
          width: position.widthRatio * 600,
          height: position.heightRatio * 800,
        },
      })),
    };
    signatureService = {
      findOne: jest.fn().mockResolvedValue({
        id: 'signature-1',
        isActive: true,
        signatureObjectKey: 'sig-key',
        officialCardObjectKey: 'ine-key',
      }),
    };
    emailService = {
      sendDocumentPendingNotification: jest.fn(),
      sendDocumentSignedNotification: jest.fn(),
      sendDocumentCompletedToCreatorNotification: jest.fn(),
      sendDocumentRejectedNotification: jest.fn(),
      sendDocumentCancellationPendingNotification: jest.fn(),
      sendDocumentCancelledNotification: jest.fn(),
      sendVerificationCodeNotification: jest.fn(),
    };
    auditService = { create: jest.fn() };
    witnessNotificationService = {
      notifyWitnessesOfRejection: jest.fn().mockResolvedValue(undefined),
    };
    documentEventsProducer = {
      emitCreated: jest.fn(),
      emitSentToSign: jest.fn(),
      emitCollaboratorSigned: jest.fn(),
      emitSigned: jest.fn(),
      emitRejected: jest.fn(),
      emitCancellationRequested: jest.fn(),
      emitCancelled: jest.fn(),
    };
    /**
     * Por omisión el usuario no tiene membresía en ninguna otra organización: la segunda consulta
     * de `DocumentReadAccessService` responde 403 salvo en las pruebas que la configuran.
     */
    authorizationService = {
      authorize: jest
        .fn()
        .mockRejectedValue(
          new ForbiddenException(
            'No tienes una membresía activa en esta cuenta',
          ),
        ),
    };
    accountMemberService = {
      assertIsActiveMember: jest
        .fn()
        .mockResolvedValue({ id: 'account-1', organizationId: null }),
      findPersonalAccountId: jest
        .fn()
        .mockImplementation((userId: string) =>
          Promise.resolve(`account-of-${userId}`),
        ),
    };
    verificationCodeService = {
      issue: jest.fn(),
      verifyAndConsume: jest.fn(),
      hasConsumedCode: jest.fn().mockResolvedValue(true),
      findConsumedCode: jest.fn().mockResolvedValue(null),
    };
    documentTransactionService = {
      createInitial: jest.fn(),
      registerSignature: jest.fn(),
      findAllForDocument: jest.fn().mockResolvedValue([]),
    };
    // Forma REAL de `SignatureResult` (ver src/efirma/interfaces): este mock devolvía un objeto
    // con las llaves en español (firmaBase64/certificado/...) que `EfirmaService.firmar` no
    // produce, así que los tests pasaban contra un contrato inexistente — y lo que se persiste en
    // `advancedSignature` es justo lo que después se le manda a Seal Service.
    efirmaService = {
      calcularHashDocumento: jest.fn().mockReturnValue('hash-doc-1'),
      verificar: jest.fn().mockReturnValue({
        hashCoincide: true,
        firmaValida: true,
      }),
      firmar: jest.fn().mockReturnValue({
        originalHash: 'hash-doc-1',
        signatureBase64: 'firma-base64',
        algorithm: 'sha256',
        signedAt: new Date('2026-01-01T00:00:00.000Z'),
        certificate: {
          rfc: 'XAXX010101000',
          name: 'Firmante Uno',
          issuer: 'SERVICIO DE ADMINISTRACION TRIBUTARIA',
          serialNumber: '00001000000512345678',
          certificateNumber: '30001000000400002434',
          certificatePem: '-----BEGIN CERTIFICATE-----...',
        },
        // Evidencia de la consulta OCSP al SAT (`OscpService`): forma parte del payload de
        // sellado, así que sin ella la firma se registra pero el sellado nunca sale.
        ocspEvidence: {
          status: 'good',
          verifiedAt: new Date('2026-01-01T00:00:00.000Z'),
          ocspResponse: 'respuesta-ocsp-en-base64',
          ocspUrl: 'https://cfdi.sat.gob.mx/edofiel',
        },
      }),
    };
    sealDocumentUseCase = {
      create: jest.fn().mockResolvedValue({ id: 'seal-1' }),
      findByDocumentId: jest.fn().mockResolvedValue(null),
      persistIntegrityCertificateInfo: jest.fn().mockResolvedValue(undefined),
    };
    sealingJobRepository = { findOne: jest.fn().mockResolvedValue(null) };
    sealingRequestSnapshots = {
      freezeSimpleSignatureRequest: jest.fn().mockResolvedValue(FROZEN_REQUEST),
      discard: jest.fn().mockResolvedValue(undefined),
    };
    // Devuelve un trabajo recién creado con el payload recibido, salvo en las pruebas que lo cambian.
    registerSealingJob = {
      execute: jest.fn().mockImplementation(async (input) => ({
        job: {
          id: 'job-1',
          status: input.blocker
            ? SEALING_JOB_STATUS_ENUM.RECONCILIATION_REQUIRED
            : SEALING_JOB_STATUS_ENUM.PENDING,
          requestObjectKey: input.request?.objectKey ?? null,
        },
        created: true,
      })),
    };
    summaryDocumentService = {
      generateSummaryPdf: jest
        .fn()
        .mockResolvedValue(Buffer.from('hoja-de-firmas')),
    };
    advancedSummaryDocumentService = {
      generateAdvancedSummaryPdf: jest
        .fn()
        .mockResolvedValue(Buffer.from('hoja-de-firmas-avanzada')),
    };
    guestSigningAccessService = {
      findActive: jest.fn().mockResolvedValue(null),
      consume: jest.fn().mockResolvedValue(false),
      revokeOpenForCollaborator: jest.fn().mockResolvedValue(0),
      revokeOpenForDocument: jest.fn().mockResolvedValue(0),
    };
    signingInvitations = {
      issue: jest
        .fn()
        .mockResolvedValue({ url: 'https://app.test/sign/token' }),
    };
    biometricAttemptRepository = createMockRepository();
    finalizeBiometricCredits = {
      onDocumentClosed: jest.fn().mockResolvedValue(0),
    };
    signatureQrService = {
      generateAdvancedSignaturePng: jest
        .fn()
        .mockResolvedValue(Buffer.from('qr-png')),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DocumentService,
        {
          provide: CloseBiometricReservationsUseCase,
          useValue: { execute: jest.fn().mockResolvedValue({ consumed: 0 }) },
        },
        {
          provide: ReminderScheduleService,
          useValue: {
            scheduleAfterInvitation: jest.fn().mockResolvedValue(false),
          },
        },
        DocumentAuthorizationPolicy,
        DocumentReadAccessService,
        { provide: AuthorizationService, useValue: authorizationService },
        CreateDocumentUseCase,
        GetDocumentsUseCase,
        GetDocumentUseCase,
        SignDocumentUseCase,
        RejectDocumentUseCase,
        RequestDocumentVerificationCodeUseCase,
        VerifyDocumentCodeUseCase,
        SubmitDocumentForCancellationUseCase,
        ConfirmDocumentCancellationUseCase,
        GetPublicDocumentUseCase,
        GetPublicSealArtifactUseCase,
        GetPublicAdvancedSignatureUseCase,
        LinkDocumentCollaboratorUseCase,
        UpdateDocumentUseCase,
        DeleteDocumentUseCase,
        SubmitDocumentForAuthorizationUseCase,
        GetDocumentFileUrlUseCase,
        {
          provide: getRepositoryToken(DocumentEntity),
          useValue: documentRepository,
        },
        {
          provide: getRepositoryToken(CollaboratorEntity),
          useValue: collaboratorRepository,
        },
        { provide: MinioService, useValue: minioService },
        { provide: HashService, useValue: hashService },
        { provide: UserService, useValue: userService },
        { provide: PdfSignatureService, useValue: documentSigningService },
        { provide: SignatureService, useValue: signatureService },
        { provide: EmailService, useValue: emailService },
        { provide: AuditService, useValue: auditService },
        { provide: DocumentEventsProducer, useValue: documentEventsProducer },
        {
          provide: FinalizeBiometricSignatureCreditsUseCase,
          useValue: finalizeBiometricCredits,
        },
        { provide: AccountMemberService, useValue: accountMemberService },
        {
          provide: WitnessNotificationService,
          useValue: witnessNotificationService,
        },
        {
          provide: VerificationCodeService,
          useValue: verificationCodeService,
        },
        {
          provide: DocumentTransactionService,
          useValue: documentTransactionService,
        },
        { provide: EfirmaService, useValue: efirmaService },
        { provide: SealDocumentUseCase, useValue: sealDocumentUseCase },
        /**
         * La vista pública sólo LEE el trabajo de sellado: por defecto el documento no tiene. Ya no
         * hay reintento OCSP en la lista de providers: abrir la vista no puede llamar al SAT.
         */
        {
          provide: getRepositoryToken(DocumentSealingJobEntity),
          useValue: sealingJobRepository,
        },
        {
          provide: SealingRequestSnapshotService,
          useValue: sealingRequestSnapshots,
        },
        {
          provide: RegisterDocumentSealingJobUseCase,
          useValue: registerSealingJob,
        },
        {
          provide: SummaryDocumentService,
          useValue: summaryDocumentService,
        },
        {
          provide: AdvancedSummaryDocumentService,
          useValue: advancedSummaryDocumentService,
        },
        { provide: SignatureQrService, useValue: signatureQrService },
        SigningLinkService,
        { provide: SigningInvitationService, useValue: signingInvitations },
        {
          provide: getRepositoryToken(BiometricSignatureAttemptEntity),
          useValue: biometricAttemptRepository,
        },
        {
          provide: GuestSigningAccessService,
          useValue: guestSigningAccessService,
        },
      ],
    }).compile();

    service = module.get<DocumentService>(DocumentService);
    createDocument = module.get(CreateDocumentUseCase);
    getDocuments = module.get(GetDocumentsUseCase);
    getDocument = module.get(GetDocumentUseCase);
    signDocument = module.get(SignDocumentUseCase);
    closeBiometricReservations = module.get(CloseBiometricReservationsUseCase);
    rejectDocument = module.get(RejectDocumentUseCase);
    requestDocumentVerificationCode = module.get(
      RequestDocumentVerificationCodeUseCase,
    );
    verifyDocumentCode = module.get(VerifyDocumentCodeUseCase);
    submitForCancellation = module.get(SubmitDocumentForCancellationUseCase);
    confirmCancellation = module.get(ConfirmDocumentCancellationUseCase);
    getPublicDocument = module.get(GetPublicDocumentUseCase);
    getPublicSealArtifact = module.get(GetPublicSealArtifactUseCase);
    getPublicAdvancedSignature = module.get(GetPublicAdvancedSignatureUseCase);
    linkDocumentCollaborator = module.get(LinkDocumentCollaboratorUseCase);
    updateDocument = module.get(UpdateDocumentUseCase);
    deleteDocument = module.get(DeleteDocumentUseCase);
    submitForAuthorization = module.get(SubmitDocumentForAuthorizationUseCase);
    getDocumentFileUrl = module.get(GetDocumentFileUrlUseCase);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    const file = {
      originalname: 'contrato.pdf',
      mimetype: 'application/pdf',
    } as Express.Multer.File;

    const dto = { signerIds: ['user-1'], witnessIds: [] } as any;

    beforeEach(() => {
      // findOne se usa para dos cosas distintas en create(): el chequeo de nombre
      // duplicado (where.fileName) y, más adelante, getDocumentMinioURL (where.id).
      // Se distinguen por la forma del query en vez de por orden de invocación.
      documentRepository.findOne.mockImplementation(async (options: any) => {
        if (options?.where?.fileName) return null;
        return {
          id: 'doc-1',
          status: DOCUMENT_STATUS_ENUM.CREATED,
          objectKey: 'object-key-1',
        };
      });
      documentRepository.save.mockImplementation(async (data) => ({
        id: 'doc-1',
        ...data,
      }));
      collaboratorRepository.find.mockResolvedValue([
        {
          ...buildSigner(),
          colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
        },
      ]);
    });

    it('crea el documento y sus colaboradores cuando todo es válido', async () => {
      const result = await createDocument.execute(
        'creator-1',
        'account-1',
        dto,
        file,
        '127.0.0.1',
      );

      expect(result.success).toBe(true);
      expect(minioService.uploadObject).toHaveBeenCalled();
      expect(collaboratorRepository.save).toHaveBeenCalled();
      expect(auditService.create).toHaveBeenCalledWith(
        expect.objectContaining({ operation: 'DOCUMENT_CREATED' }),
      );
      expect(documentEventsProducer.emitCreated).toHaveBeenCalled();
      expect(accountMemberService.assertIsActiveMember).toHaveBeenCalledWith(
        'creator-1',
        'account-1',
      );
      expect(documentTransactionService.createInitial).toHaveBeenCalledWith(
        'doc-1',
        'hash123',
      );

      const savedDocumentCall = documentRepository.save.mock.calls[0][0];
      expect(savedDocumentCall.accountId).toBe('account-1');
    });

    it('lanza BadRequestException si el PDF excede el límite de tamaño', async () => {
      const oversizedFile = {
        ...file,
        size: MAX_PDF_FILE_SIZE_BYTES + 1,
      } as Express.Multer.File;

      await expect(
        createDocument.execute(
          'creator-1',
          'account-1',
          dto,
          oversizedFile,
          '127.0.0.1',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(minioService.uploadObject).not.toHaveBeenCalled();
    });

    it('setea totalSigners igual a la cantidad de firmantes seleccionados', async () => {
      const dtoConVariosFirmantes = {
        signerIds: ['user-1', 'user-2', 'user-3'],
        witnessIds: [],
      } as any;

      await createDocument.execute(
        'creator-1',
        'account-1',
        dtoConVariosFirmantes,
        file,
        '127.0.0.1',
      );

      const savedDocumentCall = documentRepository.save.mock.calls[0][0];
      expect(savedDocumentCall.totalSigners).toBe(3);
    });

    it('crea colaboradores WITNESS solo-por-email sin llamar a userService.findOne para ellos', async () => {
      const dtoConWatcherPorEmail = {
        signerIds: ['user-1'],
        witnessEmails: ['invitado@correo.com'],
      } as any;

      await createDocument.execute(
        'creator-1',
        'account-1',
        dtoConWatcherPorEmail,
        file,
        '127.0.0.1',
      );

      expect(userService.findOne).not.toHaveBeenCalledWith(
        'invitado@correo.com',
      );
      const savedCollaborators = collaboratorRepository.save.mock.calls[0][0];
      const watcherByEmail = savedCollaborators.find(
        (c: any) => c.email === 'invitado@correo.com',
      );
      expect(watcherByEmail).toMatchObject({
        colaboratorType: COLABORATOR_TYPE_ENUM.WITNESS,
      });
      expect(watcherByEmail.accountId).toBeUndefined();
    });

    it('rechaza con BadRequestException si falta el header X-Account-Id', async () => {
      await expect(
        createDocument.execute(
          'creator-1',
          undefined as any,
          dto,
          file,
          '127.0.0.1',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(minioService.uploadObject).not.toHaveBeenCalled();
    });

    it('rechaza con ForbiddenException si el creador no pertenece a la cuenta activa', async () => {
      accountMemberService.assertIsActiveMember.mockRejectedValue(
        new ForbiddenException('No perteneces a esta cuenta'),
      );

      await expect(
        createDocument.execute(
          'creator-1',
          'account-ajena',
          dto,
          file,
          '127.0.0.1',
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(minioService.uploadObject).not.toHaveBeenCalled();
    });

    it('rechaza si no se proporciona archivo', async () => {
      await expect(
        createDocument.execute(
          'creator-1',
          'account-1',
          dto,
          undefined as any,
          '127.0.0.1',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rechaza si el mismo usuario está entre firmantes y testigos', async () => {
      const dupDto = { signerIds: ['user-1'], witnessIds: ['user-1'] } as any;

      await expect(
        createDocument.execute(
          'creator-1',
          'account-1',
          dupDto,
          file,
          '127.0.0.1',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(minioService.uploadObject).not.toHaveBeenCalled();
    });

    it('rechaza si el mismo email se repite entre testigos y reviewers', async () => {
      const dupDto = {
        signerIds: ['user-1'],
        witnessEmails: ['x@correo.com'],
        reviewerEmails: ['x@correo.com'],
      } as any;

      await expect(
        createDocument.execute(
          'creator-1',
          'account-1',
          dupDto,
          file,
          '127.0.0.1',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(minioService.uploadObject).not.toHaveBeenCalled();
    });

    it('rechaza si ya existe un documento propio con el mismo nombre en CREATED/PENDING', async () => {
      documentRepository.findOne.mockImplementation(async (options: any) => {
        if (options?.where?.fileName) return { id: 'existing-doc' };
        return null;
      });

      await expect(
        createDocument.execute(
          'creator-1',
          'account-1',
          dto,
          file,
          '127.0.0.1',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(minioService.uploadObject).not.toHaveBeenCalled();
    });
  });

  describe('listado unificado (GET /document)', () => {
    function createMockQueryBuilder(documents: unknown[] = [], total = 0) {
      const qb: any = {};
      [
        'where',
        'andWhere',
        'orWhere',
        'leftJoin',
        'leftJoinAndSelect',
        'orderBy',
        'addOrderBy',
        'skip',
        'take',
      ].forEach((method) => {
        qb[method] = jest.fn().mockReturnValue(qb);
      });
      qb.getManyAndCount = jest.fn().mockResolvedValue([documents, total]);
      return qb;
    }

    /**
     * Ejecuta el `Brackets` que se le pasó a `andWhere` y devuelve las condiciones que registró.
     *
     * Las condiciones agrupadas (el acceso, la búsqueda libre) no llegan al query builder como
     * texto sino como una función que TypeORM invoca más tarde con un builder anidado. Sin
     * desenvolverla, lo único que podría comprobarse es "se llamó a andWhere con algo", que no
     * dice nada sobre QUÉ se filtró.
     */
    function bracketConditions(brackets: any): string[] {
      const recorded: string[] = [];
      const nested: any = {};
      ['where', 'orWhere', 'andWhere'].forEach((method) => {
        nested[method] = jest.fn((sql: string) => {
          recorded.push(sql);
          return nested;
        });
      });
      brackets.whereFactory(nested);
      return recorded;
    }

    /** Todas las condiciones en texto plano que recibió `andWhere`, con o sin `Brackets`. */
    function allConditions(qb: any): string[] {
      return qb.andWhere.mock.calls.flatMap(([condition]: [unknown]) =>
        typeof condition === 'string'
          ? [condition]
          : bracketConditions(condition),
      );
    }

    function personalAccount() {
      accountMemberService.assertIsActiveMember.mockResolvedValue({
        id: 'account-1',
        organizationId: null,
      });
    }

    /**
     * El listado con los filtros indicados; el resto va con los valores por omisión del DTO.
     * Los alcances son los de un administrador (`OWN` + `ORGANIZATION`) salvo que se pidan otros.
     */
    function list(
      filters: Record<string, unknown> = {},
      qb?: any,
      scopes: PERMISSION_SCOPE_ENUM[] = [
        PERMISSION_SCOPE_ENUM.OWN,
        PERMISSION_SCOPE_ENUM.ORGANIZATION,
      ],
    ) {
      const builder = qb ?? createMockQueryBuilder();
      documentRepository.createQueryBuilder.mockReturnValue(builder);
      return getDocuments.execute({
        userId: 'user-1',
        accountId: 'account-1',
        scopes,
        filters: { page: 1, limit: 25, ...filters } as any,
      });
    }

    beforeEach(() => {
      personalAccount();
      // El correo del usuario que consulta lo resuelve el propio caso de uso (antes llegaba por
      // query como `participantEmail`), así que el mock tiene que devolver uno.
      userService.findOne.mockResolvedValue({
        id: 'user-1',
        firstName: 'Ana',
        lastName: 'López',
        email: 'ana@correo.com',
      });
    });

    /**
     * Archivado personal: el listado deja fuera lo que ESTE usuario archivó y nada más.
     *
     * Las dos piezas se prueban juntas porque separadas no dicen nada: el `LEFT JOIN` sin el
     * `WHERE` no excluye, y el `WHERE` sin el `account_id` dentro del `ON` excluiría los documentos
     * que archivó cualquier otro participante.
     */
    it('excluye del listado los documentos archivados por el usuario que consulta', async () => {
      const qb = createMockQueryBuilder();

      await list({}, qb);

      const [, alias, condition, parameters] = qb.leftJoin.mock.calls[0];
      expect(alias).toBe('myPreference');
      expect(condition).toContain('myPreference.documentId = document.id');
      // La cuenta activa va en la condición del JOIN, no en el WHERE: si estuviera abajo, un documento
      // archivado por otro participante también desaparecería de esta lista.
      expect(condition).toContain(
        'myPreference.accountId = :preferenceAccountId',
      );
      expect(parameters).toEqual({ preferenceAccountId: 'account-1' });
      expect(qb.andWhere).toHaveBeenCalledWith(
        'myPreference.archivedAt IS NULL',
      );
    });

    /**
     * `LEFT JOIN` y no `INNER JOIN`: la mayoría de los documentos no tienen preferencia de nadie,
     * y con un INNER el listado se vaciaría entero.
     */
    it('sigue mostrando los documentos sin preferencia de archivado (LEFT JOIN, no INNER)', async () => {
      const qb = createMockQueryBuilder();

      await list({}, qb);

      expect(qb.leftJoin).toHaveBeenCalledTimes(1);
      expect((qb as any).innerJoin).toBeUndefined();
    });

    it('rechaza con BadRequestException si falta el header X-Account-Id', async () => {
      await expect(
        getDocuments.execute({
          userId: 'user-1',
          accountId: undefined as any,
          scopes: [PERMISSION_SCOPE_ENUM.OWN],
          filters: { page: 1, limit: 25 } as any,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(documentRepository.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('rechaza con ForbiddenException si el usuario no pertenece a la cuenta activa', async () => {
      accountMemberService.assertIsActiveMember.mockRejectedValue(
        new ForbiddenException('No perteneces a esta cuenta'),
      );

      await expect(list()).rejects.toThrow(ForbiddenException);
    });

    /**
     * El acceso es lo primero que se aplica y ningún filtro puede ensancharlo. Las tres vías van
     * en un solo grupo `OR`: la cuenta activa, lo que creó el usuario y aquello en lo que
     * participa. La tercera no sobra — un documento que me toca firmar casi siempre pertenece a
     * la cuenta de quien lo mandó, no a la mía (bug corregido en su momento con un caso especial
     * para `participantEmail`, que ahora es parte de la regla).
     */
    it('limita lo visible a la cuenta activa y aquello en lo que participa', async () => {
      const qb = createMockQueryBuilder();

      await list({}, qb);

      const visibility = qb.andWhere.mock.calls
        .map(([condition]: [unknown]) =>
          typeof condition === 'string' ? [] : bracketConditions(condition),
        )
        .find((conditions: string[]) =>
          conditions.some((sql) => sql.includes('document.accountId')),
        );

      expect(visibility).toEqual([
        'document.accountId = :accountId',
        expect.stringContaining('SELECT c.document_id FROM collaborators c'),
      ]);
    });

    /**
     * Bug corregido: "El listado de documentos no se actualiza al cambiar de cuenta activa".
     *
     * La visibilidad tenía una tercera vía, `document.createdBy = :userId`, que no dependía de la
     * cuenta. Con ella, cambiar de contexto no cambiaba la lista: los documentos creados en la
     * cuenta personal seguían saliendo dentro de la organización, y el usuario lo veía como que
     * el listado no se recargaba —cuando sí lo hacía, y el servidor devolvía lo mismo—.
     *
     * Se comprueba sobre el grupo de acceso y no sobre el conjunto de condiciones: `createdBy`
     * SIGUE apareciendo como condición suelta cuando el `view` es `created_by_me`, y ahí es
     * correcto porque filtra dentro de lo ya visible en lugar de ampliarlo.
     */
    it('no deja ver lo creado en otra cuenta: createdBy no es una vía de acceso', async () => {
      const qb = createMockQueryBuilder();

      await list({}, qb);

      const visibility = qb.andWhere.mock.calls
        .map(([condition]: [unknown]) =>
          typeof condition === 'string' ? [] : bracketConditions(condition),
        )
        .find((conditions: string[]) =>
          conditions.some((sql) => sql.includes('document.accountId')),
        );

      expect(visibility).not.toContain('document.createdBy = :userId');
    });

    /**
     * El grupo de acceso con los parámetros de cada condición. `bracketConditions` sólo registra
     * el SQL, y aquí importa también CONTRA QUÉ se compara: la participación tiene que atarse a la
     * cuenta activa, no al usuario.
     */
    function visibilityWithParameters(qb: any): Array<[string, any]> {
      const recorded: Array<[string, any]> = [];
      const nested: any = {};
      ['where', 'orWhere', 'andWhere'].forEach((method) => {
        nested[method] = jest.fn((sql: string, parameters?: unknown) => {
          recorded.push([sql, parameters]);
          return nested;
        });
      });

      const group = qb.andWhere.mock.calls
        .map(([condition]: [unknown]) => condition)
        .find(
          (condition: any) =>
            typeof condition !== 'string' &&
            bracketConditions(condition).some(
              (sql) =>
                sql.includes('document.accountId') ||
                sql.includes('document.organizationId'),
            ),
        );
      group.whereFactory(nested);
      return recorded;
    }

    /**
     * Bug corregido: "Corregir documentos persistentes al cambiar de cuenta activa".
     *
     * La participación se reconocía por USUARIO (`u.id = :userId`): cualquier colaborador enlazado
     * a cualquiera de sus cuentas contaba. Como los colaboradores se anclan a la cuenta PERSONAL,
     * quien se incluía como firmante en sus documentos personales los seguía viendo dentro de cada
     * organización a la que pertenece, y la lista no cambiaba al cambiar de cuenta.
     */
    it('reconoce la participación sólo desde la cuenta activa, no desde cualquier cuenta del usuario', async () => {
      personalAccount();
      const qb = createMockQueryBuilder();

      await list({}, qb);

      const [, [participation, parameters]] = visibilityWithParameters(qb);
      expect(participation).toContain('c.account_id = :accountId');
      expect(participation).not.toContain(':userId');
      expect(parameters).toMatchObject({ accountId: 'account-1' });
    });

    it('desde una organización no muestra los documentos personales en los que el usuario firma', async () => {
      accountMemberService.assertIsActiveMember.mockResolvedValue({
        id: 'account-org-member-1',
        organizationId: 'org-1',
      });
      const qb = createMockQueryBuilder();
      documentRepository.createQueryBuilder.mockReturnValue(qb);

      await getDocuments.execute({
        userId: 'user-1',
        accountId: 'account-org-member-1',
        scopes: [PERMISSION_SCOPE_ENUM.OWN, PERMISSION_SCOPE_ENUM.ORGANIZATION],
        filters: { page: 1, limit: 25 } as any,
      });

      const [[ownership], [participation, parameters]] =
        visibilityWithParameters(qb);
      expect(ownership).toBe('document.organizationId = :organizationId');
      // Se compara contra la membresía de la organización, que nunca es la cuenta a la que se
      // anclan los colaboradores: el documento personal donde firma no entra por aquí.
      expect(parameters).toMatchObject({ accountId: 'account-org-member-1' });
      expect(participation).not.toContain(':userId');
    });

    /**
     * La invitación por correo sin vincular va a anclarse a la cuenta personal en cuanto se
     * vincule; mientras tanto se ve SÓLO ahí. Sin este camino el invitado no vería el documento
     * que tiene que firmar, porque la vinculación ocurre al firmar —nunca antes de ver la lista—.
     */
    it('la invitación por correo todavía sin vincular sólo cuenta desde la cuenta personal', async () => {
      personalAccount();
      const personalQb = createMockQueryBuilder();
      await list({}, personalQb);
      const [, [personalParticipation]] = visibilityWithParameters(personalQb);
      expect(personalParticipation).toContain(
        'c.account_id IS NULL AND LOWER(c.email) = :callerEmail',
      );

      accountMemberService.assertIsActiveMember.mockResolvedValue({
        id: 'account-org-member-1',
        organizationId: 'org-1',
      });
      const orgQb = createMockQueryBuilder();
      await list({}, orgQb);
      const [, [orgParticipation]] = visibilityWithParameters(orgQb);
      expect(orgParticipation).not.toContain(':callerEmail');
    });

    it('usa la organización en lugar de la cuenta cuando la cuenta activa pertenece a una', async () => {
      accountMemberService.assertIsActiveMember.mockResolvedValue({
        id: 'account-org-member-1',
        organizationId: 'org-1',
      });
      const qb = createMockQueryBuilder();

      await list({}, qb);

      expect(allConditions(qb)).toContain(
        'document.organizationId = :organizationId',
      );
      expect(allConditions(qb)).not.toContain(
        'document.accountId = :accountId',
      );
    });

    /**
     * Con sólo `DOCUMENT.READ_OWN`, dentro de la organización se lista lo que el usuario creó en
     * ella, no todo. Antes la lista mostraba todo lo de la organización a cualquier miembro, y al
     * abrir un documento ajeno la Policy le respondía 403.
     */
    it('en una organización, con sólo OWN lista lo que el usuario creó en ella', async () => {
      accountMemberService.assertIsActiveMember.mockResolvedValue({
        id: 'account-org-member-1',
        organizationId: 'org-1',
      });
      const qb = createMockQueryBuilder();

      await list({}, qb, [PERMISSION_SCOPE_ENUM.OWN]);

      const [[ownership, parameters]] = visibilityWithParameters(qb);
      expect(ownership).toBe(
        'document.organizationId = :organizationId AND document.createdBy = :ownerUserId',
      );
      expect(parameters).toEqual({
        organizationId: 'org-1',
        ownerUserId: 'user-1',
      });
    });

    it('en una organización, con ORGANIZATION lista todo lo de ella sin acotar por creador', async () => {
      accountMemberService.assertIsActiveMember.mockResolvedValue({
        id: 'account-org-admin-1',
        organizationId: 'org-1',
      });
      const qb = createMockQueryBuilder();

      await list({}, qb, [PERMISSION_SCOPE_ENUM.ORGANIZATION]);

      const [[ownership, parameters]] = visibilityWithParameters(qb);
      expect(ownership).toBe('document.organizationId = :organizationId');
      expect(parameters).toEqual({ organizationId: 'org-1' });
    });

    it('en la cuenta personal los alcances no cambian lo visible', async () => {
      personalAccount();
      const qb = createMockQueryBuilder();

      await list({}, qb, [PERMISSION_SCOPE_ENUM.OWN]);

      const [[ownership]] = visibilityWithParameters(qb);
      expect(ownership).toBe('document.accountId = :accountId');
    });

    /**
     * El emparejamiento por correo se hace en minúsculas porque `collaborators.email` conserva lo
     * que tecleó quien invitó, mientras que `users.email` está normalizado (bug "las solicitudes
     * FIEL sin 2FA no aparecen en Por firmar"). Ahora además el correo lo resuelve el servidor:
     * ya no llega por query, así que nadie puede pedir la bandeja de otra persona.
     */
    it('resuelve el correo del usuario en el servidor y lo compara en minúsculas', async () => {
      const qb = createMockQueryBuilder();

      await list({}, qb);

      expect(userService.findOne).toHaveBeenCalledWith('user-1');
      const participantClause = allConditions(qb).find((sql) =>
        sql.includes('LOWER(c.email) = :callerEmail'),
      );
      expect(participantClause).toBeDefined();
    });

    describe('view', () => {
      it('por omisión lista lo que espera una acción del usuario', async () => {
        const qb = createMockQueryBuilder();

        await list({}, qb);

        expect(qb.andWhere).toHaveBeenCalledWith(
          'document.status IN (:...awaitingSignatureStatuses)',
          {
            awaitingSignatureStatuses: [
              DOCUMENT_STATUS_ENUM.PENDING_APPROVAL,
              DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
            ],
          },
        );
        const [, params] = qb.andWhere.mock.calls.find(
          ([sql]: [unknown]) =>
            typeof sql === 'string' && sql.includes('c.colaborator_type IN'),
        );
        // "Pendientes de mi firma" es sólo para firmantes: ni el revisor ni el testigo tienen
        // una firma pendiente.
        expect(params.actingTypes).toEqual([COLABORATOR_TYPE_ENUM.SIGNER]);
        expect(params.pendingSigneeStatus).toBe(
          COLLABORATOR_STATUS_ENUM.PENDING,
        );
      });

      it('`created_by_me` lista lo que el usuario mandó a firmar', async () => {
        const qb = createMockQueryBuilder();

        await list({ view: DOCUMENT_VIEW_ENUM.CREATED_BY_ME }, qb);

        expect(qb.andWhere).toHaveBeenCalledWith(
          'document.createdBy = :userId',
          { userId: 'user-1' },
        );
        expect(allConditions(qb)).not.toContain(
          'document.status IN (:...awaitingSignatureStatuses)',
        );
      });

      it('`completed` lista los documentos ya firmados por todos', async () => {
        const qb = createMockQueryBuilder();

        await list({ view: DOCUMENT_VIEW_ENUM.COMPLETED }, qb);

        // Los tres estados con todas las firmas, termine o no la certificación.
        expect(qb.andWhere).toHaveBeenCalledWith(
          'document.status IN (:...fullySignedStatuses)',
          {
            fullySignedStatuses: [
              DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
              DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED,
              DOCUMENT_STATUS_ENUM.COMPLETED,
            ],
          },
        );
      });

      /**
       * `all` es lo que hace posible buscar en toda la bandeja de una vez, que es justo lo que
       * las tres secciones separadas impedían. No agrega ninguna condición: el acceso sigue
       * aplicándose igual.
       */
      it('`all` no recorta nada, pero tampoco levanta el acceso', async () => {
        const qb = createMockQueryBuilder();

        await list({ view: DOCUMENT_VIEW_ENUM.ALL }, qb);

        // Las condiciones sueltas son las que agrega la vista; las agrupadas son el acceso, que
        // se aplica siempre (la cuenta activa y la participación). `createdBy` ya no es una vía
        // de acceso: sólo aparece suelto, como filtro del `view` `created_by_me`.
        const viewConditions = qb.andWhere.mock.calls
          .map(([condition]: [unknown]) => condition)
          .filter((condition: unknown) => typeof condition === 'string');
        expect(viewConditions).not.toContain(
          'document.status IN (:...awaitingSignatureStatuses)',
        );
        expect(viewConditions).not.toContain('document.createdBy = :userId');
        expect(allConditions(qb)).toContain('document.accountId = :accountId');
      });
    });

    describe('filtros', () => {
      it('busca por nombre del documento o por participante con una sola caja', async () => {
        const qb = createMockQueryBuilder();

        await list({ search: 'contrato' }, qb);

        const searchCall = qb.andWhere.mock.calls.find(
          ([, params]: [unknown, any]) => params?.search !== undefined,
        );
        expect(searchCall[1]).toEqual({ search: '%contrato%' });
        const conditions = bracketConditions(searchCall[0]);
        expect(conditions[0]).toBe('document.fileName ILIKE :search');
        expect(conditions[1]).toContain('c.email ILIKE :search');
      });

      it('acepta varios estatus a la vez', async () => {
        const qb = createMockQueryBuilder();

        await list(
          {
            statuses: [
              DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
              DOCUMENT_STATUS_ENUM.COMPLETED,
            ],
          },
          qb,
        );

        expect(qb.andWhere).toHaveBeenCalledWith(
          'document.status IN (:...statuses)',
          {
            statuses: [
              DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
              DOCUMENT_STATUS_ENUM.COMPLETED,
            ],
          },
        );
      });

      it('ignora una lista de estatus vacía en vez de devolver cero resultados', async () => {
        const qb = createMockQueryBuilder();

        await list({ statuses: [] }, qb);

        expect(allConditions(qb)).not.toContain(
          'document.status IN (:...statuses)',
        );
      });

      it('filtra por nombre o correo de un participante', async () => {
        const qb = createMockQueryBuilder();

        await list({ participant: 'isaay' }, qb);

        const [sql, params] = qb.andWhere.mock.calls.find(
          ([, callParams]: [unknown, any]) =>
            callParams?.participant !== undefined,
        );
        expect(sql).toContain('u.email ILIKE :participant');
        expect(params).toEqual({ participant: '%isaay%' });
      });

      /**
       * El comodín lo pone el servidor alrededor de un parámetro preparado: lo que el usuario
       * teclea nunca es sintaxis, así que un `%` suelto busca un `%` y no "todo".
       */
      it('trata los comodines tecleados como texto, no como sintaxis', async () => {
        const qb = createMockQueryBuilder();

        await list({ search: '100%' }, qb);

        const searchCall = qb.andWhere.mock.calls.find(
          ([, params]: [unknown, any]) => params?.search !== undefined,
        );
        expect(searchCall[1]).toEqual({ search: '%100%%' });
      });

      it('filtra por rango de fechas de creación y de firma', async () => {
        const qb = createMockQueryBuilder();

        await list(
          {
            createdFrom: '2026-01-01',
            createdTo: '2026-12-31',
            signedFrom: '2026-02-01',
            signedTo: '2026-11-30',
          },
          qb,
        );

        const conditions = allConditions(qb);
        expect(conditions).toEqual(
          expect.arrayContaining([
            'document.createdAt >= :createdFrom',
            'document.createdAt <= :createdTo',
            'document.signedAt >= :signedFrom',
            'document.signedAt <= :signedTo',
          ]),
        );
      });

      /**
       * Un rango invertido devolvería la lista vacía sin explicar por qué, y quien la mira no
       * podría distinguir "no hay documentos" de "tecleaste las fechas al revés".
       */
      it.each([
        ['creación', { createdFrom: '2026-12-31', createdTo: '2026-01-01' }],
        ['firma', { signedFrom: '2026-12-31', signedTo: '2026-01-01' }],
      ])(
        'rechaza un rango de fechas de %s invertido antes de consultar',
        async (_label, filters) => {
          await expect(list(filters)).rejects.toThrow(BadRequestException);
          expect(documentRepository.createQueryBuilder).not.toHaveBeenCalled();
        },
      );
    });

    describe('ordenamiento y paginación', () => {
      /**
       * El campo de ordenamiento sale de un mapa nuestro y no del texto que mande el cliente: el
       * `ORDER BY` no admite parámetros preparados, así que es la única parte de la consulta
       * donde un valor libre acabaría interpolado en el SQL.
       */
      it.each([
        [DOCUMENT_SORT_FIELD_ENUM.CREATED_AT, 'document.createdAt'],
        [DOCUMENT_SORT_FIELD_ENUM.SIGNED_AT, 'document.signedAt'],
        [DOCUMENT_SORT_FIELD_ENUM.FILE_NAME, 'document.fileName'],
        [DOCUMENT_SORT_FIELD_ENUM.STATUS, 'document.status'],
      ])('ordena por %s usando su columna del mapa', async (sortBy, column) => {
        const qb = createMockQueryBuilder();

        await list({ sortBy, sortDirection: 'ASC' }, qb);

        expect(qb.orderBy).toHaveBeenCalledWith(column, 'ASC');
      });

      /**
       * Sin desempate, dos documentos con el mismo valor ordenado pueden intercambiarse entre
       * páginas: uno se repetiría en la segunda y otro no aparecería nunca.
       */
      it('desempata por id para que la paginación sea estable', async () => {
        const qb = createMockQueryBuilder();

        await list({}, qb);

        expect(qb.addOrderBy).toHaveBeenCalledWith('document.id', 'DESC');
      });

      it('pagina con skip/take y devuelve el resumen de la paginación', async () => {
        const qb = createMockQueryBuilder([], 42);

        const result = await list({ page: 2, limit: 25 }, qb);

        expect(qb.skip).toHaveBeenCalledWith(25);
        expect(qb.take).toHaveBeenCalledWith(25);
        expect(result.pagination).toEqual({
          page: 2,
          limit: 25,
          total: 42,
          totalPages: 2,
        });
      });
    });

    /**
     * Archivar es una decisión de la cuenta activa: el `account_id` va en la condición del JOIN y no en el
     * WHERE, porque abajo un documento archivado por otro participante desaparecería también de
     * esta lista.
     */
    it('excluye los documentos que el propio usuario archivó', async () => {
      const qb = createMockQueryBuilder();

      await list({}, qb);

      const [, alias, condition, params] = qb.leftJoin.mock.calls[0];
      expect(alias).toBe('myPreference');
      expect(condition).toContain('myPreference.documentId = document.id');
      expect(condition).toContain(
        'myPreference.accountId = :preferenceAccountId',
      );
      expect(params).toEqual({ preferenceAccountId: 'account-1' });
      expect(qb.andWhere).toHaveBeenCalledWith(
        'myPreference.archivedAt IS NULL',
      );
    });

    /**
     * Historia "Unificar listado de documentos": sin secciones que lo expliquen, cada fila tiene
     * que decir por qué está en la lista. El valor es personal — depende de quién pregunta — y se
     * resuelve sobre los colaboradores ya cargados, sin una consulta extra por documento.
     */
    describe('participación del usuario en cada fila', () => {
      function documentWith(overrides: Record<string, unknown>) {
        return {
          id: 'doc-1',
          fileName: 'contrato.pdf',
          fileType: 'application/pdf',
          totalPages: 1,
          status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
          createdAt: new Date('2026-03-15T23:55:00.000Z'),
          createdBy: 'otro-usuario',
          collaborators: [],
          requestedBy: { firstName: 'Sara', lastName: 'Ramírez' },
          ...overrides,
        };
      }

      function myPendingSignature() {
        return {
          colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
          status: COLLABORATOR_STATUS_ENUM.PENDING,
          signatureType: null,
          signingOrder: 0,
          account: { userId: 'user-1' },
        };
      }

      it('marca "requiere mi firma" cuando el usuario debe responder y el documento sigue abierto', async () => {
        const qb = createMockQueryBuilder(
          [documentWith({ collaborators: [myPendingSignature()] })],
          1,
        );

        const result = await list({ view: DOCUMENT_VIEW_ENUM.ALL }, qb);

        expect(result.items[0].participation).toBe(
          DOCUMENT_PARTICIPATION_ENUM.REQUIRES_MY_SIGNATURE,
        );
      });

      /**
       * Historia "Renombrar rol Espectador a Testigo": la fila agrupa a los testigos bajo
       * `witnesses` (antes `watchers`), aparte de firmantes y reviewers.
       */
      it('agrupa a los testigos bajo `witnesses`', async () => {
        const qb = createMockQueryBuilder(
          [
            documentWith({
              collaborators: [
                {
                  ...myPendingSignature(),
                  account: {
                    userId: 'user-1',
                    user: { firstName: 'Ana', lastName: 'López' },
                  },
                },
                {
                  colaboratorType: COLABORATOR_TYPE_ENUM.WITNESS,
                  status: COLLABORATOR_STATUS_ENUM.NOTIFIED,
                  signingOrder: null,
                  account: null,
                  firstName: 'Carlos',
                  lastName: 'Solares',
                  email: 'carlos@correo.com',
                },
              ],
            }),
          ],
          1,
        );

        const result = await list({ view: DOCUMENT_VIEW_ENUM.ALL }, qb);

        expect(result.items[0]).toMatchObject({
          signers: ['Ana López'],
          witnesses: ['Carlos Solares'],
          reviewers: [],
        });
        expect(result.items[0]).not.toHaveProperty('watchers');
      });

      /** Ya firmé: el documento sigue en mi lista, pero no me pide nada. */
      it('deja de pedir firma en cuanto el usuario ya respondió', async () => {
        const qb = createMockQueryBuilder(
          [
            documentWith({
              collaborators: [
                {
                  ...myPendingSignature(),
                  status: COLLABORATOR_STATUS_ENUM.SIGNED,
                },
              ],
            }),
          ],
          1,
        );

        const result = await list({ view: DOCUMENT_VIEW_ENUM.ALL }, qb);

        expect(result.items[0].participation).toBe(
          DOCUMENT_PARTICIPATION_ENUM.PARTICIPANT,
        );
      });

      it('marca "creado por mí" cuando el usuario lo mandó a firmar y no le toca nada', async () => {
        const qb = createMockQueryBuilder(
          [documentWith({ createdBy: 'user-1' })],
          1,
        );

        const result = await list({ view: DOCUMENT_VIEW_ENUM.ALL }, qb);

        expect(result.items[0].participation).toBe(
          DOCUMENT_PARTICIPATION_ENUM.CREATED_BY_ME,
        );
      });

      /**
       * Crear un documento y firmarlo uno mismo es corriente. Gana lo que pide una acción: es lo
       * que explica por qué esa fila está pidiendo atención.
       */
      it('la firma pendiente gana sobre "creado por mí" cuando el usuario es las dos cosas', async () => {
        const qb = createMockQueryBuilder(
          [
            documentWith({
              createdBy: 'user-1',
              collaborators: [myPendingSignature()],
            }),
          ],
          1,
        );

        const result = await list({ view: DOCUMENT_VIEW_ENUM.ALL }, qb);

        expect(result.items[0].participation).toBe(
          DOCUMENT_PARTICIPATION_ENUM.REQUIRES_MY_SIGNATURE,
        );
      });

      /** Un firmante invitado por correo todavía no tiene cuenta vinculada y sí tiene tarea. */
      it('reconoce al firmante invitado por correo, sin cuenta vinculada todavía', async () => {
        const qb = createMockQueryBuilder(
          [
            documentWith({
              collaborators: [
                {
                  colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
                  status: COLLABORATOR_STATUS_ENUM.PENDING,
                  signatureType: null,
                  signingOrder: 0,
                  account: null,
                  email: 'Ana@Correo.com',
                },
              ],
            }),
          ],
          1,
        );

        const result = await list({ view: DOCUMENT_VIEW_ENUM.ALL }, qb);

        expect(result.items[0].participation).toBe(
          DOCUMENT_PARTICIPATION_ENUM.REQUIRES_MY_SIGNATURE,
        );
      });
    });

    it('devuelve el identificador fiscal del creador (join a personal_information) junto al nombre en cada documento', async () => {
      const qb = createMockQueryBuilder(
        [
          {
            id: 'doc-1',
            fileName: 'contrato.pdf',
            fileType: 'application/pdf',
            totalPages: 3,
            status: DOCUMENT_STATUS_ENUM.COMPLETED,
            createdAt: new Date('2026-03-15T23:55:00.000Z'),
            collaborators: [],
            requestedBy: {
              firstName: 'Sara',
              lastName: 'Ramírez',
              personalInformation: { taxId: 'SARA850315HN2' },
            },
          },
        ],
        1,
      );

      const result = await list({}, qb);

      expect(qb.leftJoinAndSelect).toHaveBeenCalledWith(
        'requester.personalInformation',
        'requesterPersonalInfo',
      );
      expect(result.items[0]).toEqual(
        expect.objectContaining({
          creator: 'Sara Ramírez',
          creatorTaxId: 'SARA850315HN2',
          // Alias obsoleto durante la transición.
          creatorRfc: 'SARA850315HN2',
        }),
      );
    });

    it('deja `creatorTaxId` (y su alias `creatorRfc`) en null si el creador todavía no registró su RFC, sin romper el listado', async () => {
      const qb = createMockQueryBuilder(
        [
          {
            id: 'doc-1',
            fileName: 'contrato.pdf',
            fileType: 'application/pdf',
            totalPages: 3,
            status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
            createdAt: new Date('2026-03-15T23:55:00.000Z'),
            collaborators: [],
            requestedBy: { firstName: 'Sara', lastName: 'Ramírez' },
          },
        ],
        1,
      );

      const result = await list({}, qb);

      expect(result.items[0]).toEqual(
        expect.objectContaining({ creatorTaxId: null, creatorRfc: null }),
      );
    });

    /**
     * Historia "Mostrar 'Ninguna' en la columna Organización": el listado manda el nombre visible
     * de la organización dueña del documento, o null si no tiene. El "Ninguna" lo pone la tabla.
     */
    it('devuelve el nombre visible de la organización del documento (join a organizations)', async () => {
      const qb = createMockQueryBuilder(
        [
          {
            id: 'doc-1',
            fileName: 'contrato.pdf',
            fileType: 'application/pdf',
            totalPages: 3,
            status: DOCUMENT_STATUS_ENUM.COMPLETED,
            createdAt: new Date('2026-03-15T23:55:00.000Z'),
            collaborators: [],
            requestedBy: { firstName: 'Sara', lastName: 'Ramírez' },
            organizationId: 'org-1',
            organization: {
              id: 'org-1',
              name: 'Acme Corp S.A. de C.V.',
              displayName: 'Acme',
            },
          },
        ],
        1,
      );

      const result = await list({}, qb);

      expect(qb.leftJoinAndSelect).toHaveBeenCalledWith(
        'document.organization',
        'organization',
      );
      expect(result.items[0]).toEqual(
        expect.objectContaining({ organizationName: 'Acme' }),
      );
    });

    it('deja `organizationName` en null en los documentos sin organización (cuenta personal)', async () => {
      const qb = createMockQueryBuilder(
        [
          {
            id: 'doc-1',
            fileName: 'contrato.pdf',
            fileType: 'application/pdf',
            totalPages: 3,
            status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
            createdAt: new Date('2026-03-15T23:55:00.000Z'),
            collaborators: [],
            requestedBy: { firstName: 'Sara', lastName: 'Ramírez' },
            organizationId: null,
            organization: null,
          },
        ],
        1,
      );

      const result = await list({}, qb);

      expect(result.items[0]).toEqual(
        expect.objectContaining({ organizationName: null }),
      );
    });

    /**
     * Historia "Mostrar tipo de firma en las tablas de documentos": el tipo no vive en el
     * documento sino en cada firmante, y el listado lo resuelve para la columna del frontend.
     */
    describe('tipo de firma del documento', () => {
      function listWithSigners(collaborators: unknown[]) {
        const qb = createMockQueryBuilder(
          [
            {
              id: 'doc-1',
              fileName: 'contrato.pdf',
              fileType: 'application/pdf',
              totalPages: 1,
              status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
              createdAt: new Date('2026-03-15T23:55:00.000Z'),
              collaborators,
              requestedBy: { firstName: 'Sara', lastName: 'Ramírez' },
            },
          ],
          1,
        );

        return list({}, qb);
      }

      function signer(signatureType: SIGNATURE_TYPE_ENUM | null) {
        return {
          colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
          signatureType,
          signingOrder: 0,
        };
      }

      it('devuelve el tipo de firma que comparten los firmantes', async () => {
        const result = await listWithSigners([
          signer(SIGNATURE_TYPE_ENUM.FIEL),
          signer(SIGNATURE_TYPE_ENUM.FIEL),
        ]);

        expect(result.items[0]).toEqual(
          expect.objectContaining({ signatureType: SIGNATURE_TYPE_ENUM.FIEL }),
        );
      });

      it('ignora a los colaboradores que no firman', async () => {
        const result = await listWithSigners([
          signer(SIGNATURE_TYPE_ENUM.SIMPLE),
          {
            colaboratorType: COLABORATOR_TYPE_ENUM.WITNESS,
            signatureType: null,
          },
        ]);

        expect(result.items[0]).toEqual(
          expect.objectContaining({
            signatureType: SIGNATURE_TYPE_ENUM.SIMPLE,
          }),
        );
      });

      // Documentos del endpoint antiguo (POST /document), que nunca asignó tipo de firma: null
      // explícito en vez de suponer uno — el frontend muestra un guion.
      it('devuelve null si los firmantes no tienen tipo de firma registrado', async () => {
        const result = await listWithSigners([signer(null)]);

        expect(result.items[0]).toEqual(
          expect.objectContaining({ signatureType: null }),
        );
      });

      it('devuelve null si un documento mezclara tipos de firma', async () => {
        const result = await listWithSigners([
          signer(SIGNATURE_TYPE_ENUM.SIMPLE),
          signer(SIGNATURE_TYPE_ENUM.FIEL),
        ]);

        expect(result.items[0]).toEqual(
          expect.objectContaining({ signatureType: null }),
        );
      });
    });

    /**
     * Historia "Reordenar y ajustar datos en las tablas de documentos": la columna "Fecha de
     * firma" del listado necesita `document.signedAt`, que solo se fija cuando la última firma
     * cierra el flujo. El listado ya filtraba por esa fecha, pero no la devolvía.
     */
    describe('fecha de firma', () => {
      function listWithDocument(overrides: Record<string, unknown>) {
        const qb = createMockQueryBuilder(
          [
            {
              id: 'doc-1',
              fileName: 'contrato.pdf',
              fileType: 'application/pdf',
              totalPages: 1,
              status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
              createdAt: new Date('2026-03-15T23:55:00.000Z'),
              collaborators: [],
              requestedBy: { firstName: 'Sara', lastName: 'Ramírez' },
              ...overrides,
            },
          ],
          1,
        );

        return list({}, qb);
      }

      it('devuelve `signedAt` del documento firmado por todos', async () => {
        const signedAt = new Date('2026-05-10T09:30:00.000Z');

        const result = await listWithDocument({
          status: DOCUMENT_STATUS_ENUM.COMPLETED,
          signedAt,
        });

        expect(result.items[0]).toEqual(expect.objectContaining({ signedAt }));
      });

      it('devuelve `signedAt` en null mientras el flujo de firma sigue abierto', async () => {
        const result = await listWithDocument({ signedAt: null });

        expect(result.items[0]).toEqual(
          expect.objectContaining({ signedAt: null }),
        );
      });

      /** Documentos viejos cuya columna nunca se escribió: null explícito, nunca `undefined`. */
      it('normaliza a null la fecha ausente', async () => {
        const result = await listWithDocument({});

        expect(result.items[0]).toEqual(
          expect.objectContaining({ signedAt: null }),
        );
      });
    });
  });

  describe('sign', () => {
    function mockDocument(overrides: Partial<DocumentEntity> = {}) {
      return {
        id: 'doc-1',
        objectKey: 'object-key-1',
        fileName: 'contrato.pdf',
        status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
        ipAddress: '127.0.0.1',
        signatureCoordinates: null,
        ...overrides,
      } as DocumentEntity;
    }

    it('registra la firma y notifica al siguiente firmante si quedan pendientes', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      const signerA = buildSigner({ userId: 'user-1', signingOrder: 0 });
      const signerB = buildSigner({
        id: 'collaborator-2',
        userId: 'user-2',
        signingOrder: 1,
      });
      collaboratorRepository.find.mockResolvedValue([signerA, signerB]);
      collaboratorRepository.findOne = jest.fn().mockResolvedValue(signerB);

      const result = await signDocument.execute(
        'doc-1',
        'user-1',
        undefined,
        TEST_GEOLOCATION,
      );

      expect(result.success).toBe(true);
      expect(collaboratorRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: COLLABORATOR_STATUS_ENUM.SIGNED,
        }),
      );
      expect(documentEventsProducer.emitSigned).not.toHaveBeenCalled();
      expect(
        documentEventsProducer.emitCollaboratorSigned,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          documentId: 'doc-1',
          collaboratorId: 'collaborator-1',
        }),
      );
      expect(emailService.sendDocumentPendingNotification).toHaveBeenCalled();
      expect(documentRepository.update).toHaveBeenCalledWith('doc-1', {
        completedSignersCount: 1,
      });
      /**
       * Lo que la pantalla de firma necesita para elegir qué decirle al firmante: quedan
       * participantes, así que el documento NO está completo. Va en `data` y no sólo en el
       * `message` porque ese texto existe para mostrarse, no para ramificar.
       */
      expect(result.data).toEqual({ id: 'doc-1', documentCompleted: false });
    });

    /**
     * Historia "Generar código QR para firmas avanzadas": la firma avanzada (e.firma) no produce
     * ninguna imagen —su evidencia es criptográfica— y hasta ahora el espacio reservado para ella
     * quedaba vacío en el documento. Ahora se estampa ahí un código QR que lleva a la constancia
     * de esa firma, cumpliendo la misma función que la rúbrica de una firma simple.
     */
    describe('código QR de la firma avanzada', () => {
      /** Credenciales de e.firma válidas para el mock de EfirmaService. */
      function efirmaInput() {
        const file = (originalname: string) =>
          ({
            originalname,
            size: 1024,
            buffer: Buffer.from('contenido'),
          }) as Express.Multer.File;
        return {
          password: 'clave-correcta',
          keyFile: file('llave.key'),
          cerFile: file('certificado.cer'),
        };
      }

      /** Firmante avanzado con una posición de firma colocada. */
      function buildAdvancedSigner(
        overrides: Partial<CollaboratorEntity> = {},
      ) {
        return buildSigner({
          userId: 'user-1',
          signingOrder: 0,
          signatureType: SIGNATURE_TYPE_ENUM.FIEL,
          simpleSignature: {
            id: 'ss-1',
            signatureCoordinates: [
              {
                signatureId: 'sig-1',
                page: 1,
                xRatio: 0.1,
                yRatio: 0.2,
                widthRatio: 0.2,
                heightRatio: 0.08,
              },
            ],
          },
          ...overrides,
        } as Partial<CollaboratorEntity> & { userId?: string });
      }

      async function signAdvanced() {
        const document = mockDocument();
        documentRepository.findOne.mockResolvedValue(document);
        const signer = buildAdvancedSigner();
        collaboratorRepository.find
          .mockResolvedValueOnce([signer])
          .mockResolvedValueOnce([signer]);

        await signDocument.execute(
          'doc-1',
          'user-1',
          efirmaInput(),
          TEST_GEOLOCATION,
        );
        return { document, signer };
      }

      /**
       * Historia "Redirigir QR de firma avanzada a la vista pública y resaltar al firmante": el
       * código lleva la URL de la verificación pública del documento, con esta firma señalada, y
       * NADA más. Antes llevaba el nombre, el RFC, la IP y la fecha como texto, que quedaban
       * legibles para cualquiera que escaneara una copia impresa.
       */
      it('genera el QR con el enlace a la vista pública, señalando esa firma', async () => {
        const { signer } = await signAdvanced();

        expect(
          signatureQrService.generateAdvancedSignaturePng,
        ).toHaveBeenCalledTimes(1);
        const [data] =
          signatureQrService.generateAdvancedSignaturePng.mock.calls[0];

        expect(data.verificationUrl).toContain('/public/documents/doc-1');
        expect(data.verificationUrl).toContain(`firma=${signer.id}`);
      });

      /**
       * Se afirma la ausencia campo por campo porque reponerlos es un renglón, y este contenido
       * queda impreso dentro de un PDF que ya nadie revisa. La geolocalización sigue en la lista
       * por la historia "Ocultar geolocalización en hojas de firma y vistas públicas".
       */
      it('no manda al QR ningún dato del firmante', async () => {
        await signAdvanced();

        const [data] =
          signatureQrService.generateAdvancedSignaturePng.mock.calls[0];

        expect(Object.keys(data)).toEqual(['verificationUrl']);
        for (const campo of [
          'signerName',
          'rfc',
          'ipAddress',
          'signedAt',
          'geoLocation',
        ]) {
          expect(data).not.toHaveProperty(campo);
        }
      });

      // El QR ocupa el lugar que tenía asignado esa firma, igual que la rúbrica de una simple: es
      // el mismo `mergeSignatureIntoPdf` con las mismas coordenadas.
      it('lo estampa en la ubicación asignada a la firma', async () => {
        await signAdvanced();

        expect(
          documentSigningService.mergeSignatureIntoPdf,
        ).toHaveBeenCalledTimes(1);
        const [, stampedImage] =
          documentSigningService.mergeSignatureIntoPdf.mock.calls[0];
        expect(stampedImage).toEqual(Buffer.from('qr-png'));
      });

      /**
       * Criterio "el QR conserva una proporción cuadrada, sin estiramiento": la caja de firma es
       * apaisada (está pensada para una rúbrica), así que el QR se encaja dentro sin deformarse.
       */
      it('lo estampa sin deformarlo dentro de la caja de firma', async () => {
        await signAdvanced();

        const [, , , , options] =
          documentSigningService.mergeSignatureIntoPdf.mock.calls[0];
        expect(options).toEqual({
          preserveAspectRatio: true,
          /**
           * La caja viene de una posición configurada, así que su tamaño no se renormaliza: se
           * derivó de las dimensiones de la página y es la que el usuario ve dibujada. El QR se
           * encaja DENTRO de ella sin deformarse, que es cosa de `preserveAspectRatio`; las dos
           * opciones resuelven cosas distintas y por eso viajan juntas.
           */
          normalizeSize: false,
        });
      });

      // Criterio: "el QR no se genera ni se muestra mientras la firma avanzada esté pendiente".
      it('no genera QR para una firma avanzada que sigue pendiente', async () => {
        const document = mockDocument();
        documentRepository.findOne.mockResolvedValue(document);
        const signer = buildAdvancedSigner();
        const pendingSigner = buildAdvancedSigner({
          id: 'collaborator-2',
          signingOrder: 1,
        } as Partial<CollaboratorEntity>);
        collaboratorRepository.find
          .mockResolvedValueOnce([signer, pendingSigner])
          .mockResolvedValueOnce([signer, pendingSigner]);
        collaboratorRepository.findOne = jest
          .fn()
          .mockResolvedValue(pendingSigner);

        await signDocument.execute(
          'doc-1',
          'user-1',
          efirmaInput(),
          TEST_GEOLOCATION,
        );

        // Firmó uno de dos: se regenera la vista previa con el avance, así que sí se pide el QR
        // del que ya firmó — pero en ninguna de las dos pasadas el del que sigue pendiente.
        const urls =
          signatureQrService.generateAdvancedSignaturePng.mock.calls.map(
            (call) => (call[0] as { verificationUrl: string }).verificationUrl,
          );
        expect(urls.some((url) => url.includes('collaborator-2'))).toBe(false);
      });

      // La firma simple no debe verse afectada: sigue estampando la rúbrica del firmante y sin
      // pedirle ningún QR al servicio.
      it('no toca el flujo de la firma simple', async () => {
        const document = mockDocument();
        documentRepository.findOne.mockResolvedValue(document);
        const simpleSigner = buildSigner({ userId: 'user-1', signingOrder: 0 });
        collaboratorRepository.find
          .mockResolvedValueOnce([simpleSigner])
          .mockResolvedValueOnce([simpleSigner]);

        await signDocument.execute(
          'doc-1',
          'user-1',
          undefined,
          TEST_GEOLOCATION,
        );

        expect(
          signatureQrService.generateAdvancedSignaturePng,
        ).not.toHaveBeenCalled();
        expect(documentSigningService.mergeSignatureIntoPdf).toHaveBeenCalled();
      });
    });

    /**
     * Historia "Actualizar el previsualizador con el avance de firmas": antes las rúbricas solo
     * se dibujaban sobre el PDF cuando firmaba el ÚLTIMO participante, así que quien abría un
     * documento a medio firmar veía el original limpio. Ahora, tras cada firma que no cierra el
     * documento, se regenera una vista previa con las firmas registradas hasta ese momento.
     */
    describe('vista previa con el avance de firmas', () => {
      /** Firma `user-1` de dos firmantes, dejando a `user-2` pendiente. */
      async function signFirstOfTwo() {
        const document = mockDocument();
        documentRepository.findOne.mockResolvedValue(document);
        const signerA = buildSigner({ userId: 'user-1', signingOrder: 0 });
        const signerB = buildSigner({
          id: 'collaborator-2',
          userId: 'user-2',
          signingOrder: 1,
        });
        collaboratorRepository.find.mockResolvedValue([signerA, signerB]);
        collaboratorRepository.findOne = jest.fn().mockResolvedValue(signerB);

        await signDocument.execute(
          'doc-1',
          'user-1',
          undefined,
          TEST_GEOLOCATION,
        );
        return { document, signerA, signerB };
      }

      function previewUpload() {
        return minioService.uploadPdfAObject.mock.calls.find(
          (call) => call[1] === BUCKET_TYPES_ENUM.PARTIALLY_SIGNED_DOCUMENTS,
        );
      }

      it('con firmantes pendientes, guarda la vista previa en su propio bucket', async () => {
        await signFirstOfTwo();

        const upload = previewUpload();
        expect(upload).toBeDefined();
        expect(upload![0].name).toBe('contrato.pdf');
        expect(upload![3]).toBe('object-key-1');
      });

      // Solo se estampa a quien ya firmó: el firmante pendiente debe seguir con su espacio vacío.
      it('estampa únicamente a los firmantes que ya firmaron', async () => {
        await signFirstOfTwo();

        expect(
          documentSigningService.mergeSignatureIntoPdf,
        ).toHaveBeenCalledTimes(1);
      });

      /**
       * La vista previa se reconstruye desde el ORIGINAL, no encima de la vista previa anterior:
       * estampar de forma incremental acumularía cada pasada y una firma repetida terminaría
       * dibujando dos veces sobre el mismo lugar.
       */
      it('parte siempre del documento original', async () => {
        await signFirstOfTwo();

        expect(minioService.getFileInBytesFormat).toHaveBeenCalledWith(
          'object-key-1',
          BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
        );
        expect(minioService.getFileInBytesFormat).not.toHaveBeenCalledWith(
          'object-key-1',
          BUCKET_TYPES_ENUM.PARTIALLY_SIGNED_DOCUMENTS,
        );
      });

      // Es una copia de conveniencia: la firma ya quedó registrada y no debe perderse porque
      // MinIO falle al guardar una vista previa.
      it('si falla, no rompe la firma que ya se registró', async () => {
        minioService.uploadPdfAObject.mockRejectedValueOnce(
          new Error('MinIO caído'),
        );

        const document = mockDocument();
        documentRepository.findOne.mockResolvedValue(document);
        const signerA = buildSigner({ userId: 'user-1', signingOrder: 0 });
        const signerB = buildSigner({
          id: 'collaborator-2',
          userId: 'user-2',
          signingOrder: 1,
        });
        collaboratorRepository.find.mockResolvedValue([signerA, signerB]);
        collaboratorRepository.findOne = jest.fn().mockResolvedValue(signerB);

        const result = await signDocument.execute(
          'doc-1',
          'user-1',
          undefined,
          TEST_GEOLOCATION,
        );

        expect(result.success).toBe(true);
        expect(collaboratorRepository.save).toHaveBeenCalledWith(
          expect.objectContaining({ status: COLLABORATOR_STATUS_ENUM.SIGNED }),
        );
      });

      // Con el último firmante el documento pasa a SIGNED y lo que se sirve es la versión
      // definitiva: una vista previa ahí quedaría huérfana y desactualizada.
      it('no genera vista previa cuando firma el último participante', async () => {
        const document = mockDocument();
        documentRepository.findOne.mockResolvedValue(document);
        const onlySigner = buildSigner({ userId: 'user-1', signingOrder: 0 });
        collaboratorRepository.find
          .mockResolvedValueOnce([onlySigner])
          .mockResolvedValueOnce([onlySigner]);

        await signDocument.execute(
          'doc-1',
          'user-1',
          undefined,
          TEST_GEOLOCATION,
        );

        expect(previewUpload()).toBeUndefined();
      });
    });

    it('bug corregido: rechaza con BadRequestException si dos peticiones casi simultáneas firman lo mismo (carrera perdida)', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      const onlySigner = buildSigner({ userId: 'user-1', signingOrder: 0 });
      collaboratorRepository.find.mockResolvedValue([onlySigner]);
      collaboratorRepository.update.mockResolvedValue({ affected: 0 });

      await expect(
        signDocument.execute('doc-1', 'user-1', undefined, TEST_GEOLOCATION),
      ).rejects.toThrow(BadRequestException);
      // No debe desperdiciarse ningún trabajo de MinIO/estampado en una carrera perdida.
      expect(minioService.uploadObject).not.toHaveBeenCalled();
      expect(
        documentSigningService.mergeSignatureIntoPdf,
      ).not.toHaveBeenCalled();
    });

    it('finaliza el documento (estampa y notifica a todos) cuando es el último firmante', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      const onlySigner = buildSigner({ userId: 'user-1', signingOrder: 0 });
      collaboratorRepository.find
        .mockResolvedValueOnce([onlySigner]) // signerCollaborators en sign()
        .mockResolvedValueOnce([onlySigner]); // collaboratorRepository.find en sendCompletionEmails

      const result = await signDocument.execute(
        'doc-1',
        'user-1',
        undefined,
        TEST_GEOLOCATION,
      );

      expect(result.success).toBe(true);
      expect(documentSigningService.mergeSignatureIntoPdf).toHaveBeenCalled();
      expect(minioService.uploadPdfAObject).toHaveBeenCalled();
      expect(documentEventsProducer.emitSigned).toHaveBeenCalled();
      expect(emailService.sendDocumentSignedNotification).toHaveBeenCalled();
      expect(document.completedSignersCount).toBe(1);
      // Esta firma era la última que faltaba: el documento quedó completo.
      expect(result.data).toEqual({ id: 'doc-1', documentCompleted: true });
    });

    /**
     * Historia "Corregir notificaciones por correo para testigos": el correo de finalización llega
     * al testigo, una sola vez por dirección, y el creador recibe sólo su propia versión aunque
     * además sea colaborador. Un envío fallido no impide los demás.
     */
    describe('correos de finalización', () => {
      function witness(overrides: Record<string, unknown> = {}) {
        return {
          ...buildSigner({ id: 'witness-1', userId: 'witness-user' }),
          colaboratorType: COLABORATOR_TYPE_ENUM.WITNESS,
          account: null,
          email: 'testigo@correo.com',
          firstName: 'Tere',
          lastName: 'Testigo',
          ...overrides,
        };
      }

      beforeEach(() => {
        documentRepository.findOne.mockResolvedValue({
          id: 'doc-1',
          fileName: 'contrato.pdf',
          objectKey: 'object-key-1',
          createdBy: 'creator-1',
        });
        minioService.getFileInBytesFormat.mockResolvedValue(
          Buffer.from('pdf-final'),
        );
      });

      it('manda el PDF final al testigo', async () => {
        collaboratorRepository.find.mockResolvedValue([
          buildSigner({ userId: 'user-1' }),
          witness(),
        ]);

        await service.sendCompletionEmails('doc-1');

        expect(
          emailService.sendDocumentSignedNotification,
        ).toHaveBeenCalledWith(
          'testigo@correo.com',
          'Tere Testigo',
          'contrato.pdf',
          Buffer.from('pdf-final'),
        );
      });

      it('no repite el correo a una misma dirección ni al creador, que recibe el suyo', async () => {
        collaboratorRepository.find.mockResolvedValue([
          witness(),
          witness({ id: 'witness-2', email: 'Testigo@Correo.com' }),
          witness({ id: 'witness-3', email: 'creador@correo.com' }),
        ]);

        await service.sendCompletionEmails('doc-1');

        expect(
          emailService.sendDocumentSignedNotification,
        ).toHaveBeenCalledTimes(1);
        expect(
          emailService.sendDocumentCompletedToCreatorNotification,
        ).toHaveBeenCalledWith(
          'creador@correo.com',
          'Creador Uno',
          'contrato.pdf',
          [],
          Buffer.from('pdf-final'),
        );
      });

      it('un envío fallido no impide los demás ni lanza', async () => {
        collaboratorRepository.find.mockResolvedValue([
          witness({ id: 'witness-1', email: 'falla@correo.com' }),
          witness({ id: 'witness-2', email: 'testigo@correo.com' }),
        ]);
        emailService.sendDocumentSignedNotification.mockImplementation(
          async (to: string) => {
            if (to === 'falla@correo.com') throw new Error('SendGrid caído');
          },
        );

        await expect(
          service.sendCompletionEmails('doc-1'),
        ).resolves.toBeUndefined();

        expect(
          emailService.sendDocumentSignedNotification,
        ).toHaveBeenCalledWith(
          'testigo@correo.com',
          expect.anything(),
          expect.anything(),
          expect.anything(),
        );
        expect(
          emailService.sendDocumentCompletedToCreatorNotification,
        ).toHaveBeenCalled();
      });
    });

    /**
     * Historia "Persistir y registrar trabajos de sellado al completar la firma": cerrar el
     * documento ya no llama a Seal Service. Congela el payload de firma simple y registra un trabajo
     * persistente en la MISMA transacción que deja el documento en SIGNED.
     */
    describe('registro del trabajo de sellado al cerrar el documento', () => {
      async function signOnlySigner() {
        documentRepository.findOne.mockResolvedValue(mockDocument());
        const onlySigner = buildSigner({ userId: 'user-1', signingOrder: 0 });
        collaboratorRepository.find
          .mockResolvedValueOnce([onlySigner])
          .mockResolvedValueOnce([onlySigner]);

        return signDocument.execute(
          'doc-1',
          'user-1',
          undefined,
          TEST_GEOLOCATION,
        );
      }

      it('registra un trabajo SIMPLE con el payload congelado, dentro de la transacción de cierre', async () => {
        await signOnlySigner();

        expect(
          sealingRequestSnapshots.freezeSimpleSignatureRequest,
        ).toHaveBeenCalledWith(
          expect.objectContaining({ documentId: 'doc-1' }),
        );
        expect(registerSealingJob.execute).toHaveBeenCalledTimes(1);
        expect(registerSealingJob.execute).toHaveBeenCalledWith(
          {
            documentId: 'doc-1',
            sealType: SEALING_TYPE_ENUM.SIMPLE,
            request: FROZEN_REQUEST,
            blocker: null,
          },
          // El manager de la transacción, no el repositorio global.
          expect.objectContaining({ getRepository: expect.any(Function) }),
        );

        const ordenTransaccion =
          documentRepository.manager.transaction.mock.invocationCallOrder[0];
        expect(
          registerSealingJob.execute.mock.invocationCallOrder[0],
        ).toBeGreaterThan(ordenTransaccion);
      });

      it('no llama a Seal Service al cerrar el documento', async () => {
        await signOnlySigner();

        expect(sealDocumentUseCase.create).not.toHaveBeenCalled();
      });

      it('marca sealing_pending_at y deja el documento en CERTIFICATION_PENDING en el mismo save', async () => {
        await signOnlySigner();

        expect(documentRepository.save).toHaveBeenCalledWith(
          expect.objectContaining({
            status: DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
            sealingPendingAt: expect.any(Date),
            signedHash: expect.any(String),
          }),
        );
      });

      /**
       * El snapshot se congela RELEYENDO a los firmantes de la base: la rúbrica del último firmante
       * tiene que estar escrita antes, o la evidencia caería a la firma en vivo del perfil mientras
       * el PDF se estampa con el snapshot.
       */
      it('persiste el snapshot de la rúbrica ANTES de congelar el payload', async () => {
        await signOnlySigner();

        const snapshotUpdate =
          collaboratorRepository.update.mock.calls.findIndex(
            ([, patch]) =>
              (patch as { signatureSnapshotObjectKey?: string })
                ?.signatureSnapshotObjectKey !== undefined,
          );
        expect(snapshotUpdate).toBeGreaterThanOrEqual(0);

        expect(
          collaboratorRepository.update.mock.invocationCallOrder[
            snapshotUpdate
          ],
        ).toBeLessThan(
          sealingRequestSnapshots.freezeSimpleSignatureRequest.mock
            .invocationCallOrder[0],
        );
      });

      it('no registra nada mientras queden firmas pendientes', async () => {
        documentRepository.findOne.mockResolvedValue(mockDocument());
        const signerA = buildSigner({ userId: 'user-1', signingOrder: 0 });
        const signerB = buildSigner({
          id: 'collaborator-2',
          userId: 'user-2',
          signingOrder: 1,
        });
        collaboratorRepository.find.mockResolvedValue([signerA, signerB]);
        collaboratorRepository.findOne = jest.fn().mockResolvedValue(signerB);

        await signDocument.execute(
          'doc-1',
          'user-1',
          undefined,
          TEST_GEOLOCATION,
        );

        expect(
          sealingRequestSnapshots.freezeSimpleSignatureRequest,
        ).not.toHaveBeenCalled();
        expect(registerSealingJob.execute).not.toHaveBeenCalled();
      });

      /**
       * Sin CURP, código consumido o INE ningún reintento puede sellar: el documento se cierra igual
       * y el trabajo nace bloqueado para revisión, en vez de tumbar la firma del último firmante.
       */
      it('con evidencia incompleta, cierra el documento y registra el trabajo bloqueado', async () => {
        sealingRequestSnapshots.freezeSimpleSignatureRequest.mockRejectedValue(
          new IncompleteSimpleSignatureDataException(
            'la CURP',
            'collaborator-1',
          ),
        );

        const result = await signOnlySigner();

        expect(result.success).toBe(true);
        expect(registerSealingJob.execute).toHaveBeenCalledWith(
          expect.objectContaining({
            sealType: SEALING_TYPE_ENUM.SIMPLE,
            request: null,
            blocker: {
              code: 'SIMPLE_EVIDENCE_INCOMPLETE',
              message: expect.stringContaining('collaborator-1'),
            },
          }),
          expect.anything(),
        );
        // Ningún reintento automático lo va a resolver: requiere atención.
        expect(documentRepository.save).toHaveBeenCalledWith(
          expect.objectContaining({
            status: DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED,
          }),
        );
      });

      it('si MinIO no puede guardar el payload, el documento no se cierra', async () => {
        sealingRequestSnapshots.freezeSimpleSignatureRequest.mockRejectedValue(
          new Error('MinIO no disponible'),
        );

        await expect(signOnlySigner()).rejects.toThrow('MinIO no disponible');
        expect(documentRepository.manager.transaction).not.toHaveBeenCalled();
        expect(registerSealingJob.execute).not.toHaveBeenCalled();
        expect(documentEventsProducer.emitSigned).not.toHaveBeenCalled();
      });

      it('si la transacción de cierre falla, borra el payload congelado y no emite el cierre', async () => {
        registerSealingJob.execute.mockRejectedValue(new Error('deadlock'));

        await expect(signOnlySigner()).rejects.toThrow('deadlock');
        expect(sealingRequestSnapshots.discard).toHaveBeenCalledWith(
          FROZEN_REQUEST.objectKey,
        );
        expect(documentEventsProducer.emitSigned).not.toHaveBeenCalled();
      });

      it('si el trabajo ya existía con otro payload, lo conserva y borra el nuevo', async () => {
        registerSealingJob.execute.mockResolvedValue({
          job: {
            id: 'job-existente',
            status: SEALING_JOB_STATUS_ENUM.COMPLETED,
            requestObjectKey: 'doc-1/anterior.json',
          },
          created: false,
        });

        const result = await signOnlySigner();

        expect(result.success).toBe(true);
        expect(sealingRequestSnapshots.discard).toHaveBeenCalledWith(
          FROZEN_REQUEST.objectKey,
        );
        // Un trabajo ya completado no vuelve a marcar el documento como pendiente.
        expect(documentRepository.save).not.toHaveBeenCalledWith(
          expect.objectContaining({ sealingPendingAt: expect.any(Date) }),
        );
      });
    });

    /**
     * Historia "Anexar hoja existente de información de firmas al documento final": al completarse
     * la firma se anexa la hoja YA EXISTENTE (SummaryDocumentService) al documento firmado y esa
     * copia —la definitiva— se guarda en un bucket aparte.
     */
    describe('hoja de información de firmas anexada al documento final', () => {
      async function signLastSigner() {
        const document = mockDocument();
        documentRepository.findOne.mockResolvedValue(document);
        const onlySigner = buildSigner({ userId: 'user-1', signingOrder: 0 });
        collaboratorRepository.find
          .mockResolvedValueOnce([onlySigner])
          .mockResolvedValueOnce([onlySigner]);

        await signDocument.execute(
          'doc-1',
          'user-1',
          undefined,
          TEST_GEOLOCATION,
        );
        return Object.assign(document, { lastSigner: onlySigner });
      }

      /**
       * Lo que hace la fase `UPDATING_EVIDENCE_PDF` del sellado (ver
       * `RefreshSealedDocumentEvidenceService`): anexar la hoja al PDF firmado. Desde la historia
       * "Mostrar la hoja de evidencia solo después del sellado" la hoja ya no se arma al firmar, así
       * que su contenido se prueba aquí, con los firmantes tal como los dejó la firma real.
       */
      async function attachEvidenceSheet(
        document: DocumentEntity,
        signers: CollaboratorEntity[],
      ) {
        jest.clearAllMocks();
        return service.attachSignaturesSheet(
          document,
          signers,
          Buffer.from('pdf'),
          'Firmante Uno',
          null,
        );
      }

      function uploadTo(bucket: BUCKET_TYPES_ENUM) {
        return minioService.uploadPdfAObject.mock.calls.find(
          (call) => call[1] === bucket,
        );
      }

      /**
       * Criterio 1: después de la última firma, el documento disponible contiene las firmas y no
       * incluye una hoja de sellado vacía o pendiente.
       */
      it('al cerrar publica en finalizados el documento firmado, sin hoja de sellado', async () => {
        const document = await signLastSigner();

        expect(
          summaryDocumentService.generateSummaryPdf,
        ).not.toHaveBeenCalled();
        expect(documentSigningService.appendPdfPages).not.toHaveBeenCalled();

        const finalizedUpload = uploadTo(BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS);
        expect(finalizedUpload).toBeDefined();
        expect(finalizedUpload![0].file).toEqual(Buffer.from('pdf'));
        // Misma object key que el resto de las versiones: lo que cambia es el bucket.
        expect(finalizedUpload![3]).toBe(document.objectKey);
      });

      it('la fase de evidencia anexa la hoja al documento firmado y la publica en finalizados', async () => {
        const document = await signLastSigner();
        await attachEvidenceSheet(document, [document.lastSigner]);

        expect(summaryDocumentService.generateSummaryPdf).toHaveBeenCalledTimes(
          1,
        );
        expect(documentSigningService.appendPdfPages).toHaveBeenCalledWith(
          Buffer.from('pdf'), // documento firmado (estampado)
          Buffer.from('hoja-de-firmas'), // hoja existente, sin regenerar
        );

        const finalizedUpload = uploadTo(BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS);
        expect(finalizedUpload).toBeDefined();
        expect(finalizedUpload![0].file).toEqual(
          Buffer.from('pdf-con-hoja-anexada'),
        );
        // Misma object key que el resto de las versiones: lo que cambia es el bucket.
        expect(finalizedUpload![3]).toBe(document.objectKey);
      });

      it('cierra el documento y consume las reservas biométricas en la misma transacción', async () => {
        const document = await signLastSigner();

        expect(documentRepository.manager.transaction).toHaveBeenCalled();
        expect(closeBiometricReservations.execute).toHaveBeenCalledWith(
          {
            documentId: document.id,
            closureReason: DOCUMENT_CLOSURE_REASON_ENUM.DOCUMENT_SIGNED,
          },
          expect.anything(),
        );
        expect(documentRepository.save).toHaveBeenCalledWith(
          expect.objectContaining({
            status: DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
          }),
        );
      });

      it('si el consumo de las reservas falla, el documento no queda firmado', async () => {
        closeBiometricReservations.execute.mockRejectedValueOnce(
          new Error('lote inconsistente'),
        );

        await expect(signLastSigner()).rejects.toThrow(/lote inconsistente/);
        expect(documentEventsProducer.emitSigned).not.toHaveBeenCalled();
      });

      it('el documento firmado sigue guardándose sin la hoja: es el insumo de signedHash', async () => {
        await signLastSigner();

        const signedUpload = uploadTo(BUCKET_TYPES_ENUM.SIGNED_DOCUMENTS);
        expect(signedUpload).toBeDefined();
        expect(signedUpload![0].file).toEqual(Buffer.from('pdf'));
        // El hash se calcula sobre el documento firmado, NO sobre el que lleva la hoja anexada.
        expect(hashService.generateFileHash).toHaveBeenCalledWith(
          Buffer.from('pdf'),
        );
      });

      /**
       * Historia "Crear hoja de evidencia específica para firma avanzada": un documento firmado
       * con e.firma lleva su propia hoja, no la de firma simple.
       */
      describe('firma avanzada (e.firma)', () => {
        async function signAdvancedDocument() {
          const document = mockDocument();
          documentRepository.findOne.mockResolvedValue(document);
          const signer = buildSigner({
            userId: 'user-1',
            signingOrder: 0,
            signatureType: SIGNATURE_TYPE_ENUM.FIEL,
          });
          collaboratorRepository.find
            .mockResolvedValueOnce([signer])
            .mockResolvedValueOnce([signer]);

          const efirmaInput = {
            password: 'clave-correcta',
            keyFile: {
              originalname: 'llave.key',
              buffer: Buffer.from('llave'),
            } as Express.Multer.File,
            cerFile: {
              originalname: 'certificado.cer',
              buffer: Buffer.from('cert'),
            } as Express.Multer.File,
          };
          await signDocument.execute(
            'doc-1',
            'user-1',
            efirmaInput,
            TEST_GEOLOCATION,
          );
          await attachEvidenceSheet(document, [signer]);
          return document;
        }

        it('anexa la hoja de evidencia avanzada y no la de firma simple', async () => {
          await signAdvancedDocument();

          expect(
            advancedSummaryDocumentService.generateAdvancedSummaryPdf,
          ).toHaveBeenCalledTimes(1);
          expect(
            summaryDocumentService.generateSummaryPdf,
          ).not.toHaveBeenCalled();
          expect(documentSigningService.appendPdfPages).toHaveBeenCalledWith(
            Buffer.from('pdf'),
            Buffer.from('hoja-de-firmas-avanzada'),
          );
        });

        it('toma el número de serie del certificado y la firma electrónica de advancedSignature', async () => {
          const document = await signAdvancedDocument();

          const [info, signers] =
            advancedSummaryDocumentService.generateAdvancedSummaryPdf.mock
              .calls[0];
          expect(info).toEqual(
            expect.objectContaining({
              id: 'doc-1',
              hash: document.signedHash,
              totalPages: document.totalPages,
              createdBy: 'creador@correo.com',
            }),
          );
          expect(signers).toEqual([
            expect.objectContaining({
              // El nombre del certificado del SAT gana al del perfil.
              name: 'Firmante Uno',
              certificateSerialNumber: '00001000000512345678',
              electronicSignature: 'firma-base64',
              signedAt: new Date('2026-01-01T00:00:00.000Z'),
            }),
          ]);
        });

        // La hoja avanzada no imprime "Cifrado": es un campo de la hoja simple.
        it('no incluye el campo Cifrado', async () => {
          await signAdvancedDocument();

          const [info] =
            advancedSummaryDocumentService.generateAdvancedSummaryPdf.mock
              .calls[0];
          expect(info).not.toHaveProperty('cipher');
        });
      });

      it('la hoja se genera con el hash firmado, el total de páginas y los datos de cada firmante', async () => {
        const document = await signLastSigner();
        await attachEvidenceSheet(document, [document.lastSigner]);

        const [info, signers] =
          summaryDocumentService.generateSummaryPdf.mock.calls[0];
        expect(info).toEqual(
          expect.objectContaining({
            id: 'doc-1',
            documentName: document.fileName,
            hash: document.signedHash,
            totalPages: document.totalPages,
            createdBy: 'creador@correo.com',
            verificationUrl: expect.stringContaining('/public/documents/doc-1'),
          }),
        );
        // "Cifrado" y el RFC del firmante ya no se imprimen: la plantilla vigente no los
        // contempla (historia "Estructura y diseño de las hojas de firma"). El cifrado sigue
        // viviendo en el Audit Trail, que es su fuente de verdad.
        expect(info).not.toHaveProperty('cipher');
        expect(signers[0]).not.toHaveProperty('rfc');
        // La geolocalización tampoco: se registra al firmar pero dejó de imprimirse (historia
        // "Ocultar geolocalización en hojas de firma y vistas públicas").
        expect(signers[0]).not.toHaveProperty('geoLocation');
        expect(signers).toEqual([
          expect.objectContaining({
            name: 'Firmante Uno',
            ipAddress: '127.0.0.1',
          }),
        ]);
      });

      it('si no se puede publicar la versión firmada, el documento no queda firmado y la firma puede reintentarse', async () => {
        minioService.uploadPdfAObject.mockImplementation(
          async (_file: unknown, bucket: BUCKET_TYPES_ENUM) => {
            if (bucket === BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS) {
              throw new Error('MinIO caído');
            }
          },
        );
        const document = mockDocument();
        documentRepository.findOne.mockResolvedValue(document);
        const onlySigner = buildSigner({ userId: 'user-1', signingOrder: 0 });
        collaboratorRepository.find.mockResolvedValue([onlySigner]);

        await expect(
          signDocument.execute('doc-1', 'user-1', undefined, TEST_GEOLOCATION),
        ).rejects.toThrow(/estampando el documento/i);

        expect(document.status).toBe(DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE);
        expect(documentRepository.manager.transaction).not.toHaveBeenCalled();
      });

      /**
       * Criterio 2: en `CERTIFICATION_PENDING` y `CERTIFICATION_FAILED` se descarga lo publicado al
       * cerrar (el documento firmado sin hoja); en `COMPLETED`, lo que publicó el sellado. Es el
       * mismo objeto de finalizados en los tres casos: lo que cambia es su contenido.
       */
      it.each([
        DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
        DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED,
        DOCUMENT_STATUS_ENUM.COMPLETED,
      ])(
        'en %s el usuario descarga la versión publicada en finalizados, no la del bucket de firmados',
        async (status) => {
          documentRepository.findOne.mockResolvedValue(
            mockDocument({ status }),
          );

          await service.getDocumentMinioURL('doc-1');

          expect(minioService.getFile).toHaveBeenCalledWith(
            'object-key-1',
            BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
          );
        },
      );

      /**
       * Criterio 4: el correo se manda al cerrar, antes del sellado, y adjunta lo que hay en
       * finalizados en ese momento: el documento firmado sin hoja, publicado ANTES del envío.
       */
      it('el correo de finalización adjunta la versión firmada sin hoja, publicada antes del envío', async () => {
        await signLastSigner();

        const publishOrder =
          minioService.uploadPdfAObject.mock.invocationCallOrder[
            minioService.uploadPdfAObject.mock.calls.findIndex(
              (call) => call[1] === BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
            )
          ];
        const readIndex =
          minioService.getFileInBytesFormat.mock.calls.findIndex(
            (call) => call[1] === BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
          );
        expect(readIndex).toBeGreaterThanOrEqual(0);
        expect(
          minioService.getFileInBytesFormat.mock.invocationCallOrder[readIndex],
        ).toBeGreaterThan(publishOrder);
        expect(
          uploadTo(BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS)![0].file,
        ).toEqual(Buffer.from('pdf'));
        expect(documentSigningService.appendPdfPages).not.toHaveBeenCalled();
      });
    });

    it('bug corregido: además de a los participantes, notifica por correo a quien creó el documento con la lista de firmantes, ya que el creador no siempre es también un participante', async () => {
      const document = mockDocument({ createdBy: 'creator-1' });
      documentRepository.findOne.mockResolvedValue(document);
      const onlySigner = buildSigner({ userId: 'user-1', signingOrder: 0 });
      collaboratorRepository.find
        .mockResolvedValueOnce([onlySigner])
        .mockResolvedValueOnce([onlySigner]);

      await signDocument.execute(
        'doc-1',
        'user-1',
        undefined,
        TEST_GEOLOCATION,
      );

      expect(userService.findOne).toHaveBeenCalledWith('creator-1');
      expect(
        emailService.sendDocumentCompletedToCreatorNotification,
      ).toHaveBeenCalledWith(
        'creador@correo.com',
        'Creador Uno',
        document.fileName,
        [collaboratorDisplayName(onlySigner)],
        expect.anything(),
      );
    });

    it('guarda un snapshot inmutable de la firma al firmar (bug: firma en vivo podía cambiar después)', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      const signerA = buildSigner({ userId: 'user-1', signingOrder: 0 });
      const signerB = buildSigner({
        id: 'collaborator-2',
        userId: 'user-2',
        signingOrder: 1,
      });
      collaboratorRepository.find.mockResolvedValue([signerA, signerB]);
      collaboratorRepository.findOne = jest.fn().mockResolvedValue(signerB);

      await signDocument.execute(
        'doc-1',
        'user-1',
        undefined,
        TEST_GEOLOCATION,
      );

      expect(minioService.getFileInBytesFormat).toHaveBeenCalledWith(
        'sig-key',
        expect.anything(),
      );
      expect(minioService.uploadObject).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'signature-snapshot.png' }),
        expect.anything(),
      );
      expect(collaboratorRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ signatureSnapshotObjectKey: 'object-key-1' }),
      );
    });

    it('al finalizar, usa el snapshot ya guardado de un firmante anterior en vez de su firma en vivo (bug crítico corregido)', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      // signerA ya firmó antes (en otro momento) y su snapshot quedó guardado con una clave
      // distinta a la firma "en vivo" (sig-key) — si el usuario desactivó/reemplazó su firma
      // después de firmar, signatureService.findOne ya no reflejaría lo que realmente firmó.
      const signerA = buildSigner({
        userId: 'user-a',
        signingOrder: 0,
        status: COLLABORATOR_STATUS_ENUM.SIGNED,
        signatureSnapshotObjectKey: 'signerA-snapshot-key',
      } as any);
      const signerB = buildSigner({ userId: 'user-b', signingOrder: 1 });
      collaboratorRepository.find
        .mockResolvedValueOnce([signerA, signerB])
        .mockResolvedValueOnce([signerA, signerB]);

      await signDocument.execute(
        'doc-1',
        'user-b',
        undefined,
        TEST_GEOLOCATION,
      );

      // El PDF final debe estampar el snapshot ya guardado de signerA (tomado cuando signerA
      // realmente firmó), no volver a resolver su firma "en vivo" en este momento.
      expect(minioService.getFileInBytesFormat).toHaveBeenCalledWith(
        'signerA-snapshot-key',
        expect.anything(),
      );
    });

    it('sin coordenadas explícitas, estampa en el ancla por defecto del documento (regresión del apilado automático)', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      const onlySigner = buildSigner({ userId: 'user-1', signingOrder: 0 });
      collaboratorRepository.find
        .mockResolvedValueOnce([onlySigner])
        .mockResolvedValueOnce([onlySigner]);

      await signDocument.execute(
        'doc-1',
        'user-1',
        undefined,
        TEST_GEOLOCATION,
      );

      expect(documentSigningService.mergeSignatureIntoPdf).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        { x: 50, y: 200, width: 100, height: 80 },
        undefined,
        // Una rúbrica sigue llenando su caja completa: el encaje sin deformar es solo del QR.
        { preserveAspectRatio: false },
      );
    });

    it('mezcla coordenadas explícitas y apiladas automáticamente sin colisionar (Fase 4)', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      const explicitCoords = { x: 10, y: 10, width: 50, height: 50 };
      const signerA = buildSigner({
        userId: 'user-a',
        signingOrder: 0,
        status: COLLABORATOR_STATUS_ENUM.SIGNED,
        // Shape legacy (pre-migración ArraySignatureCoordinates, ver historia "Ubicación de
        // firmas por usuario") — sin xRatio, así que finalizeSignedDocument lo trata tal cual,
        // en píxeles absolutos, sin conversión de ratios.
        simpleSignature: { id: 'ss-1', signatureCoordinates: [explicitCoords] },
      } as any);
      const signerB = buildSigner({ userId: 'user-b', signingOrder: 1 });
      collaboratorRepository.find
        .mockResolvedValueOnce([signerA, signerB])
        .mockResolvedValueOnce([signerA, signerB]);

      await signDocument.execute(
        'doc-1',
        'user-b',
        undefined,
        TEST_GEOLOCATION,
      );

      const calls = documentSigningService.mergeSignatureIntoPdf.mock.calls;
      expect(calls[0][2]).toEqual(explicitCoords);
      expect(calls[1][2]).toEqual({ x: 50, y: 200, width: 100, height: 80 });
    });

    it('historia "Ubicación de firmas por usuario": estampa cada posición del arreglo en su página correspondiente', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      const onlySigner = buildSigner({
        userId: 'user-1',
        signingOrder: 0,
        simpleSignature: {
          id: 'ss-1',
          signatureCoordinates: [
            {
              signatureId: 'sig-1',
              page: 1,
              xRatio: 0.1,
              yRatio: 0.2,
              widthRatio: 0.2,
              heightRatio: 0.08,
            },
            {
              signatureId: 'sig-2',
              page: 3,
              xRatio: 0.5,
              yRatio: 0.5,
              widthRatio: 0.2,
              heightRatio: 0.08,
            },
          ],
        },
      } as any);
      collaboratorRepository.find
        .mockResolvedValueOnce([onlySigner])
        .mockResolvedValueOnce([onlySigner]);

      await signDocument.execute(
        'doc-1',
        'user-1',
        undefined,
        TEST_GEOLOCATION,
      );

      expect(documentSigningService.resolveRatioPosition).toHaveBeenCalledTimes(
        2,
      );
      const mergeCalls =
        documentSigningService.mergeSignatureIntoPdf.mock.calls;
      expect(mergeCalls).toHaveLength(2);
      expect(mergeCalls[0][3]).toBe(0); // page 1 → pageIndex 0
      expect(mergeCalls[1][3]).toBe(2); // page 3 → pageIndex 2
    });

    it('historia "Eliminar nombre al estampar firma simple": el estampado es solo la imagen — ninguna otra operación de dibujo sobre el PDF', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      const onlySigner = buildSigner({ userId: 'user-1', signingOrder: 0 });
      collaboratorRepository.find
        .mockResolvedValueOnce([onlySigner])
        .mockResolvedValueOnce([onlySigner]);

      await signDocument.execute(
        'doc-1',
        'user-1',
        undefined,
        TEST_GEOLOCATION,
      );

      // Se afirma sobre TODAS las operaciones del servicio de firmado, no sobre la ausencia de
      // una en particular: así, si alguien reintroduce un estampado de texto (el nombre u otro
      // dato) con cualquier nombre de método, este test lo detecta. Aunque este firmante completa
      // el documento, tampoco se espera `appendPdfPages`: la hoja de evidencia ya no se anexa al
      // cerrar, sino cuando el sellado genera las constancias (historia "Mostrar la hoja de
      // evidencia solo después del sellado").
      const invokedOperations = Object.entries(documentSigningService)
        .filter(([, mock]) => mock.mock.calls.length > 0)
        .map(([name]) => name)
        .sort();
      expect(invokedOperations).toEqual(['mergeSignatureIntoPdf']);
      expect(
        documentSigningService.mergeSignatureIntoPdf,
      ).toHaveBeenCalledTimes(1);
    });

    it('historia "Ubicación de firmas por usuario": con signatures vacío, firma sin estampar nada visualmente', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      const onlySigner = buildSigner({
        userId: 'user-1',
        signingOrder: 0,
        simpleSignature: { id: 'ss-1', signatureCoordinates: [] },
      } as any);
      collaboratorRepository.find
        .mockResolvedValueOnce([onlySigner])
        .mockResolvedValueOnce([onlySigner]);

      const result = await signDocument.execute(
        'doc-1',
        'user-1',
        undefined,
        TEST_GEOLOCATION,
      );

      expect(result.success).toBe(true);
      expect(
        documentSigningService.mergeSignatureIntoPdf,
      ).not.toHaveBeenCalled();
      // Sigue subiendo el PDF (sin cambios visuales) y marcando el documento como firmado.
      expect(minioService.uploadPdfAObject).toHaveBeenCalled();
      expect(document.status).toBe(DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING);
    });

    it('rechaza si el documento no está en estatus PENDING', async () => {
      documentRepository.findOne.mockResolvedValue(
        mockDocument({ status: DOCUMENT_STATUS_ENUM.CREATED }),
      );

      await expect(
        signDocument.execute('doc-1', 'user-1', undefined, TEST_GEOLOCATION),
      ).rejects.toThrow(BadRequestException);
    });

    it('rechaza si el usuario no es firmante del documento', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'otro-usuario' }),
      ]);

      await expect(
        signDocument.execute('doc-1', 'user-1', undefined, TEST_GEOLOCATION),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rechaza si el firmante ya respondió antes', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({
          userId: 'user-1',
          status: COLLABORATOR_STATUS_ENUM.SIGNED,
        }),
      ]);

      await expect(
        signDocument.execute('doc-1', 'user-1', undefined, TEST_GEOLOCATION),
      ).rejects.toThrow(BadRequestException);
    });

    it('rechaza si aún no es el turno del firmante', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ id: 'p-0', userId: 'user-0', signingOrder: 0 }),
        buildSigner({ id: 'p-1', userId: 'user-1', signingOrder: 1 }),
      ]);

      await expect(
        signDocument.execute('doc-1', 'user-1', undefined, TEST_GEOLOCATION),
      ).rejects.toThrow(ForbiddenException);
    });

    /**
     * La firma Simple se decide con una sola variable. Antes se cruzaban `signatureId`, la fila
     * de `signatures` y sus dos object keys, lo que dejaba pasar a un usuario con la rúbrica
     * subida pero con la verificación de identidad rechazada.
     */
    describe.each([
      SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_REQUIRED,
      SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_PENDING,
      SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_IN_PROGRESS,
      SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_IN_REVIEW,
      SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_RETRY_REQUIRED,
      SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_FAILED,
      SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_MAX_ATTEMPTS_EXCEEDED,
      SIGNING_CREDENTIAL_STATUS_ENUM.SIGNATURE_PENDING,
    ])('credencial en %s', (signingCredentialStatus) => {
      it('no deja firmar con firma Simple', async () => {
        documentRepository.findOne.mockResolvedValue(mockDocument());
        collaboratorRepository.find.mockResolvedValue([
          buildSigner({ userId: 'user-1', signingCredentialStatus }),
        ]);

        await expect(
          signDocument.execute('doc-1', 'user-1', undefined, TEST_GEOLOCATION),
        ).rejects.toThrow(
          'Es necesario configurar tu identidad y firma para poder firmar con firma Simple.',
        );
      });

      /**
       * El rechazo se comprueba antes del claim atómico: si se hiciera después, el colaborador
       * quedaría marcado como SIGNED sin firma detrás y sin poder reintentar.
       */
      it('no reclama el turno ni toca el documento', async () => {
        documentRepository.findOne.mockResolvedValue(mockDocument());
        collaboratorRepository.find.mockResolvedValue([
          buildSigner({ userId: 'user-1', signingCredentialStatus }),
        ]);

        await expect(
          signDocument.execute('doc-1', 'user-1', undefined, TEST_GEOLOCATION),
        ).rejects.toThrow(BadRequestException);
        expect(collaboratorRepository.update).not.toHaveBeenCalled();
      });
    });

    /**
     * Firmar con e.firma acredita la identidad con el certificado del SAT, así que no depende de
     * la credencial de firma Simple: exigirla dejaría sin firmar a quien tiene su e.firma al día
     * pero nunca pasó por Didit.
     */
    it('la firma avanzada no exige la credencial de firma Simple', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({
          userId: 'user-1',
          signatureType: SIGNATURE_TYPE_ENUM.FIEL,
          signingCredentialStatus:
            SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_REQUIRED,
        } as never),
      ]);

      const result = await signDocument.execute(
        'doc-1',
        'user-1',
        {
          password: 'clave-correcta',
          keyFile: {
            originalname: 'llave.key',
            buffer: Buffer.from('llave'),
          } as Express.Multer.File,
          cerFile: {
            originalname: 'certificado.cer',
            buffer: Buffer.from('cert'),
          } as Express.Multer.File,
        },
        TEST_GEOLOCATION,
      );

      expect(result.success).toBe(true);
    });

    it('rechaza si el documento requiere verificación y el firmante no ha validado su código (Fase 7)', async () => {
      documentRepository.findOne.mockResolvedValue(
        mockDocument({ requiresVerification: true } as any),
      );
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'user-1' }),
      ]);
      verificationCodeService.hasConsumedCode.mockResolvedValue(false);

      await expect(
        signDocument.execute('doc-1', 'user-1', undefined, TEST_GEOLOCATION),
      ).rejects.toThrow(BadRequestException);
      expect(verificationCodeService.hasConsumedCode).toHaveBeenCalledWith(
        'doc-1',
        'collaborator-1',
        'sign_document',
      );
    });

    it('permite firmar si el documento requiere verificación y el firmante ya validó su código', async () => {
      documentRepository.findOne.mockResolvedValue(
        mockDocument({ requiresVerification: true } as any),
      );
      const signerA = buildSigner({ userId: 'user-1', signingOrder: 0 });
      const signerB = buildSigner({
        id: 'collaborator-2',
        userId: 'user-2',
        signingOrder: 1,
      });
      collaboratorRepository.find.mockResolvedValue([signerA, signerB]);
      collaboratorRepository.findOne = jest.fn().mockResolvedValue(signerB);
      verificationCodeService.hasConsumedCode.mockResolvedValue(true);

      const result = await signDocument.execute(
        'doc-1',
        'user-1',
        undefined,
        TEST_GEOLOCATION,
      );

      expect(result.success).toBe(true);
    });

    it('Caso A ("Notificación por Email para Firma Simple y Vinculación de Cuenta"): si el usuario autenticado no aparece como firmante todavía, se vincula por email y firma en la misma petición', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      userService.findOne.mockResolvedValue({
        id: 'user-1',
        email: 'maria@correo.com',
      });

      const linkedSigner = buildSigner({
        id: 'collaborator-1',
        userId: 'user-1',
        signingOrder: 0,
      });

      collaboratorRepository.find
        .mockResolvedValueOnce([]) // primer find en sign(): nadie coincide por accountId todavía
        .mockResolvedValueOnce([linkedSigner]); // segundo find, tras vincular por email
      collaboratorRepository.findOne.mockResolvedValue({
        id: 'collaborator-1',
        email: 'maria@correo.com',
        accountId: null,
      });

      const result = await signDocument.execute(
        'doc-1',
        'user-1',
        undefined,
        TEST_GEOLOCATION,
      );

      expect(result.success).toBe(true);
      expect(collaboratorRepository.update).toHaveBeenCalledWith(
        {
          id: 'collaborator-1',
          accountId: IsNull(),
          status: COLLABORATOR_STATUS_ENUM.PENDING,
        },
        { accountId: 'account-of-user-1' },
      );
    });

    it('con isSequential=false, un firmante que no es el primero en signingOrder puede firmar directamente (sin esperar turno)', async () => {
      const document = mockDocument({ isSequential: false } as any);
      documentRepository.findOne.mockResolvedValue(document);
      const signerA = buildSigner({ userId: 'user-a', signingOrder: 0 }); // sigue PENDING
      const signerB = buildSigner({
        id: 'collaborator-2',
        userId: 'user-b',
        signingOrder: 1,
      });
      collaboratorRepository.find.mockResolvedValue([signerA, signerB]);

      const result = await signDocument.execute(
        'doc-1',
        'user-b',
        undefined,
        TEST_GEOLOCATION,
      );

      expect(result.success).toBe(true);
    });

    describe('firma electrónica avanzada (FIEL)', () => {
      function buildFielSigner(
        overrides: Partial<CollaboratorEntity> & { userId?: string } = {},
      ) {
        return buildSigner({
          signatureType: SIGNATURE_TYPE_ENUM.FIEL,
          ...overrides,
        } as any);
      }

      function buildFile(
        overrides: Partial<Express.Multer.File> = {},
      ): Express.Multer.File {
        return {
          originalname: 'archivo.key',
          size: 1024,
          buffer: Buffer.from('contenido'),
          ...overrides,
        } as Express.Multer.File;
      }

      it('valida con EfirmaService y guarda el resultado no sensible en advancedSignature (sin estampar imagen)', async () => {
        const document = mockDocument();
        documentRepository.findOne.mockResolvedValue(document);
        const signerA = buildFielSigner({ userId: 'user-1', signingOrder: 0 });
        collaboratorRepository.find.mockResolvedValue([signerA]);

        const keyFile = buildFile({ originalname: 'llave.KEY' });
        const cerFile = buildFile({
          originalname: 'certificado.cer',
          buffer: Buffer.from('cert'),
        });

        const result = await signDocument.execute(
          'doc-1',
          'user-1',
          {
            password: 'clave-correcta',
            keyFile,
            cerFile,
          },
          TEST_GEOLOCATION,
        );

        expect(result.success).toBe(true);
        expect(efirmaService.firmar).toHaveBeenCalledWith(
          Buffer.from('pdf'), // documentBuffer mockeado por minioService.getFileInBytesFormat
          cerFile.buffer,
          keyFile.buffer,
          'clave-correcta',
        );
        // Es el último firmante: su evidencia se guarda dentro de la transacción de cierre, cuyo
        // manager simulado devuelve este mismo repositorio para cualquier entidad.
        expect(documentRepository.save).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 'collaborator-1',
            advancedSignature: expect.objectContaining({
              signatureBase64: 'firma-base64',
            }),
          }),
        );
        // Nunca la llave privada ni la contraseña.
        expect(
          JSON.stringify(documentRepository.save.mock.calls),
        ).not.toContain('clave-correcta');
        // No usa ninguna imagen de rúbrica: la firma FIEL no tiene snapshot. Desde la historia
        // "Generar código QR para firmas avanzadas" sí se estampa algo en su lugar —el código QR
        // de la firma— pero nunca una firma tomada del perfil del usuario.
        expect(signatureService.findOne).not.toHaveBeenCalled();
        expect(minioService.getFileInBytesFormat).not.toHaveBeenCalledWith(
          expect.anything(),
          BUCKET_TYPES_ENUM.SIGNATURE_IMAGES,
        );
      });

      /**
       * Historia "Persistir y registrar trabajos de sellado al completar la firma": la firma
       * avanzada ya no se sella durante la petición. Se registra un trabajo `ADVANCED` que empieza
       * por completar el OCSP; su payload se congela después, en el worker.
       */
      describe('registro del trabajo de sellado avanzado', () => {
        function signWithEfirma(userId: string) {
          return signDocument.execute(
            'doc-1',
            userId,
            {
              password: 'clave-correcta',
              keyFile: buildFile({ originalname: 'llave.key' }),
              cerFile: buildFile({ originalname: 'certificado.cer' }),
            },
            TEST_GEOLOCATION,
          );
        }

        it('al completarse el documento registra un trabajo ADVANCED sin payload y no llama a Seal Service', async () => {
          documentRepository.findOne.mockResolvedValue(mockDocument());
          const onlySigner = buildFielSigner({
            userId: 'user-1',
            signingOrder: 0,
          });
          collaboratorRepository.find.mockResolvedValue([onlySigner]);

          await signWithEfirma('user-1');

          expect(registerSealingJob.execute).toHaveBeenCalledTimes(1);
          expect(registerSealingJob.execute).toHaveBeenCalledWith(
            {
              documentId: 'doc-1',
              sealType: SEALING_TYPE_ENUM.ADVANCED,
              request: null,
              blocker: null,
            },
            expect.objectContaining({ getRepository: expect.any(Function) }),
          );
          expect(
            sealingRequestSnapshots.freezeSimpleSignatureRequest,
          ).not.toHaveBeenCalled();
          expect(sealDocumentUseCase.create).not.toHaveBeenCalled();
        });

        /**
         * El worker relee la firma del último firmante de la base. Por eso se guarda en la misma
         * transacción que registra el trabajo, y ANTES de registrarlo.
         */
        it('guarda la firma avanzada del último firmante en la misma transacción, antes del trabajo', async () => {
          documentRepository.findOne.mockResolvedValue(mockDocument());
          const signerA = buildFielSigner({
            id: 'p-a',
            userId: 'user-a',
            signingOrder: 0,
            status: COLLABORATOR_STATUS_ENUM.SIGNED,
          });
          const signerB = buildFielSigner({
            id: 'p-b',
            userId: 'user-b',
            signingOrder: 1,
          });
          collaboratorRepository.find.mockResolvedValue([signerA, signerB]);

          await signWithEfirma('user-b');

          const evidenceSave = documentRepository.save.mock.calls.findIndex(
            ([entity]) =>
              (entity as { id?: string; advancedSignature?: unknown }).id ===
                'p-b' &&
              (entity as { advancedSignature?: unknown }).advancedSignature,
          );
          expect(evidenceSave).toBeGreaterThanOrEqual(0);
          expect(
            documentRepository.save.mock.invocationCallOrder[evidenceSave],
          ).toBeLessThan(
            registerSealingJob.execute.mock.invocationCallOrder[0],
          );
          expect(
            documentRepository.manager.transaction.mock.invocationCallOrder[0],
          ).toBeLessThan(
            documentRepository.save.mock.invocationCallOrder[evidenceSave],
          );
          // Ya no hay un segundo guardado del firmante fuera de la transacción.
          expect(collaboratorRepository.save).not.toHaveBeenCalledWith(
            expect.objectContaining({ id: 'p-b' }),
          );
        });

        it('no registra nada mientras queden firmantes pendientes', async () => {
          documentRepository.findOne.mockResolvedValue(mockDocument());
          const signerA = buildFielSigner({
            id: 'p-a',
            userId: 'user-a',
            signingOrder: 0,
          });
          const signerB = buildFielSigner({
            id: 'p-b',
            userId: 'user-b',
            signingOrder: 1,
          });
          collaboratorRepository.find.mockResolvedValue([signerA, signerB]);

          await signWithEfirma('user-a');

          expect(registerSealingJob.execute).not.toHaveBeenCalled();
          expect(sealDocumentUseCase.create).not.toHaveBeenCalled();
        });

        it('si la transacción de cierre falla, propaga el error y no emite el cierre', async () => {
          registerSealingJob.execute.mockRejectedValue(new Error('deadlock'));
          documentRepository.findOne.mockResolvedValue(mockDocument());
          const onlySigner = buildFielSigner({
            userId: 'user-1',
            signingOrder: 0,
          });
          collaboratorRepository.find.mockResolvedValue([onlySigner]);

          await expect(signWithEfirma('user-1')).rejects.toThrow('deadlock');
          expect(documentEventsProducer.emitSigned).not.toHaveBeenCalled();
        });
      });

      it.each([
        ['keyFile', undefined, 'Falta el archivo de la llave privada (.key)'],
        ['cerFile', undefined, 'Falta el archivo del certificado (.cer)'],
      ])(
        'rechaza sin llamar a EfirmaService cuando falta %s',
        async (field, _value, expectedMessage) => {
          const document = mockDocument();
          documentRepository.findOne.mockResolvedValue(document);
          const signerA = buildFielSigner({
            userId: 'user-1',
            signingOrder: 0,
          });
          collaboratorRepository.find.mockResolvedValue([signerA]);

          const input: any = {
            password: 'clave',
            keyFile: buildFile(),
            cerFile: buildFile({ originalname: 'cert.cer' }),
          };
          delete input[field];

          await expect(
            signDocument.execute('doc-1', 'user-1', input, TEST_GEOLOCATION),
          ).rejects.toThrow(expectedMessage);
          expect(efirmaService.firmar).not.toHaveBeenCalled();
          // El claim atómico (que marca SIGNED) tampoco debe haber corrido.
          expect(collaboratorRepository.update).not.toHaveBeenCalled();
        },
      );

      it('rechaza sin llamar a EfirmaService cuando falta la contraseña', async () => {
        const document = mockDocument();
        documentRepository.findOne.mockResolvedValue(document);
        const signerA = buildFielSigner({ userId: 'user-1', signingOrder: 0 });
        collaboratorRepository.find.mockResolvedValue([signerA]);

        await expect(
          signDocument.execute(
            'doc-1',
            'user-1',
            {
              keyFile: buildFile(),
              cerFile: buildFile({ originalname: 'cert.cer' }),
            },
            TEST_GEOLOCATION,
          ),
        ).rejects.toThrow('Falta la contraseña de la llave privada');
        expect(efirmaService.firmar).not.toHaveBeenCalled();
      });

      it.each([
        ['keyFile', { originalname: 'llave.txt' }, '.key'],
        ['cerFile', { originalname: 'certificado.pdf' }, '.cer'],
      ])(
        'rechaza cuando %s tiene una extensión inválida',
        async (field, override, expectedExtension) => {
          const document = mockDocument();
          documentRepository.findOne.mockResolvedValue(document);
          const signerA = buildFielSigner({
            userId: 'user-1',
            signingOrder: 0,
          });
          collaboratorRepository.find.mockResolvedValue([signerA]);

          const input: any = {
            password: 'clave',
            keyFile: buildFile(),
            cerFile: buildFile({ originalname: 'cert.cer' }),
          };
          input[field] = buildFile(override);

          await expect(
            signDocument.execute('doc-1', 'user-1', input, TEST_GEOLOCATION),
          ).rejects.toThrow(expectedExtension);
          expect(efirmaService.firmar).not.toHaveBeenCalled();
        },
      );

      it('rechaza cuando el archivo .key excede el tamaño máximo permitido', async () => {
        const document = mockDocument();
        documentRepository.findOne.mockResolvedValue(document);
        const signerA = buildFielSigner({ userId: 'user-1', signingOrder: 0 });
        collaboratorRepository.find.mockResolvedValue([signerA]);

        await expect(
          signDocument.execute(
            'doc-1',
            'user-1',
            {
              password: 'clave',
              keyFile: buildFile({ size: 10 * 1024 * 1024 }),
              cerFile: buildFile({ originalname: 'cert.cer' }),
            },
            TEST_GEOLOCATION,
          ),
        ).rejects.toThrow('excede el tamaño máximo permitido');
        expect(efirmaService.firmar).not.toHaveBeenCalled();
      });

      it('propaga el error de EfirmaService (ej. contraseña incorrecta) sin marcar al colaborador como firmado', async () => {
        const document = mockDocument();
        documentRepository.findOne.mockResolvedValue(document);
        const signerA = buildFielSigner({ userId: 'user-1', signingOrder: 0 });
        collaboratorRepository.find.mockResolvedValue([signerA]);
        efirmaService.firmar.mockImplementation(() => {
          throw new UnprocessableEntityException(
            'No fue posible descifrar la llave privada (.key). verifica la constraseña.',
          );
        });

        await expect(
          signDocument.execute(
            'doc-1',
            'user-1',
            {
              password: 'clave-incorrecta',
              keyFile: buildFile(),
              cerFile: buildFile({ originalname: 'cert.cer' }),
            },
            TEST_GEOLOCATION,
          ),
        ).rejects.toThrow('verifica la constraseña');
        // La validación corre ANTES del claim atómico: nunca debe quedar marcado SIGNED.
        expect(collaboratorRepository.update).not.toHaveBeenCalled();
        expect(collaboratorRepository.save).not.toHaveBeenCalled();
      });
    });

    it('captura y persiste la geolocalización declarada por el dispositivo del firmante', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      const signerA = buildSigner({ userId: 'user-1', signingOrder: 0 });
      const signerB = buildSigner({
        id: 'collaborator-2',
        userId: 'user-2',
        signingOrder: 1,
      });
      collaboratorRepository.find.mockResolvedValue([signerA, signerB]);

      const geolocation = {
        latitude: 19.4326,
        longitude: -99.1332,
        accuracy: 15,
      };

      await signDocument.execute('doc-1', 'user-1', undefined, geolocation);

      expect(collaboratorRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ geolocation }),
      );
      expect(auditService.create).toHaveBeenCalledWith(
        expect.objectContaining({ geolocation }),
      );
    });

    /**
     * La geolocalización pasó de opcional a obligatoria: antes, firmar sin ella guardaba
     * `geolocation: null` y la firma seguía adelante. Ahora se rechaza — la ubicación es parte no
     * negociable de la evidencia de firma.
     */
    it('rechaza firmar sin geolocalización y no registra ninguna firma', async () => {
      const document = mockDocument();
      documentRepository.findOne.mockResolvedValue(document);
      const signerA = buildSigner({ userId: 'user-1', signingOrder: 0 });
      const signerB = buildSigner({
        id: 'collaborator-2',
        userId: 'user-2',
        signingOrder: 1,
      });
      collaboratorRepository.find.mockResolvedValue([signerA, signerB]);

      await expect(signDocument.execute('doc-1', 'user-1')).rejects.toThrow(
        /geolocalización es obligatoria/i,
      );

      expect(collaboratorRepository.save).not.toHaveBeenCalled();
      expect(auditService.create).not.toHaveBeenCalled();
    });

    /**
     * Criterio de aceptación de la historia del flujo de aprobación: ningún firmante puede firmar
     * mientras el documento espera aprobación, y la guarda vive en el backend — no depende de que
     * el frontend oculte el botón.
     *
     * No hace falta comprobar `requiresApproval` aquí: partir `pending` en `PENDING_APPROVAL` y
     * `PENDING_SIGNATURE` convirtió la regla en una comparación de estado que este caso de uso ya
     * hacía, y por eso no hay un segundo camino que alguien pueda olvidarse de proteger.
     */
    it('rechaza firmar un documento que todavía espera aprobación', async () => {
      const document = mockDocument({
        status: DOCUMENT_STATUS_ENUM.PENDING_APPROVAL,
      });
      documentRepository.findOne.mockResolvedValue(document);

      await expect(
        signDocument.execute('doc-1', 'user-1', undefined, {
          latitude: 19.4326,
          longitude: -99.1332,
        }),
      ).rejects.toThrow(/no puede firmarse/i);

      expect(collaboratorRepository.save).not.toHaveBeenCalled();
      expect(auditService.create).not.toHaveBeenCalled();
    });
  });

  describe('reject', () => {
    function mockDocument(overrides: Partial<DocumentEntity> = {}) {
      return {
        id: 'doc-1',
        objectKey: 'object-key-1',
        fileName: 'contrato.pdf',
        status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
        ipAddress: '127.0.0.1',
        createdBy: 'creator-1',
        ...overrides,
      } as DocumentEntity;
    }

    /**
     * Rechazar no produce ninguna firma, así que no exige la credencial. Cuando sí la exigía,
     * un firmante sin identidad validada no podía firmar —correcto— pero tampoco declinar, y el
     * documento se quedaba esperando para siempre una respuesta que esa persona no podía dar.
     */
    it('deja rechazar aunque la credencial de firma no este configurada', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({
          userId: 'user-1',
          signingCredentialStatus:
            SIGNING_CREDENTIAL_STATUS_ENUM.IDENTITY_VERIFICATION_REQUIRED,
        }),
      ]);

      const result = await rejectDocument.execute(
        'doc-1',
        'user-1',
        'No estoy de acuerdo',
      );

      expect(result.success).toBe(true);
      expect(collaboratorRepository.update).toHaveBeenCalled();
    });

    it('rechaza el documento, estampa marca de agua y notifica al creador', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'user-1' }),
      ]);

      const result = await rejectDocument.execute(
        'doc-1',
        'user-1',
        'No es válido',
      );

      expect(result.success).toBe(true);
      expect(documentSigningService.stampRejectedWatermark).toHaveBeenCalled();
      expect(emailService.sendDocumentRejectedNotification).toHaveBeenCalled();
      expect(documentEventsProducer.emitRejected).toHaveBeenCalled();
      // REJECTED y el cierre de reservas van en la misma transacción.
      expect(documentRepository.manager.transaction).toHaveBeenCalled();
      expect(finalizeBiometricCredits.onDocumentClosed).toHaveBeenCalledWith(
        {
          documentId: 'doc-1',
          closureReason: DOCUMENT_CLOSURE_REASON_ENUM.DOCUMENT_REJECTED,
        },
        expect.anything(),
      );
    });

    it('si el cierre de reservas falla, el rechazo no se confirma y el firmante puede reintentar', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      const signer = buildSigner({ userId: 'user-1' });
      collaboratorRepository.find.mockResolvedValue([signer]);
      finalizeBiometricCredits.onDocumentClosed.mockRejectedValue(
        new Error('base caída'),
      );

      await expect(
        rejectDocument.execute('doc-1', 'user-1', 'No es válido'),
      ).rejects.toThrow('base caída');

      expect(documentEventsProducer.emitRejected).not.toHaveBeenCalled();
      expect(collaboratorRepository.update).toHaveBeenLastCalledWith(
        { id: signer.id, status: COLLABORATOR_STATUS_ENUM.REJECTED },
        { status: COLLABORATOR_STATUS_ENUM.PENDING, cancellationReason: null },
      );
    });

    /** Historia "Corregir notificaciones por correo para testigos". */
    it('avisa a los testigos del rechazo, con quién rechazó y el motivo', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'user-1' }),
      ]);

      await rejectDocument.execute('doc-1', 'user-1', 'No es válido');

      expect(
        witnessNotificationService.notifyWitnessesOfRejection,
      ).toHaveBeenCalledWith({
        documentId: 'doc-1',
        documentName: 'contrato.pdf',
        rejecterName: expect.any(String),
        reason: 'No es válido',
      });
    });

    it('avisa a los testigos aunque falle el correo al creador, y el rechazo se completa', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'user-1' }),
      ]);
      emailService.sendDocumentRejectedNotification.mockRejectedValue(
        new Error('SendGrid caído'),
      );
      witnessNotificationService.notifyWitnessesOfRejection.mockRejectedValue(
        new Error('base caída'),
      );

      const result = await rejectDocument.execute(
        'doc-1',
        'user-1',
        'No es válido',
      );

      expect(result.success).toBe(true);
      expect(
        witnessNotificationService.notifyWitnessesOfRejection,
      ).toHaveBeenCalled();
    });

    it('rechaza con BadRequestException si el documento no está PENDING', async () => {
      documentRepository.findOne.mockResolvedValue(
        mockDocument({ status: DOCUMENT_STATUS_ENUM.COMPLETED }),
      );

      await expect(
        rejectDocument.execute('doc-1', 'user-1', 'motivo'),
      ).rejects.toThrow(BadRequestException);
    });

    it('rechaza con ForbiddenException si el usuario no es firmante', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'otro-usuario' }),
      ]);

      await expect(
        rejectDocument.execute('doc-1', 'user-1', 'motivo'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('bug corregido: rechaza con BadRequestException si dos peticiones casi simultáneas rechazan lo mismo (carrera perdida)', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'user-1' }),
      ]);
      collaboratorRepository.update.mockResolvedValue({ affected: 0 });

      await expect(
        rejectDocument.execute('doc-1', 'user-1', 'motivo'),
      ).rejects.toThrow(BadRequestException);
      expect(minioService.getFileInBytesFormat).not.toHaveBeenCalled();
    });

    it('bug corregido: Caso A también aplica a reject() — si el usuario autenticado no aparece como firmante todavía, se vincula por email y puede rechazar en la misma petición', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      userService.findOne.mockResolvedValue({
        id: 'user-1',
        email: 'maria@correo.com',
      });

      const linkedSigner = buildSigner({
        id: 'collaborator-1',
        userId: 'user-1',
        signingOrder: 0,
      });

      collaboratorRepository.find
        .mockResolvedValueOnce([]) // primer find en reject(): nadie coincide por accountId todavía
        .mockResolvedValueOnce([linkedSigner]); // segundo find, tras vincular por email
      collaboratorRepository.findOne.mockResolvedValue({
        id: 'collaborator-1',
        email: 'maria@correo.com',
        accountId: null,
      });

      const result = await rejectDocument.execute(
        'doc-1',
        'user-1',
        'No es válido',
      );

      expect(result.success).toBe(true);
      expect(collaboratorRepository.update).toHaveBeenCalledWith(
        {
          id: 'collaborator-1',
          accountId: IsNull(),
          status: COLLABORATOR_STATUS_ENUM.PENDING,
        },
        { accountId: 'account-of-user-1' },
      );
    });
  });

  describe('requestVerificationCode / verifyCode', () => {
    function mockDocument(overrides: Partial<DocumentEntity> = {}) {
      return {
        id: 'doc-1',
        fileName: 'contrato.pdf',
        status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
        ...overrides,
      } as DocumentEntity;
    }

    it('requestVerificationCode emite y envía el código cuando el usuario ya es firmante', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.findOne.mockResolvedValue(
        buildSigner({ userId: 'user-1' }),
      );
      verificationCodeService.issue.mockResolvedValue({ code: '123456' });

      const result = await requestDocumentVerificationCode.execute(
        'doc-1',
        'user-1',
        '127.0.0.1',
      );

      expect(result.success).toBe(true);
      expect(verificationCodeService.issue).toHaveBeenCalledWith(
        'doc-1',
        'collaborator-1',
        'sign_document',
        '127.0.0.1',
      );
      expect(emailService.sendVerificationCodeNotification).toHaveBeenCalled();
    });

    it('bug corregido: si el envío del correo falla, el código sigue emitido y la petición NO revienta con 500 — se reporta emailDelivered:false para que la UI ofrezca el reenvío', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.findOne.mockResolvedValue(
        buildSigner({ userId: 'user-1' }),
      );
      verificationCodeService.issue.mockResolvedValue({ code: '123456' });
      emailService.sendVerificationCodeNotification.mockRejectedValue(
        new Error('Failed to send email'),
      );

      const result = await requestDocumentVerificationCode.execute(
        'doc-1',
        'user-1',
        '127.0.0.1',
      );

      expect(result.success).toBe(true);
      expect(result.data.emailDelivered).toBe(false);
      expect(result.message).toMatch(/no se pudo enviar el correo/i);
      // El código sí quedó emitido: el firmante puede validarlo por el reenvío o por soporte.
      expect(verificationCodeService.issue).toHaveBeenCalledTimes(1);
    });

    it('cuando el correo sí sale, lo reporta con emailDelivered:true', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.findOne.mockResolvedValue(
        buildSigner({ userId: 'user-1' }),
      );
      verificationCodeService.issue.mockResolvedValue({ code: '123456' });

      const result = await requestDocumentVerificationCode.execute(
        'doc-1',
        'user-1',
        '127.0.0.1',
      );

      expect(result.data.emailDelivered).toBe(true);
    });

    it('bug corregido: Caso A también aplica a requestVerificationCode — si el usuario autenticado no aparece como firmante todavía, se vincula por email antes de emitir el código (Firma Simple exige 2FA ANTES de firmar, así que sin esto el firmante nunca llegaba a sign() para que la vinculación perezosa de ahí lo rescatara)', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      userService.findOne.mockResolvedValue({
        id: 'user-1',
        email: 'maria@correo.com',
      });
      const linkedSigner = buildSigner({
        id: 'collaborator-1',
        userId: 'user-1',
      });
      collaboratorRepository.findOne
        .mockResolvedValueOnce(null) // primer intento: nadie coincide por accountId todavía
        .mockResolvedValueOnce({
          id: 'collaborator-1',
          email: 'maria@correo.com',
          accountId: null,
        }) // usado por linkPendingCollaboratorAccount para encontrar la invitación pendiente
        .mockResolvedValueOnce(linkedSigner); // segundo intento, tras vincular por email
      verificationCodeService.issue.mockResolvedValue({ code: '123456' });

      const result = await requestDocumentVerificationCode.execute(
        'doc-1',
        'user-1',
        '127.0.0.1',
      );

      expect(result.success).toBe(true);
      expect(collaboratorRepository.update).toHaveBeenCalledWith(
        {
          id: 'collaborator-1',
          accountId: IsNull(),
          status: COLLABORATOR_STATUS_ENUM.PENDING,
        },
        { accountId: 'account-of-user-1' },
      );
      expect(verificationCodeService.issue).toHaveBeenCalledWith(
        'doc-1',
        'collaborator-1',
        'sign_document',
        '127.0.0.1',
      );
    });

    it('requestVerificationCode rechaza con ForbiddenException si el email no coincide con ninguna invitación pendiente', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      userService.findOne.mockResolvedValue({
        id: 'user-1',
        email: 'nadie@correo.com',
      });
      collaboratorRepository.findOne.mockResolvedValue(null);

      await expect(
        requestDocumentVerificationCode.execute('doc-1', 'user-1', '127.0.0.1'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('verifyCode consume el código cuando el usuario ya es firmante', async () => {
      collaboratorRepository.findOne.mockResolvedValue(
        buildSigner({ userId: 'user-1' }),
      );

      const result = await verifyDocumentCode.execute(
        'doc-1',
        'user-1',
        '123456',
      );

      expect(result.success).toBe(true);
      expect(verificationCodeService.verifyAndConsume).toHaveBeenCalledWith(
        'doc-1',
        'collaborator-1',
        '123456',
      );
    });

    it('verifyCode también aplica el Caso A (vinculación perezosa por email)', async () => {
      userService.findOne.mockResolvedValue({
        id: 'user-1',
        email: 'maria@correo.com',
      });
      const linkedSigner = buildSigner({
        id: 'collaborator-1',
        userId: 'user-1',
      });
      collaboratorRepository.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'collaborator-1',
          email: 'maria@correo.com',
          accountId: null,
        })
        .mockResolvedValueOnce(linkedSigner);

      const result = await verifyDocumentCode.execute(
        'doc-1',
        'user-1',
        '123456',
      );

      expect(result.success).toBe(true);
      expect(verificationCodeService.verifyAndConsume).toHaveBeenCalledWith(
        'doc-1',
        'collaborator-1',
        '123456',
      );
    });
  });

  describe('requestCancellation', () => {
    function mockDocument(overrides: Partial<DocumentEntity> = {}) {
      return {
        id: 'doc-1',
        fileName: 'contrato.pdf',
        status: DOCUMENT_STATUS_ENUM.COMPLETED,
        createdBy: 'creator-1',
        ...overrides,
      } as DocumentEntity;
    }

    it('pasa el documento a CANCELLATION_PENDING y notifica a los firmantes', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'user-1' }),
      ]);

      const result = await submitForCancellation.execute('doc-1', 'creator-1');

      expect(result.success).toBe(true);
      expect(documentRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: DOCUMENT_STATUS_ENUM.CANCELLATION_PENDING,
        }),
      );
      expect(
        emailService.sendDocumentCancellationPendingNotification,
      ).toHaveBeenCalled();
    });

    it('registra auditoría y emite evento Kafka (gap cerrado en la Fase 6)', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'user-1' }),
      ]);

      await submitForCancellation.execute('doc-1', 'creator-1');

      expect(auditService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: 'DOCUMENT_CANCELLATION_REQUESTED',
          documentId: 'doc-1',
        }),
      );
      expect(
        documentEventsProducer.emitCancellationRequested,
      ).toHaveBeenCalledWith({
        documentId: 'doc-1',
        fileName: 'contrato.pdf',
        actorUserId: 'creator-1',
      });
    });

    it('rechaza con ForbiddenException si quien solicita no es el creador', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());

      await expect(
        submitForCancellation.execute('doc-1', 'otro-usuario'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rechaza con BadRequestException si el documento no está SIGNED', async () => {
      documentRepository.findOne.mockResolvedValue(
        mockDocument({ status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE }),
      );

      await expect(
        submitForCancellation.execute('doc-1', 'creator-1'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('confirmCancellation', () => {
    function mockDocument(overrides: Partial<DocumentEntity> = {}) {
      return {
        id: 'doc-1',
        objectKey: 'object-key-1',
        fileName: 'contrato.pdf',
        status: DOCUMENT_STATUS_ENUM.CANCELLATION_PENDING,
        createdBy: 'creator-1',
        ...overrides,
      } as DocumentEntity;
    }

    it('cancela el documento cuando lo confirma un firmante', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'user-1' }),
      ]);

      const result = await confirmCancellation.execute('doc-1', 'user-1');

      expect(result.success).toBe(true);
      expect(documentSigningService.stampCancelledWatermark).toHaveBeenCalled();
      expect(documentRepository.update).toHaveBeenCalledWith(
        { id: 'doc-1', status: DOCUMENT_STATUS_ENUM.CANCELLATION_PENDING },
        expect.objectContaining({ status: DOCUMENT_STATUS_ENUM.CANCELLED }),
      );
      expect(documentEventsProducer.emitCancelled).toHaveBeenCalled();
      // CANCELLED y el cierre de reservas van en la misma transacción.
      expect(documentRepository.manager.transaction).toHaveBeenCalled();
      expect(finalizeBiometricCredits.onDocumentClosed).toHaveBeenCalledWith(
        {
          documentId: 'doc-1',
          closureReason: DOCUMENT_CLOSURE_REASON_ENUM.DOCUMENT_CANCELLED,
        },
        expect.anything(),
      );
    });

    /**
     * Historia "Corregir notificaciones por correo para testigos": el testigo también recibe la
     * cancelación, un correo por dirección, y un envío fallido no impide los demás.
     */
    it('avisa la cancelación a firmantes y testigos, una vez por dirección y sin cortar en el primer fallo', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'user-1' }),
        {
          ...buildSigner({ id: 'witness-1', userId: 'witness-user' }),
          colaboratorType: COLABORATOR_TYPE_ENUM.WITNESS,
          account: null,
          email: 'testigo@correo.com',
          firstName: 'Tere',
          lastName: 'Testigo',
        },
        {
          ...buildSigner({ id: 'witness-2', userId: 'witness-user-2' }),
          colaboratorType: COLABORATOR_TYPE_ENUM.WITNESS,
          account: null,
          email: 'TESTIGO@correo.com',
          firstName: 'Tere',
          lastName: 'Duplicada',
        },
      ]);
      emailService.sendDocumentCancelledNotification.mockImplementation(
        async (to: string) => {
          if (to !== 'testigo@correo.com') throw new Error('SendGrid caído');
        },
      );

      const result = await confirmCancellation.execute('doc-1', 'user-1');

      expect(result.success).toBe(true);
      const recipients =
        emailService.sendDocumentCancelledNotification.mock.calls.map(
          ([to]: [string]) => to.toLowerCase(),
        );
      expect(recipients).toHaveLength(2);
      expect(recipients).toContain('testigo@correo.com');
      expect(
        emailService.sendDocumentCancelledNotification,
      ).toHaveBeenCalledWith(
        'testigo@correo.com',
        'Tere Testigo',
        'contrato.pdf',
      );
    });

    it('rechaza con BadRequestException si el documento no está en CANCELLATION_PENDING', async () => {
      documentRepository.findOne.mockResolvedValue(
        mockDocument({ status: DOCUMENT_STATUS_ENUM.COMPLETED }),
      );

      await expect(
        confirmCancellation.execute('doc-1', 'user-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('rechaza con ForbiddenException si quien confirma no es firmante', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'otro-usuario' }),
      ]);

      await expect(
        confirmCancellation.execute('doc-1', 'user-1'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('bug corregido: rechaza con BadRequestException si dos firmantes confirman casi simultáneamente (carrera perdida)', async () => {
      documentRepository.findOne.mockResolvedValue(mockDocument());
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ userId: 'user-1' }),
      ]);
      documentRepository.update.mockResolvedValue({ affected: 0 });

      await expect(
        confirmCancellation.execute('doc-1', 'user-1'),
      ).rejects.toThrow(BadRequestException);
      expect(minioService.getFileInBytesFormat).not.toHaveBeenCalled();
    });
  });

  describe('getPublicDocumentView', () => {
    /** Sello persistido completo — el que produce un documento de firma avanzada ya sellado. */
    const SEAL = {
      id: 'seal-1',
      documentId: 'doc-1',
      signatureHash: 'hash-sellado',
      canonicalPayload: 'v1||12:hola-mundo',
      sealedAt: new Date('2026-08-14T18:24:11.000Z'),
      timestampEvidence: {
        isValid: true,
        processedHash: 'hash-ts',
        fileBase64: 'dG9rZW4tdHM=',
        evidenceId: 'ts-1',
        issuedAt: new Date('2026-08-14T18:24:11.000Z'),
      },
      integrityEvidence: {
        isValid: true,
        processedHash: 'hash-nom151',
        fileBase64: 'dG9rZW4tbm9tMTUx',
        evidenceId: 'nom151-1',
        issuedAt: new Date('2026-08-14T18:24:11.000Z'),
        certificatePdfBase64: 'JVBERi0xLjQK',
      },
    } as unknown as SealEntity;

    function signedDocument(overrides: Record<string, unknown> = {}) {
      return {
        id: 'doc-1',
        fileName: 'contrato.pdf',
        status: DOCUMENT_STATUS_ENUM.COMPLETED,
        objectKey: 'object-key-1',
        signedHash: 'hash-firmado',
        originalHash: 'hash-original',
        totalPages: 12,
        createdBy: 'creator-1',
        ...overrides,
      };
    }

    beforeEach(() => {
      collaboratorRepository.find.mockResolvedValue([]);
      minioService.getFile.mockResolvedValue({
        secureUrl: 'https://minio/finalized-documents/object-key-1',
        expiresIn: 86400,
      });
      userService.findOne.mockResolvedValue({
        id: 'creator-1',
        email: 'creador@correo.com',
      });
    });

    it('lanza NotFoundException si el documento no existe, sin llamar a Minio', async () => {
      documentRepository.findOne.mockResolvedValue(null);

      await expect(getPublicDocument.execute('missing-doc')).rejects.toThrow(
        NotFoundException,
      );
      expect(minioService.getFile).not.toHaveBeenCalled();
    });

    /**
     * Historia "Visualización pública de documentos firmados mediante MinIO": esta ruta no tiene
     * ningún control de acceso (cualquiera con el UUID la puede llamar), así que el gate por
     * status === SIGNED es la única defensa contra exponer el archivo de un documento que no
     * debería ser público todavía.
     */
    describe('documento pendiente de firmas', () => {
      it.each([
        DOCUMENT_STATUS_ENUM.CREATED,
        DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
        DOCUMENT_STATUS_ENUM.CANCELLATION_PENDING,
        DOCUMENT_STATUS_ENUM.REJECTED,
        DOCUMENT_STATUS_ENUM.EXPIRED,
        DOCUMENT_STATUS_ENUM.CANCELLED,
      ])(
        'con status=%s: nunca genera ni devuelve una URL de Minio',
        async (status) => {
          documentRepository.findOne.mockResolvedValue(
            signedDocument({ status }),
          );

          const result = await getPublicDocument.execute('doc-1');

          expect(minioService.getFile).not.toHaveBeenCalled();
          expect(result.data.isCompleted).toBe(false);
          expect(result.data.secureUrl).toBeNull();
          expect(result.data.expiresIn).toBeNull();
        },
      );

      /**
       * El corazón de la historia: un documento a medio firmar publica su nombre y a quién le
       * toca firmar, y NADA más. Ni hash, ni creador, ni constancia, ni descargas — y sobre todo
       * ningún estatus individual, que en una URL sin sesión sería un tablero de quién ya firmó.
       */
      it('solo expone el nombre del documento y los nombres de los firmantes', async () => {
        documentRepository.findOne.mockResolvedValue(
          signedDocument({ status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE }),
        );
        collaboratorRepository.find.mockResolvedValue([
          buildSigner({ id: 'collab-1', signingOrder: 0 }),
          buildSigner({
            id: 'collab-2',
            userId: 'user-2',
            signingOrder: 1,
            status: COLLABORATOR_STATUS_ENUM.SIGNED,
            signatureType: SIGNATURE_TYPE_ENUM.SIMPLE,
            resolvedAt: new Date('2026-08-14T18:24:11.000Z'),
            ipAddress: '187.190.12.4',
          }),
        ]);

        const result = await getPublicDocument.execute('doc-1');

        expect(result.data).toEqual({
          id: 'doc-1',
          fileName: 'contrato.pdf',
          status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
          isCompleted: false,
          // Un documento sin completar no espera constancia: no hay nada que sellar todavía.
          sealingPending: false,
          sealingStatus: PUBLIC_SEALING_STATUS_ENUM.NOT_REQUIRED,
          secureUrl: null,
          expiresIn: null,
          hash: null,
          totalPages: null,
          createdBy: null,
          conservationRecord: null,
          signers: [
            {
              id: 'collab-1',
              name: 'Firmante Uno',
              signatureType: null,
              signatureTypeLabel: '',
              legalBacking: '',
              ipAddress: '',
              signedAt: null,
              otpCode: null,
              certificateSerialNumber: null,
              electronicSignature: null,
            },
            {
              id: 'collab-2',
              name: 'Firmante Uno',
              signatureType: null,
              signatureTypeLabel: '',
              legalBacking: '',
              ipAddress: '',
              signedAt: null,
              otpCode: null,
              certificateSerialNumber: null,
              electronicSignature: null,
            },
          ],
          downloads: { nom151: false, timestamp: false, canonical: false },
          sealEvidence: {
            timestampFileBase64: null,
            integrityFileBase64: null,
          },
          integrityTsaCertificate: null,
        });
      });

      it('no consulta el sello ni al creador de un documento que sigue pendiente', async () => {
        documentRepository.findOne.mockResolvedValue(
          signedDocument({ status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE }),
        );

        await getPublicDocument.execute('doc-1');

        expect(sealDocumentUseCase.findByDocumentId).not.toHaveBeenCalled();
        expect(userService.findOne).not.toHaveBeenCalled();
      });

      it('solo considera a los SIGNER: testigos y reviewers no salen en la vista pública', async () => {
        documentRepository.findOne.mockResolvedValue(
          signedDocument({ status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE }),
        );

        await getPublicDocument.execute('doc-1');

        expect(collaboratorRepository.find).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              documentId: 'doc-1',
              colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
            },
          }),
        );
      });
    });

    describe('documento completado', () => {
      it('devuelve la URL prefirmada de Minio desde el bucket de finalizados', async () => {
        documentRepository.findOne.mockResolvedValue(signedDocument());

        const result = await getPublicDocument.execute('doc-1');

        // La vista pública comparte la versión definitiva (documento + hoja de firmas), igual que
        // el resto de las rutas de lectura.
        expect(minioService.getFile).toHaveBeenCalledWith(
          'object-key-1',
          BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
        );
        expect(result.data).toEqual(
          expect.objectContaining({
            isCompleted: true,
            secureUrl: 'https://minio/finalized-documents/object-key-1',
            expiresIn: 86400,
          }),
        );
      });

      it('expone la información del documento: hash, páginas y creador', async () => {
        documentRepository.findOne.mockResolvedValue(signedDocument());

        const result = await getPublicDocument.execute('doc-1');

        expect(result.data).toEqual(
          expect.objectContaining({
            hash: 'hash-firmado',
            totalPages: 12,
            createdBy: 'creador@correo.com',
          }),
        );
      });

      /** Un documento firmado antes de que existiera `signedHash` no debe quedarse sin hash. */
      it('cae al hash original si el documento no tiene signedHash', async () => {
        documentRepository.findOne.mockResolvedValue(
          signedDocument({ signedHash: null }),
        );

        const result = await getPublicDocument.execute('doc-1');

        expect(result.data.hash).toBe('hash-original');
      });

      describe('constancia de conservación (NOM-151)', () => {
        it('devuelve la fecha de emisión del sello y habilita las tres descargas', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          sealDocumentUseCase.findByDocumentId.mockResolvedValue(SEAL);

          const result = await getPublicDocument.execute('doc-1');

          expect(result.data.conservationRecord).toEqual({
            // Los otros dos renglones viajan dentro del token RFC 3161 y nadie los expone por
            // separado (ver `toConservationRecord`): hoy son null por diseño, no por olvido.
            tsaCertificate: null,
            serialNumber: null,
            issuedAt: '2026-08-14T18:24:11.000Z',
          });
          expect(result.data.downloads).toEqual({
            nom151: true,
            timestamp: true,
            canonical: true,
          });
          expect(result.data.sealEvidence).toEqual({
            timestampFileBase64: 'dG9rZW4tdHM=',
            integrityFileBase64: 'dG9rZW4tbm9tMTUx',
          });
        });

        /**
         * Mientras el worker no termina, el documento firmado se muestra sin constancia: la vista
         * pública tiene que poder mostrarse igual.
         */
        it('sin sello: constancia en null y ninguna descarga habilitada', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          sealDocumentUseCase.findByDocumentId.mockResolvedValue(null);

          const result = await getPublicDocument.execute('doc-1');

          expect(result.data.conservationRecord).toBeNull();
          expect(result.data.downloads).toEqual({
            nom151: false,
            timestamp: false,
            canonical: false,
          });
          expect(result.data.sealEvidence).toEqual({
            timestampFileBase64: null,
            integrityFileBase64: null,
          });
        });

        it.each([
          [SEALING_JOB_STATUS_ENUM.PENDING, PUBLIC_SEALING_STATUS_ENUM.PENDING],
          [
            SEALING_JOB_STATUS_ENUM.RETRY_SCHEDULED,
            PUBLIC_SEALING_STATUS_ENUM.PENDING,
          ],
          [
            SEALING_JOB_STATUS_ENUM.PROCESSING,
            PUBLIC_SEALING_STATUS_ENUM.PROCESSING,
          ],
          [SEALING_JOB_STATUS_ENUM.DEAD, PUBLIC_SEALING_STATUS_ENUM.FAILED],
          [
            SEALING_JOB_STATUS_ENUM.RECONCILIATION_REQUIRED,
            PUBLIC_SEALING_STATUS_ENUM.RECONCILIATION_REQUIRED,
          ],
        ])(
          'trabajo %s: sealingStatus %s, sin procesar nada al abrir la vista',
          async (jobStatus, expected) => {
            documentRepository.findOne.mockResolvedValue(
              signedDocument({
                sealingPendingAt: new Date('2026-11-19T17:00:00.000Z'),
              }),
            );
            sealDocumentUseCase.findByDocumentId.mockResolvedValue(null);
            sealingJobRepository.findOne.mockResolvedValue({
              id: 'job-1',
              status: jobStatus,
            });

            const result = await getPublicDocument.execute('doc-1');

            expect(result.data.sealingStatus).toBe(expected);
            expect(result.data.sealingPending).toBe(true);
            // Sólo lectura: ninguna escritura sobre el documento ni sus firmantes.
            expect(documentRepository.update).not.toHaveBeenCalled();
            expect(collaboratorRepository.update).not.toHaveBeenCalled();
            // Nada del trabajo sale a la respuesta: ni código ni mensaje de error.
            expect(JSON.stringify(result.data)).not.toContain('job-1');
          },
        );

        it('documento sellado sin trabajo (anterior a los trabajos): COMPLETED', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          sealDocumentUseCase.findByDocumentId.mockResolvedValue(SEAL);
          sealingJobRepository.findOne.mockResolvedValue(null);

          const result = await getPublicDocument.execute('doc-1');

          expect(result.data.sealingStatus).toBe(
            PUBLIC_SEALING_STATUS_ENUM.COMPLETED,
          );
        });

        it('habilita solo las descargas cuyo artefacto realmente vino en la respuesta del PSC', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          sealDocumentUseCase.findByDocumentId.mockResolvedValue({
            ...SEAL,
            canonicalPayload: '',
            integrityEvidence: {
              ...SEAL.integrityEvidence,
              certificatePdfBase64: '',
            },
          } as unknown as SealEntity);

          const result = await getPublicDocument.execute('doc-1');

          expect(result.data.downloads).toEqual({
            nom151: false,
            timestamp: true,
            canonical: false,
          });
        });

        it('la evidencia cruda para descarga viene de fileBase64, no de certificatePdfBase64', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          sealDocumentUseCase.findByDocumentId.mockResolvedValue({
            ...SEAL,
            integrityEvidence: {
              ...SEAL.integrityEvidence,
              certificatePdfBase64: '',
            },
          } as unknown as SealEntity);

          const result = await getPublicDocument.execute('doc-1');

          // `downloads.nom151` sigue en false (mide `certificatePdfBase64`, la ruta de descarga del
          // backend), pero `sealEvidence.integrityFileBase64` sigue viniendo: son artefactos
          // distintos de la misma evidencia.
          expect(result.data.downloads.nom151).toBe(false);
          expect(result.data.sealEvidence.integrityFileBase64).toBe(
            'dG9rZW4tbm9tMTUx',
          );
        });
      });

      describe('certificado TSA de la evidencia NOM-151', () => {
        /**
         * CMS SignedData (DER, Base64) real, generado con `openssl cms -sign` sobre un
         * certificado autofirmado (`openssl req -x509 ... -set_serial 0x4A1B2C3D`). Mismo
         * fixture que `tsa-certificate.util.spec.ts`: serial=4A1B2C3D,
         * notBefore=2026-08-27T18:06:37.000Z.
         */
        const CMS_WITH_CERTIFICATE =
          'MIIDjwYJKoZIhvcNAQcCoIIDgDCCA3wCAQExDTALBglghkgBZQMEAgEwJAYJKoZIhvcNAQcBoBcEFWhvbGEtbXVuZG8tZXZpZGVuY2lhCqCCAa8wggGrMIIBUaADAgECAgRKGyw9MAoGCCqGSM49BAMCMDMxETAPBgNVBAMMCFRlc3QgVFNBMREwDwYDVQQKDAhUZXN0IFBTQzELMAkGA1UEBhMCTVgwHhcNMjYwODI3MTgwNjM3WhcNMjcwODI3MTgwNjM3WjAzMREwDwYDVQQDDAhUZXN0IFRTQTERMA8GA1UECgwIVGVzdCBQU0MxCzAJBgNVBAYTAk1YMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEJHOJY30iMvggdywg6JP+hC8l7ogdCgDnrunBZkklArQbBkJAz6E9DtNVlMuzC9jypxWh5lbpX8Py4QiEHp+IV6NTMFEwHQYDVR0OBBYEFBUIxTafnILGpbiZEVcea2LGzAnsMB8GA1UdIwQYMBaAFBUIxTafnILGpbiZEVcea2LGzAnsMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDSAAwRQIhANXcs8sKgBLuhrTNX8TYAYjkft9QwTSnEcp4ywPtr2xMAiAh8FUsFK68JhxcGDcKl509H9cOftJ6Pnnf4FaawZyuEzGCAY0wggGJAgEBMDswMzERMA8GA1UEAwwIVGVzdCBUU0ExETAPBgNVBAoMCFRlc3QgUFNDMQswCQYDVQQGEwJNWAIEShssPTALBglghkgBZQMEAgGggeQwGAYJKoZIhvcNAQkDMQsGCSqGSIb3DQEHATAcBgkqhkiG9w0BCQUxDxcNMjYwODI3MTgwNjM3WjAvBgkqhkiG9w0BCQQxIgQgQ7XgrBofCLIuYAXovuRl4knoZu433yrmBFlRA5Xy9poweQYJKoZIhvcNAQkPMWwwajALBglghkgBZQMEASowCwYJYIZIAWUDBAEWMAsGCWCGSAFlAwQBAjAKBggqhkiG9w0DBzAOBggqhkiG9w0DAgICAIAwDQYIKoZIhvcNAwICAUAwBwYFKw4DAgcwDQYIKoZIhvcNAwICASgwCgYIKoZIzj0EAwIERzBFAiEAn04MlsE6WsTM1el7evE7uYXzZnke0/edGFRkWrK2ZEgCIE8207j6a9Uw+2oBN95tk9zOesY6LCyc6F4PwF/bvwmY';

        it('si integrityEvidence ya trae serie y fecha del certificado, los usa sin reprocesar el ASN.1', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          sealDocumentUseCase.findByDocumentId.mockResolvedValue({
            ...SEAL,
            integrityEvidence: {
              ...SEAL.integrityEvidence,
              fileBase64: CMS_WITH_CERTIFICATE,
              certificateSerialNumber: 'YA-GUARDADO',
              certificateIssuedAt: new Date('2020-01-01T00:00:00.000Z'),
            },
          } as unknown as SealEntity);

          const result = await getPublicDocument.execute('doc-1');

          expect(result.data.integrityTsaCertificate).toEqual({
            serialNumber: 'YA-GUARDADO',
            issuedAt: '2020-01-01T00:00:00.000Z',
          });
          // Si hubiera reprocesado, habría extraído 4A1B2C3D del fixture en vez de devolver el
          // valor ya guardado — y no habría razón para volver a persistir nada.
          expect(
            sealDocumentUseCase.persistIntegrityCertificateInfo,
          ).not.toHaveBeenCalled();
        });

        it('si faltan los datos del certificado, los extrae de fileBase64 y los persiste para no reprocesar después', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          const sealWithoutCertificateInfo = {
            ...SEAL,
            integrityEvidence: {
              ...SEAL.integrityEvidence,
              fileBase64: CMS_WITH_CERTIFICATE,
            },
          } as unknown as SealEntity;
          sealDocumentUseCase.findByDocumentId.mockResolvedValue(
            sealWithoutCertificateInfo,
          );

          const result = await getPublicDocument.execute('doc-1');

          expect(result.data.integrityTsaCertificate).toEqual({
            serialNumber: '4A1B2C3D',
            issuedAt: '2026-08-27T18:06:37.000Z',
          });
          expect(
            sealDocumentUseCase.persistIntegrityCertificateInfo,
          ).toHaveBeenCalledWith(sealWithoutCertificateInfo, {
            serialNumber: '4A1B2C3D',
            issuedAt: new Date('2026-08-27T18:06:37.000Z'),
            // El CN del emisor es lo que la tabla NOM-151 imprime como "Certificado (TSA)".
            subjectCommonName: 'Test TSA',
          });
        });

        it('si no se puede extraer nada del ASN.1, no muestra el certificado ni intenta persistir', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          sealDocumentUseCase.findByDocumentId.mockResolvedValue(SEAL); // fileBase64 no es un CMS real

          const result = await getPublicDocument.execute('doc-1');

          expect(result.data.integrityTsaCertificate).toBeNull();
          expect(
            sealDocumentUseCase.persistIntegrityCertificateInfo,
          ).not.toHaveBeenCalled();
        });

        it('sin sello, el certificado también viene en null', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          sealDocumentUseCase.findByDocumentId.mockResolvedValue(null);

          const result = await getPublicDocument.execute('doc-1');

          expect(result.data.integrityTsaCertificate).toBeNull();
        });
      });

      describe('evidencia por tipo de firma', () => {
        it('firma simple: OTP sí, número de serie y firma electrónica no', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          collaboratorRepository.find.mockResolvedValue([
            buildSigner({
              id: 'collab-1',
              status: COLLABORATOR_STATUS_ENUM.SIGNED,
              signatureType: SIGNATURE_TYPE_ENUM.SIMPLE,
              resolvedAt: new Date('2026-08-14T18:24:11.000Z'),
              ipAddress: '187.190.12.4',
              geolocation: { latitude: 19.4326, longitude: -99.1332 },
            }),
          ]);
          verificationCodeService.findConsumedCode.mockResolvedValue('482915');

          const result = await getPublicDocument.execute('doc-1');

          expect(result.data.signers).toEqual([
            {
              id: 'collab-1',
              name: 'Firmante Uno',
              signatureType: SIGNATURE_TYPE_ENUM.SIMPLE,
              signatureTypeLabel: SIMPLE_SIGNATURE_TYPE_LABEL,
              legalBacking: SIMPLE_SIGNATURE_BACKING_LABEL,
              ipAddress: '187.190.12.4',
              signedAt: '2026-08-14T18:24:11.000Z',
              otpCode: '482915',
              certificateSerialNumber: null,
              electronicSignature: null,
            },
          ]);
          expect(verificationCodeService.findConsumedCode).toHaveBeenCalledWith(
            'doc-1',
            'collab-1',
            VERIFICATION_EVENT_ENUM.SIGN_DOCUMENT,
          );
        });

        it('firma avanzada: número de serie y firma electrónica sí, OTP no', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          collaboratorRepository.find.mockResolvedValue([
            buildSigner({
              id: 'collab-1',
              status: COLLABORATOR_STATUS_ENUM.SIGNED,
              signatureType: SIGNATURE_TYPE_ENUM.FIEL,
              signedAt: new Date('2026-08-14T18:00:00.000Z'),
              ipAddress: '187.190.12.4',
              geolocation: { latitude: 19.4326, longitude: -99.1332 },
              advancedSignature: {
                signatureBase64: 'firma-base64',
                algorithm: 'sha256',
                signedAt: '2026-08-14T18:24:11.000Z',
                certificate: {
                  rfc: 'XAXX010101000',
                  name: 'MANUEL BALDERRAMA CHAVEZ',
                  serialNumber: '00001000000512345678',
                },
              },
            } as unknown as Partial<CollaboratorEntity>),
          ]);

          const result = await getPublicDocument.execute('doc-1');

          expect(result.data.signers).toEqual([
            {
              id: 'collab-1',
              // El nombre del certificado gana al del perfil: es el que el SAT tiene registrado.
              name: 'MANUEL BALDERRAMA CHAVEZ',
              signatureType: SIGNATURE_TYPE_ENUM.FIEL,
              signatureTypeLabel: ADVANCED_SIGNATURE_TYPE_LABEL,
              legalBacking: ADVANCED_SIGNATURE_BACKING_LABEL,
              ipAddress: '187.190.12.4',
              // El momento del firmado criptográfico, no el del registro en base.
              signedAt: '2026-08-14T18:24:11.000Z',
              otpCode: null,
              certificateSerialNumber: '00001000000512345678',
              electronicSignature: 'firma-base64',
            },
          ]);
          expect(
            verificationCodeService.findConsumedCode,
          ).not.toHaveBeenCalled();
        });

        /** La verificación por OTP depende de `requiresVerification`: no siempre hay código. */
        it('firma simple sin código consumido: otpCode en null, no cadena vacía', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          collaboratorRepository.find.mockResolvedValue([
            buildSigner({
              id: 'collab-1',
              signatureType: SIGNATURE_TYPE_ENUM.SIMPLE,
              resolvedAt: new Date('2026-08-14T18:24:11.000Z'),
            }),
          ]);
          verificationCodeService.findConsumedCode.mockResolvedValue(null);

          const result = await getPublicDocument.execute('doc-1');

          expect(result.data.signers[0].otpCode).toBeNull();
        });

        /**
         * La ubicación desde la que firmó una persona NO sale por esta ruta, aunque el
         * colaborador la tenga registrada y la hoja de firmas del PDF sí la imprima: la hoja
         * viaja dentro del documento, hacia quienes son parte de él, mientras que esta respuesta
         * la obtiene cualquiera que tenga el id, sin sesión y sin cuenta.
         *
         * Se afirma sobre la AUSENCIA de la propiedad y no sobre un `null`: dejar el campo en la
         * respuesta invitaba a volver a llenarlo.
         */
        it('nunca publica la geolocalización del firmante, aunque esté registrada', async () => {
          documentRepository.findOne.mockResolvedValue(signedDocument());
          collaboratorRepository.find.mockResolvedValue([
            buildSigner({
              id: 'collab-1',
              status: COLLABORATOR_STATUS_ENUM.SIGNED,
              signatureType: SIGNATURE_TYPE_ENUM.SIMPLE,
              geolocation: { latitude: 19.4326, longitude: -99.1332 },
            }),
          ]);

          const result = await getPublicDocument.execute('doc-1');

          expect(result.data.signers[0]).not.toHaveProperty('geoLocation');
          expect(JSON.stringify(result.data)).not.toContain('19.4326');
        });
      });
    });
  });

  describe('getPublicSealArtifact', () => {
    const SEAL = {
      canonicalPayload: 'v1||12:hola-mundo',
      timestampEvidence: { fileBase64: 'dG9rZW4tdHM=' },
      integrityEvidence: { certificatePdfBase64: 'JVBERi0xLjQK' },
    } as unknown as SealEntity;

    beforeEach(() => {
      documentRepository.findOne.mockResolvedValue({
        id: 'doc-1',
        status: DOCUMENT_STATUS_ENUM.COMPLETED,
      });
      sealDocumentUseCase.findByDocumentId.mockResolvedValue(SEAL);
    });

    it('devuelve la constancia NOM-151 decodificada como PDF', async () => {
      const result = await getPublicSealArtifact.execute(
        'doc-1',
        SEAL_ARTIFACT_ENUM.NOM151,
      );

      expect(result.contentType).toBe('application/pdf');
      expect(result.fileName).toBe('constancia-nom151-doc-1.pdf');
      expect(result.content).toEqual(Buffer.from('JVBERi0xLjQK', 'base64'));
    });

    it('devuelve el sello de tiempo como token RFC 3161', async () => {
      const result = await getPublicSealArtifact.execute(
        'doc-1',
        SEAL_ARTIFACT_ENUM.TIMESTAMP,
      );

      expect(result.contentType).toBe('application/timestamp-reply');
      expect(result.fileName).toBe('sello-de-tiempo-doc-1.tsr');
      expect(result.content).toEqual(Buffer.from('dG9rZW4tdHM=', 'base64'));
    });

    /**
     * El XML canónico se entrega TAL CUAL: el proveedor ya lo emite como XML —con su propio
     * namespace— y sólo lo transporta en Base64, que `SealMapper` decodifica al persistir. No se
     * envuelve ni se reescribe nada, porque es lo único que conserva la propiedad que hace
     * verificable la constancia.
     */
    describe('XML canónico', () => {
      const XML_CANONICO =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<signatureSeal xmlns="https://app.firma-lo.com/schemas/signature-seal/v1" hashVersion="v1">' +
        '<file documentId="doc-1"></file></signatureSeal>';

      beforeEach(() => {
        sealDocumentUseCase.findByDocumentId.mockResolvedValue({
          ...SEAL,
          canonicalPayload: XML_CANONICO,
        } as unknown as SealEntity);
      });

      it('lo entrega como XML y con extensión .xml', async () => {
        const result = await getPublicSealArtifact.execute(
          'doc-1',
          SEAL_ARTIFACT_ENUM.CANONICAL,
        );

        expect(result.contentType).toBe('application/xml; charset=utf-8');
        expect(result.fileName).toBe('xml-canonico-doc-1.xml');
      });

      /**
       * Lo que hace verificable al archivo: `sha256` de lo descargado tiene que reproducir el
       * hash sellado. Cualquier transformación —envolverlo, escaparlo, recodificarlo— lo rompe.
       */
      it('entrega el XML byte por byte, sin transformarlo', async () => {
        const content = (
          await getPublicSealArtifact.execute(
            'doc-1',
            SEAL_ARTIFACT_ENUM.CANONICAL,
          )
        ).content;

        expect(content.toString('utf-8')).toBe(XML_CANONICO);
        expect(createHash('sha256').update(content).digest('hex')).toBe(
          createHash('sha256').update(XML_CANONICO, 'utf-8').digest('hex'),
        );
      });
    });

    it('404 si el documento todavía no se ha completado de firmar', async () => {
      documentRepository.findOne.mockResolvedValue({
        id: 'doc-1',
        status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
      });

      await expect(
        getPublicSealArtifact.execute('doc-1', SEAL_ARTIFACT_ENUM.NOM151),
      ).rejects.toThrow(NotFoundException);
      expect(sealDocumentUseCase.findByDocumentId).not.toHaveBeenCalled();
    });

    it('404 si el documento no tiene sello', async () => {
      sealDocumentUseCase.findByDocumentId.mockResolvedValue(null);

      await expect(
        getPublicSealArtifact.execute('doc-1', SEAL_ARTIFACT_ENUM.NOM151),
      ).rejects.toThrow(NotFoundException);
    });

    it('404 si ese artefacto en concreto no vino en la respuesta del PSC', async () => {
      sealDocumentUseCase.findByDocumentId.mockResolvedValue({
        ...SEAL,
        integrityEvidence: { certificatePdfBase64: '' },
      } as unknown as SealEntity);

      await expect(
        getPublicSealArtifact.execute('doc-1', SEAL_ARTIFACT_ENUM.NOM151),
      ).rejects.toThrow(NotFoundException);
    });
  });

  /**
   * `GET /document/file/:id` debe resolver el bucket de MinIO a partir del estatus del documento
   * (STATUS_BUCKET_MAP): un documento ya firmado tiene que servirse desde el bucket de firmados,
   * no desde el original — devolver la versión sin firmar de un documento firmado fue un bug
   * reportado.
   */
  /**
   * Historia "Generar código QR para firmas avanzadas": el destino del QR estampado en el
   * documento. Ruta pública sin autenticación, así que el gate es estricto y todo lo que no sea
   * una firma avanzada ya completada responde 404 (no 403: un 403 confirmaría que ese colaborador
   * existe, y cualquiera puede llamar esta ruta con un UUID).
   */
  describe('getAdvancedSignaturePublicView', () => {
    const SIGNED_AT = new Date('2026-08-14T18:24:11.000Z');

    function advancedCollaborator(overrides: Record<string, unknown> = {}) {
      return {
        id: 'collaborator-1',
        documentId: 'doc-1',
        colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
        signatureType: SIGNATURE_TYPE_ENUM.FIEL,
        status: COLLABORATOR_STATUS_ENUM.SIGNED,
        resolvedAt: SIGNED_AT,
        firstName: 'MANUEL',
        lastName: 'BALDERRAMA',
        advancedSignature: {
          certificate: {
            name: 'MANUEL BALDERRAMA CHAVEZ',
            rfc: 'BACM800101ABC',
            serialNumber: '00001000000512345678',
          },
        },
        ...overrides,
      };
    }

    beforeEach(() => {
      documentRepository.findOne.mockResolvedValue({
        id: 'doc-1',
        fileName: 'contrato.pdf',
        status: DOCUMENT_STATUS_ENUM.COMPLETED,
        objectKey: 'object-key-1',
      });
    });

    it('devuelve quién firmó y cuándo', async () => {
      collaboratorRepository.findOne = jest
        .fn()
        .mockResolvedValue(advancedCollaborator());

      const result = await getPublicAdvancedSignature.execute(
        'doc-1',
        'collaborator-1',
      );

      expect(result.data).toEqual({
        documentId: 'doc-1',
        fileName: 'contrato.pdf',
        signerName: 'MANUEL BALDERRAMA CHAVEZ',
        rfc: 'BACM800101ABC',
        certificateSerialNumber: '00001000000512345678',
        signedAt: SIGNED_AT.toISOString(),
      });
    });

    // El nombre del certificado es el que el SAT tiene registrado; el del perfil es el respaldo
    // para firmas anteriores a que se guardara esa evidencia.
    it('cae al nombre del perfil si la firma no guardó certificado', async () => {
      collaboratorRepository.findOne = jest
        .fn()
        .mockResolvedValue(advancedCollaborator({ advancedSignature: null }));

      const result = await getPublicAdvancedSignature.execute(
        'doc-1',
        'collaborator-1',
      );

      expect(result.data.signerName).toContain('MANUEL');
      expect(result.data.rfc).toBeNull();
      expect(result.data.certificateSerialNumber).toBeNull();
    });

    // Criterio: "el QR no se genera ni se muestra mientras la firma avanzada esté pendiente" — y
    // su constancia tampoco debe poder consultarse antes de que la firma exista.
    it('responde 404 si la firma avanzada todavía está pendiente', async () => {
      collaboratorRepository.findOne = jest.fn().mockResolvedValue(
        advancedCollaborator({
          status: COLLABORATOR_STATUS_ENUM.PENDING,
          resolvedAt: null,
        }),
      );

      await expect(
        getPublicAdvancedSignature.execute('doc-1', 'collaborator-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('responde 404 para una firma simple: su constancia es la rúbrica visible, no este QR', async () => {
      collaboratorRepository.findOne = jest.fn().mockResolvedValue(
        advancedCollaborator({
          signatureType: SIGNATURE_TYPE_ENUM.SIMPLE,
        }),
      );

      await expect(
        getPublicAdvancedSignature.execute('doc-1', 'collaborator-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('responde 404 si el colaborador no pertenece al documento', async () => {
      collaboratorRepository.findOne = jest.fn().mockResolvedValue(null);

      await expect(
        getPublicAdvancedSignature.execute('doc-1', 'otro-colaborador'),
      ).rejects.toThrow(NotFoundException);

      // La pertenencia se filtra en la consulta, no después: no se puede leer la firma de un
      // documento pasando el id de un colaborador de otro.
      expect(collaboratorRepository.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'otro-colaborador',
            documentId: 'doc-1',
          }),
        }),
      );
    });
  });

  describe('bucket según el estatus en el resto de las rutas de lectura', () => {
    const detailBucketCases: Array<[DOCUMENT_STATUS_ENUM, BUCKET_TYPES_ENUM]> =
      [
        [DOCUMENT_STATUS_ENUM.COMPLETED, BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS],
        [
          DOCUMENT_STATUS_ENUM.CANCELLATION_PENDING,
          BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
        ],
        [DOCUMENT_STATUS_ENUM.REJECTED, BUCKET_TYPES_ENUM.REJECTED_DOCUMENTS],
        [DOCUMENT_STATUS_ENUM.CANCELLED, BUCKET_TYPES_ENUM.CANCELLED_DOCUMENTS],
        [
          DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
          BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
        ],
      ];

    it.each(detailBucketCases)(
      'findDetailForUser (GET /signing-workflows/:workflowId) con status=%s sirve el archivo desde %s',
      async (status, expectedBucket) => {
        documentRepository.findOne.mockResolvedValue({
          id: 'doc-1',
          fileName: 'contrato.pdf',
          fileType: 'application/pdf',
          totalPages: 1,
          objectKey: 'object-key-1',
          status,
          createdBy: 'creator-1',
          requestedBy: { firstName: 'Creador', lastName: 'Uno' },
          collaborators: [buildSigner({ userId: 'user-1' })],
        } as unknown as DocumentEntity);

        await getDocument.execute({
          documentId: 'doc-1',
          authorization: readOwnAuthorization('user-1'),
        });

        expect(minioService.getFile).toHaveBeenCalledWith(
          'object-key-1',
          expectedBucket,
        );
      },
    );

    it('findWithFilters (GET /document?withUrl=true) sirve cada documento desde el bucket de su propio estatus', async () => {
      const qb: any = {};
      [
        'where',
        'andWhere',
        'leftJoin',
        'leftJoinAndSelect',
        'orderBy',
        'addOrderBy',
        'skip',
        'take',
      ].forEach((method) => {
        qb[method] = jest.fn().mockReturnValue(qb);
      });
      qb.getManyAndCount = jest.fn().mockResolvedValue([
        [
          {
            id: 'doc-firmado',
            fileName: 'firmado.pdf',
            objectKey: 'object-key-firmado',
            status: DOCUMENT_STATUS_ENUM.COMPLETED,
            requestedBy: { firstName: 'Creador', lastName: 'Uno' },
            collaborators: [],
          },
          {
            id: 'doc-pendiente',
            fileName: 'pendiente.pdf',
            objectKey: 'object-key-pendiente',
            status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
            requestedBy: { firstName: 'Creador', lastName: 'Uno' },
            collaborators: [],
          },
        ],
        2,
      ]);
      documentRepository.createQueryBuilder.mockReturnValue(qb);
      accountMemberService.assertIsActiveMember.mockResolvedValue({
        id: 'account-1',
        organizationId: null,
      });

      await getDocuments.execute({
        userId: 'user-1',
        accountId: 'account-1',
        scopes: [PERMISSION_SCOPE_ENUM.OWN],
        filters: { page: 1, limit: 25, withUrl: true } as any,
      });

      expect(minioService.getFile).toHaveBeenCalledWith(
        'object-key-firmado',
        BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
      );
      expect(minioService.getFile).toHaveBeenCalledWith(
        'object-key-pendiente',
        BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
      );
    });
  });

  // Test de caracterización (Fase 0/3 de la migración ER-V2): findDetailForUser() y sign()
  // calculan "a quién le toca firmar" de forma independiente (una en memoria sobre
  // document.collaborators, la otra sobre signerCollaborators cargados del repositorio).
  // Ambas pasan por la misma función compartida (getNextPendingSigner/isSignerTurn), así que
  // deben concordar siempre en el mismo escenario.
  describe('consistencia del turno de firma entre findDetailForUser y sign', () => {
    // A ya firmó; le toca a B (menor signingOrder entre los pendientes); C debe esperar.
    const signerA = buildSigner({
      id: 'p-a',
      userId: 'user-a',
      signingOrder: 0,
      status: COLLABORATOR_STATUS_ENUM.SIGNED,
    });
    const signerB = buildSigner({
      id: 'p-b',
      userId: 'user-b',
      signingOrder: 1,
    });
    const signerC = buildSigner({
      id: 'p-c',
      userId: 'user-c',
      signingOrder: 2,
    });
    const participants = [signerA, signerB, signerC];

    function mockDetailDocument() {
      return {
        id: 'doc-1',
        fileName: 'contrato.pdf',
        fileType: 'application/pdf',
        totalPages: 1,
        objectKey: 'object-key-1',
        status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
        createdBy: 'creator-1',
        requestedBy: { firstName: 'Creador', lastName: 'Uno' },
        collaborators: participants,
      } as unknown as DocumentEntity;
    }

    it('findDetailForUser marca canSign solo para el firmante B (A ya firmó, C debe esperar)', async () => {
      documentRepository.findOne.mockResolvedValue(mockDetailDocument());

      const resultB = await getDocument.execute({
        documentId: 'doc-1',
        authorization: readOwnAuthorization('user-b'),
      });
      expect(resultB.data.canSign).toBe(true);

      const resultC = await getDocument.execute({
        documentId: 'doc-1',
        authorization: readOwnAuthorization('user-c'),
      });
      expect(resultC.data.canSign).toBe(false);
    });

    it('sign() acepta al firmante B y rechaza a C con ForbiddenException, igual que findDetailForUser', async () => {
      documentRepository.findOne.mockResolvedValue(
        mockDetailDocument() as unknown as DocumentEntity,
      );
      collaboratorRepository.find.mockResolvedValue(participants);

      await expect(
        signDocument.execute('doc-1', 'user-c', undefined, TEST_GEOLOCATION),
      ).rejects.toThrow(ForbiddenException);

      const resultB = await signDocument.execute(
        'doc-1',
        'user-b',
        undefined,
        TEST_GEOLOCATION,
      );
      expect(resultB.success).toBe(true);
    });

    it('con isSequential=false, findDetailForUser marca canSign=true para cualquier firmante PENDING, no solo B', async () => {
      documentRepository.findOne.mockResolvedValue({
        ...mockDetailDocument(),
        isSequential: false,
      });

      const resultC = await getDocument.execute({
        documentId: 'doc-1',
        authorization: readOwnAuthorization('user-c'),
      });
      expect(resultC.data.canSign).toBe(true);
    });

    it('bug corregido: un colaborador invitado solo por email (accountId todavía null) SÍ puede leer el documento — el listado ya se lo mostraba y el detalle lo rechazaba con 403', async () => {
      const invitedByEmail = buildSigner({
        id: 'p-b',
        userId: 'user-b',
        signingOrder: 1,
        accountId: null,
        account: null,
        email: 'Firmante.B@Correo.com',
      });
      documentRepository.findOne.mockResolvedValue({
        ...mockDetailDocument(),
        collaborators: [signerA, invitedByEmail, signerC],
      } as unknown as DocumentEntity);
      userService.findOne.mockResolvedValue({
        id: 'user-b',
        email: 'firmante.b@correo.com',
      });

      const result = await getDocument.execute({
        documentId: 'doc-1',
        authorization: readOwnAuthorization('user-b'),
      });

      expect(result.data.canSign).toBe(true);
      expect(result.data.myStatus).toBe(COLLABORATOR_STATUS_ENUM.PENDING);
    });

    it('leer NO vincula la cuenta (ver historia "Vinculación del documento debe postergarse hasta el inicio de sesión y validación de RFC"): la vinculación sigue siendo una acción explícita', async () => {
      const invitedByEmail = buildSigner({
        id: 'p-b',
        userId: 'user-b',
        signingOrder: 1,
        accountId: null,
        account: null,
        email: 'firmante.b@correo.com',
      });
      documentRepository.findOne.mockResolvedValue({
        ...mockDetailDocument(),
        collaborators: [signerA, invitedByEmail, signerC],
      } as unknown as DocumentEntity);
      userService.findOne.mockResolvedValue({
        id: 'user-b',
        email: 'firmante.b@correo.com',
      });

      await getDocument.execute({
        documentId: 'doc-1',
        authorization: readOwnAuthorization('user-b'),
      });

      expect(collaboratorRepository.update).not.toHaveBeenCalled();
    });

    it('un usuario ajeno al documento sigue recibiendo ForbiddenException', async () => {
      const invitedByEmail = buildSigner({
        id: 'p-b',
        userId: 'user-b',
        signingOrder: 1,
        accountId: null,
        account: null,
        email: 'firmante.b@correo.com',
      });
      documentRepository.findOne.mockResolvedValue(
        asDocumentEntity({
          ...mockDetailDocument(),
          collaborators: [signerA, invitedByEmail, signerC],
        }),
      );
      userService.findOne.mockResolvedValue({
        id: 'user-x',
        email: 'intruso@correo.com',
      });

      await expect(
        getDocument.execute({
          documentId: 'doc-1',
          authorization: readOwnAuthorization('user-x'),
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('tras una vinculación explícita previa (linkPendingCollaboratorAccount), findDetailForUser sí encuentra al colaborador por accountId y calcula canSign/myStatus normalmente', async () => {
      const pendingCollaborator = buildSigner({
        id: 'p-b',
        userId: 'user-b',
        signingOrder: 1,
      });
      const linkedDetailDocument = {
        ...mockDetailDocument(),
        collaborators: [signerA, pendingCollaborator, signerC],
      };

      documentRepository.findOne.mockResolvedValue(
        linkedDetailDocument as unknown as DocumentEntity,
      );

      const result = await getDocument.execute({
        documentId: 'doc-1',
        authorization: readOwnAuthorization('user-b'),
      });

      expect(result.data.canSign).toBe(true);
      expect(result.data.myStatus).toBe(COLLABORATOR_STATUS_ENUM.PENDING);
    });
  });

  describe('linkPendingCollaboratorAccount', () => {
    it('vincula accountId cuando hay una invitación SIGNER pendiente con el mismo email (case-insensitive)', async () => {
      userService.findOne.mockResolvedValue({
        id: 'user-2',
        email: 'maria@correo.com',
      });
      collaboratorRepository.findOne.mockResolvedValue({
        id: 'collaborator-1',
        email: 'Maria@Correo.com',
        accountId: null,
      });

      const result = await linkDocumentCollaborator.execute('doc-1', 'user-2');

      expect(result.data.linked).toBe(true);
      expect(collaboratorRepository.update).toHaveBeenCalledWith(
        {
          id: 'collaborator-1',
          accountId: IsNull(),
          status: COLLABORATOR_STATUS_ENUM.PENDING,
        },
        { accountId: 'account-of-user-2' },
      );
    });

    it('retorna linked:false y no toca nada si no hay ninguna invitación pendiente con ese email', async () => {
      userService.findOne.mockResolvedValue({
        id: 'user-2',
        email: 'nadie@correo.com',
      });
      collaboratorRepository.findOne.mockResolvedValue(null);

      const result = await linkDocumentCollaborator.execute('doc-1', 'user-2');

      expect(result.data.linked).toBe(false);
      expect(collaboratorRepository.update).not.toHaveBeenCalled();
    });

    it('busca la invitación por el correo exacto de la cuenta, sólo entre firmantes PENDING sin cuenta', async () => {
      userService.findOne.mockResolvedValue({
        id: 'user-2',
        email: 'ana_b@correo.com',
        isEmailVerified: true,
      });
      collaboratorRepository.findOne.mockResolvedValue(null);

      await linkDocumentCollaborator.execute('doc-1', 'user-2');

      const { where } = collaboratorRepository.findOne.mock.calls[0][0];
      expect(where).toEqual(
        expect.objectContaining({
          documentId: 'doc-1',
          accountId: IsNull(),
          colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
          status: COLLABORATOR_STATUS_ENUM.PENDING,
        }),
      );
      // Comparación exacta (LOWER = LOWER), no ILIKE: `_` del correo no actúa como comodín.
      expect(where.email.getSql('email')).toBe('LOWER(email) = LOWER(:email)');
      expect(where.email.objectLiteralParameters).toEqual({
        email: 'ana_b@correo.com',
      });
    });

    it('no vincula si el correo de la cuenta no está verificado', async () => {
      userService.findOne.mockResolvedValue({
        id: 'user-2',
        email: 'maria@correo.com',
        isEmailVerified: false,
      });

      const result = await linkDocumentCollaborator.execute('doc-1', 'user-2');

      expect(result.data.linked).toBe(false);
      expect(collaboratorRepository.findOne).not.toHaveBeenCalled();
    });

    it('al vincular, revoca en la misma transacción los accesos de invitado sin cuenta del colaborador', async () => {
      userService.findOne.mockResolvedValue({
        id: 'user-2',
        email: 'maria@correo.com',
      });
      collaboratorRepository.findOne.mockResolvedValue({
        id: 'collaborator-1',
        email: 'maria@correo.com',
        accountId: null,
      });

      await linkDocumentCollaborator.execute('doc-1', 'user-2');

      expect(collaboratorRepository.manager.transaction).toHaveBeenCalled();
      expect(collaboratorRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({
          collaboratorId: 'collaborator-1',
          purpose:
            GUEST_SIGNING_ACCESS_PURPOSE_ENUM.GUEST_ADVANCED_SIGNATURE_ACCESS,
          consumedAt: IsNull(),
          revokedAt: IsNull(),
        }),
        { revokedAt: expect.any(Date) },
      );
    });

    it('no sustituye una cuenta ya vinculada: si otra petición ganó, responde linked:false y no revoca', async () => {
      userService.findOne.mockResolvedValue({
        id: 'user-2',
        email: 'maria@correo.com',
      });
      collaboratorRepository.findOne.mockResolvedValue({
        id: 'collaborator-1',
        email: 'maria@correo.com',
        accountId: null,
      });
      collaboratorRepository.update.mockResolvedValueOnce({ affected: 0 });

      const result = await linkDocumentCollaborator.execute('doc-1', 'user-2');

      expect(result.data.linked).toBe(false);
      expect(collaboratorRepository.update).toHaveBeenCalledTimes(1);
    });
  });
  /**
   * Los tres endpoints de borrador comparten la misma regla: sólo se puede tocar un documento
   * que todavía está en CREATED. Después de salir a firmar, lo que los invitados vieron tiene
   * que seguir siendo exactamente lo que se les pidió firmar.
   */
  describe('update / remove / submitForAuthorization', () => {
    const draft = {
      id: 'doc-1',
      createdBy: 'creator-1',
      fileName: 'contrato.pdf',
      objectKey: 'object-key-1',
      status: DOCUMENT_STATUS_ENUM.CREATED,
      ipAddress: '127.0.0.1',
      signatureCoordinates: [],
    };

    describe('UpdateDocumentUseCase', () => {
      it('guarda las coordenadas y devuelve la URL vigente del archivo', async () => {
        documentRepository.findOne.mockResolvedValue(draft);

        const result = await updateDocument.execute('doc-1', 'creator-1', {
          signatures: [],
        } as never);

        expect(documentRepository.update).toHaveBeenCalledWith('doc-1', {
          signatureCoordinates: { signatures: [] },
        });
        expect(result.data.secureUrl).toBe('https://minio/file');
      });

      it('reemplaza el archivo en MinIO cuando se envia uno nuevo', async () => {
        documentRepository.findOne.mockResolvedValue(draft);
        minioService.replaceFile.mockResolvedValue({
          status: FILE_STATUS_ENUM.FILE_OVERWRITTEN,
        });
        const file = { originalname: 'nuevo.pdf' } as Express.Multer.File;

        await updateDocument.execute('doc-1', 'creator-1', undefined, file);

        expect(minioService.replaceFile).toHaveBeenCalledWith(
          'object-key-1',
          { file, name: 'nuevo.pdf' },
          BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
        );
      });

      it('rechaza una peticion que no trae ni archivo ni coordenadas', async () => {
        documentRepository.findOne.mockResolvedValue(draft);

        await expect(
          updateDocument.execute('doc-1', 'creator-1'),
        ).rejects.toThrow(BadRequestException);
        expect(documentRepository.update).not.toHaveBeenCalled();
      });

      it('rechaza a quien no creo el documento', async () => {
        documentRepository.findOne.mockResolvedValue(draft);

        await expect(
          updateDocument.execute('doc-1', 'otro-usuario', {} as never),
        ).rejects.toThrow(ForbiddenException);
      });

      it('rechaza un documento que ya salio a firmar', async () => {
        documentRepository.findOne.mockResolvedValue({
          ...draft,
          status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
        });

        await expect(
          updateDocument.execute('doc-1', 'creator-1', {} as never),
        ).rejects.toThrow(BadRequestException);
        expect(documentRepository.update).not.toHaveBeenCalled();
      });
    });

    describe('DeleteDocumentUseCase', () => {
      it('borra el archivo y la fila', async () => {
        documentRepository.findOne.mockResolvedValue(draft);
        minioService.deleteFile.mockResolvedValue({
          message: { status: FILE_STATUS_ENUM.FILE_DELETED },
        });

        const result = await deleteDocument.execute('doc-1', 'creator-1');

        expect(minioService.deleteFile).toHaveBeenCalledWith(
          'object-key-1',
          BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
        );
        expect(documentRepository.delete).toHaveBeenCalledWith({ id: 'doc-1' });
        expect(result.success).toBe(true);
      });

      it('rechaza a quien no creo el documento', async () => {
        documentRepository.findOne.mockResolvedValue(draft);

        await expect(
          deleteDocument.execute('doc-1', 'otro-usuario'),
        ).rejects.toThrow(ForbiddenException);
        expect(minioService.deleteFile).not.toHaveBeenCalled();
      });

      /** Un documento que ya salio a firmar es evidencia: no se borra. */
      it('rechaza un documento que ya no esta en CREATED', async () => {
        documentRepository.findOne.mockResolvedValue({
          ...draft,
          status: DOCUMENT_STATUS_ENUM.COMPLETED,
        });

        await expect(
          deleteDocument.execute('doc-1', 'creator-1'),
        ).rejects.toThrow(BadRequestException);
        expect(documentRepository.delete).not.toHaveBeenCalled();
      });
    });

    describe('SubmitDocumentForAuthorizationUseCase', () => {
      it('pasa el documento a PENDING, audita y notifica al primer firmante', async () => {
        documentRepository.findOne.mockResolvedValue({ ...draft });
        collaboratorRepository.find.mockResolvedValue([]);

        const result = await submitForAuthorization.execute(
          'doc-1',
          'creator-1',
        );

        expect(documentRepository.save).toHaveBeenCalledWith(
          expect.objectContaining({
            status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
          }),
        );
        expect(documentEventsProducer.emitSentToSign).toHaveBeenCalledWith({
          documentId: 'doc-1',
          fileName: 'contrato.pdf',
          actorUserId: 'creator-1',
        });
        expect(result.success).toBe(true);
      });

      /**
       * La solicitud ya quedó registrada y visible en la bandeja de quien tiene que firmar: un
       * fallo del proveedor de correo no debe deshacerla ni devolver un error a quien la mandó.
       */
      it('no falla si no se pudo notificar al primer firmante', async () => {
        documentRepository.findOne.mockResolvedValue({ ...draft });
        collaboratorRepository.find.mockRejectedValue(
          new Error('base de datos caida'),
        );
        jest
          .spyOn(submitForAuthorization['logger'], 'error')
          .mockImplementation(() => undefined);

        const result = await submitForAuthorization.execute(
          'doc-1',
          'creator-1',
        );

        expect(result.success).toBe(true);
      });

      it('rechaza a quien no creo el documento', async () => {
        documentRepository.findOne.mockResolvedValue(draft);

        await expect(
          submitForAuthorization.execute('doc-1', 'otro-usuario'),
        ).rejects.toThrow(ForbiddenException);
        expect(documentRepository.save).not.toHaveBeenCalled();
      });

      it('rechaza un documento que ya habia salido a firmar', async () => {
        documentRepository.findOne.mockResolvedValue({
          ...draft,
          status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
        });

        await expect(
          submitForAuthorization.execute('doc-1', 'creator-1'),
        ).rejects.toThrow(BadRequestException);
      });
    });
  });

  describe('GetDocumentFileUrlUseCase', () => {
    /** Instancia real: la Policy usa `isAccessibleBy`, que es un método de la entidad. */
    function fileDocument(overrides: Record<string, unknown> = {}) {
      return Object.assign(new DocumentEntity(), {
        id: 'doc-1',
        createdBy: 'creator-1',
        objectKey: 'object-key-1',
        status: DOCUMENT_STATUS_ENUM.CREATED,
        organizationId: 'org-1',
        collaborators: [],
        ...overrides,
      });
    }

    /**
     * El acceso se comprueba antes de resolver nada: sin esto, un tercero con el UUID obtendría
     * una URL prefirmada del archivo aunque no tenga nada que ver con el documento.
     */
    it('comprueba el acceso antes de generar la URL', async () => {
      documentRepository.findOne.mockResolvedValue(
        fileDocument({ organizationId: null }),
      );

      const result = await getDocumentFileUrl.execute({
        documentId: 'doc-1',
        authorization: readOwnAuthorization('creator-1'),
      });

      expect(result.secureUrl).toBe('https://minio/file');
    });

    it('no genera ninguna URL si el usuario no tiene acceso', async () => {
      documentRepository.findOne.mockResolvedValue(
        fileDocument({ organizationId: null }),
      );
      userService.findOne.mockResolvedValue({
        id: 'user-2',
        email: 'ajeno@correo.com',
      });

      await expect(
        getDocumentFileUrl.execute({
          documentId: 'doc-1',
          authorization: readOwnAuthorization('user-2'),
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(minioService.getFile).not.toHaveBeenCalled();
    });

    /**
     * Bug corregido: el administrador veía el detalle de un documento de su organización y el
     * visor se quedaba vacío, porque el archivo sólo se servía al creador y a los participantes.
     */
    it('sirve el archivo a quien tiene READ_ORGANIZATION en la organización del documento', async () => {
      documentRepository.findOne.mockResolvedValue(fileDocument());

      const result = await getDocumentFileUrl.execute({
        documentId: 'doc-1',
        authorization: organizationReadAuthorization('admin-1', 'org-1', [
          PERMISSION_SCOPE_ENUM.OWN,
          PERMISSION_SCOPE_ENUM.ORGANIZATION,
        ]),
      });

      expect(result.secureUrl).toBe('https://minio/file');
    });

    it('niega el archivo a un miembro con sólo OWN que no participa en el documento', async () => {
      documentRepository.findOne.mockResolvedValue(fileDocument());

      await expect(
        getDocumentFileUrl.execute({
          documentId: 'doc-1',
          authorization: organizationReadAuthorization('member-1', 'org-1', [
            PERMISSION_SCOPE_ENUM.OWN,
          ]),
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(minioService.getFile).not.toHaveBeenCalled();
    });

    it('responde 404 si el documento no existe', async () => {
      documentRepository.findOne.mockResolvedValue(null);

      await expect(
        getDocumentFileUrl.execute({
          documentId: 'doc-x',
          authorization: readOwnAuthorization('user-1'),
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  /**
   * Historia "Corregir acceso y carga de documentos de todas las organizaciones para usuarios con
   * permiso de lectura": el permiso se evalúa contra la organización del documento, no sólo
   * contra la activa.
   */
  describe('lectura del detalle con DOCUMENT.READ_ORGANIZATION', () => {
    function organizationDocument(organizationId: string) {
      return Object.assign(new DocumentEntity(), {
        id: 'doc-1',
        fileName: 'contrato.pdf',
        fileType: 'application/pdf',
        totalPages: 1,
        objectKey: 'object-key-1',
        status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
        createdBy: 'creator-1',
        organizationId,
        requestedBy: { firstName: 'Creador', lastName: 'Uno' },
        collaborators: [buildSigner({ userId: 'signer-1' })],
      });
    }

    const ADMIN_SCOPES = [
      PERMISSION_SCOPE_ENUM.OWN,
      PERMISSION_SCOPE_ENUM.ORGANIZATION,
    ];

    it('deja ver un documento de la organización activa a quien tiene ORGANIZATION, sin participar en él', async () => {
      documentRepository.findOne.mockResolvedValue(
        organizationDocument('org-1'),
      );

      const result = await getDocument.execute({
        documentId: 'doc-1',
        authorization: organizationReadAuthorization(
          'admin-1',
          'org-1',
          ADMIN_SCOPES,
        ),
      });

      expect(result.data.id).toBe('doc-1');
      expect(result.data.myRole).toBeNull();
      expect(result.data.canSign).toBe(false);
      expect(authorizationService.authorize).not.toHaveBeenCalled();
    });

    it('deja ver un documento de OTRA organización del usuario en la que tiene ORGANIZATION', async () => {
      documentRepository.findOne.mockResolvedValue(
        organizationDocument('org-2'),
      );
      authorizationService.authorize.mockResolvedValue(
        organizationReadAuthorization('admin-1', 'org-2', ADMIN_SCOPES),
      );

      const result = await getDocument.execute({
        documentId: 'doc-1',
        authorization: organizationReadAuthorization(
          'admin-1',
          'org-1',
          ADMIN_SCOPES,
        ),
      });

      expect(result.data.id).toBe('doc-1');
      expect(authorizationService.authorize).toHaveBeenCalledWith({
        userId: 'admin-1',
        organizationId: 'org-2',
        resource: RESOURCE_KEY_ENUM.DOCUMENT,
        action: ACTION_KEY_ENUM.READ,
      });
    });

    it('también desde la cuenta personal activa, si en la organización del documento tiene ORGANIZATION', async () => {
      documentRepository.findOne.mockResolvedValue(
        organizationDocument('org-2'),
      );
      authorizationService.authorize.mockResolvedValue(
        organizationReadAuthorization('admin-1', 'org-2', ADMIN_SCOPES),
      );

      const result = await getDocument.execute({
        documentId: 'doc-1',
        authorization: readOwnAuthorization('admin-1'),
      });

      expect(result.data.id).toBe('doc-1');
    });

    it('niega el documento de otra organización en la que el usuario no es miembro', async () => {
      documentRepository.findOne.mockResolvedValue(
        organizationDocument('org-2'),
      );

      await expect(
        getDocument.execute({
          documentId: 'doc-1',
          authorization: organizationReadAuthorization(
            'admin-1',
            'org-1',
            ADMIN_SCOPES,
          ),
        }),
      ).rejects.toThrow('No tienes permiso para consultar este documento');
      expect(minioService.getFile).not.toHaveBeenCalled();
    });

    it('niega el documento de otra organización donde el usuario sólo tiene OWN y no participa', async () => {
      documentRepository.findOne.mockResolvedValue(
        organizationDocument('org-2'),
      );
      authorizationService.authorize.mockResolvedValue(
        organizationReadAuthorization('admin-1', 'org-2', [
          PERMISSION_SCOPE_ENUM.OWN,
        ]),
      );

      await expect(
        getDocument.execute({
          documentId: 'doc-1',
          authorization: organizationReadAuthorization(
            'admin-1',
            'org-1',
            ADMIN_SCOPES,
          ),
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('no consulta otra organización cuando el documento es de la activa y el alcance no alcanza', async () => {
      documentRepository.findOne.mockResolvedValue(
        organizationDocument('org-1'),
      );

      await expect(
        getDocument.execute({
          documentId: 'doc-1',
          authorization: organizationReadAuthorization('member-1', 'org-1', [
            PERMISSION_SCOPE_ENUM.OWN,
          ]),
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(authorizationService.authorize).not.toHaveBeenCalled();
    });
  });
});
