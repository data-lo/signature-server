import { createHash } from 'crypto';
import { NotFoundException } from '@nestjs/common';
import { CloseBiometricReservationsUseCase } from 'src/billing/credits/close-biometric-reservations.use-case';
import { ReminderScheduleService } from './reminders/reminder-schedule.service';
import { COLABORATOR_TYPE_ENUM } from './enum/colaborator-type.enum';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DocumentService } from './document.service';
import { DocumentEntity } from './entities/document.entity';
import { CollaboratorEntity } from './entities/collaborator.entity';
import { DocumentFinalDigestEntity } from './entities/document-final-digest.entity';
import { DOCUMENT_STATUS_ENUM } from './enum/document-status.enum';
import { FINAL_DOCUMENT_DIGEST_SOURCE_ENUM } from './enum/final-document-digest-source.enum';
import { SIGNATURE_TYPE_ENUM } from './enum/signature-type.enum';
import { COLLABORATOR_STATUS_ENUM } from './enum/collaborator-status.enum';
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
import { VerificationCodeService } from './verification-code.service';
import { DocumentTransactionService } from './document-transaction.service';
import { EfirmaService } from 'src/efirma/efirma.service';
import { SealDocumentUseCase } from './seal/use-cases/seal-document.use-case';
import { SealingRequestSnapshotService } from './seal/services/sealing-request-snapshot.service';
import { RegisterDocumentSealingJobUseCase } from './seal/use-cases/register-document-sealing-job.use-case';
import {} from './summary-document/signature-legal-text';
import { SummaryDocumentService } from './summary-document/summary-document.service';
import { AdvancedSummaryDocumentService } from './summary-document/advanced-summary-document.service';
import { SignatureQrService } from './services/signature-qr.service';
import { SigningLinkService } from 'src/signing-invitation/signing-link.service';
import { SignatureValidationFailedException } from './exceptions/signing-validation.exceptions';

function createMockRepository() {
  return {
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
  };
}

describe('DocumentService', () => {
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
  let accountMemberService: Record<string, jest.Mock>;
  let verificationCodeService: Record<string, jest.Mock>;
  let documentTransactionService: Record<string, jest.Mock>;
  let efirmaService: Record<string, jest.Mock>;
  let sealDocumentUseCase: Record<string, jest.Mock>;
  let summaryDocumentService: Record<string, jest.Mock>;
  let advancedSummaryDocumentService: Record<string, jest.Mock>;
  let signatureQrService: Record<string, jest.Mock>;
  let reminderSchedules: { scheduleAfterInvitation: jest.Mock };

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
      sendDocumentInvitationNotification: jest.fn(),
      sendDocumentSignedNotification: jest.fn(),
      sendDocumentCompletedToCreatorNotification: jest.fn(),
      sendDocumentRejectedNotification: jest.fn(),
      sendDocumentCancellationPendingNotification: jest.fn(),
      sendDocumentCancelledNotification: jest.fn(),
      sendVerificationCodeNotification: jest.fn(),
    };
    auditService = { create: jest.fn() };
    documentEventsProducer = {
      emitCreated: jest.fn(),
      emitSentToSign: jest.fn(),
      emitCollaboratorSigned: jest.fn(),
      emitSigned: jest.fn(),
      emitRejected: jest.fn(),
      emitCancellationRequested: jest.fn(),
      emitCancelled: jest.fn(),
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
      verificar: jest.fn().mockReturnValue({
        esValida: true,
        hashCoincide: true,
        firmaValida: true,
      }),
      calcularHashDocumento: jest.fn().mockReturnValue('hash-doc-1'),
    };
    sealDocumentUseCase = {
      create: jest.fn().mockResolvedValue({ id: 'seal-1' }),
      findByDocumentId: jest.fn().mockResolvedValue(null),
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
    reminderSchedules = {
      scheduleAfterInvitation: jest.fn().mockResolvedValue(true),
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
        { provide: ReminderScheduleService, useValue: reminderSchedules },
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
        { provide: AccountMemberService, useValue: accountMemberService },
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
        {
          provide: SealingRequestSnapshotService,
          useValue: {
            freezeSimpleSignatureRequest: jest.fn(),
            discard: jest.fn(),
          },
        },
        {
          provide: RegisterDocumentSealingJobUseCase,
          useValue: { execute: jest.fn() },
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
        // Enlace de firma real: `/access-document` salvo en documentos de integración.
        {
          provide: SigningLinkService,
          useValue: new SigningLinkService({
            issue: jest.fn(async () => ({ url: 'http://app/sign/token' })),
          } as never),
        },
      ],
    }).compile();

    service = module.get<DocumentService>(DocumentService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('validateAndSignWithEfirma: verificación de la firma producida', () => {
    const efirmaFile = (name: string) =>
      ({ originalname: name, size: 10, buffer: Buffer.from(name) }) as never;
    const input = {
      keyFile: efirmaFile('llave.key'),
      cerFile: efirmaFile('certificado.cer'),
      password: 'secreta',
    };
    const document = {
      objectKey: 'docs/d-1.pdf',
      originalHash: 'hash-doc-1',
    } as DocumentEntity;

    it('verifica la firma contra el hash del documento revisado y devuelve el resultado', async () => {
      const result = await service.validateAndSignWithEfirma(document, input);

      expect(efirmaService.verificar).toHaveBeenCalledWith(
        Buffer.from('pdf'),
        'hash-doc-1',
        'firma-base64',
        '-----BEGIN CERTIFICATE-----...',
        new Date('2026-01-01T00:00:00.000Z'),
      );
      expect(result.certificate.rfc).toBe('XAXX010101000');
    });

    it('rechaza con SIGNATURE_VALIDATION_FAILED si la firma no corresponde al documento', async () => {
      efirmaService.verificar.mockReturnValueOnce({
        esValida: false,
        hashCoincide: false,
        firmaValida: true,
      });

      await expect(
        service.validateAndSignWithEfirma(document, input),
      ).rejects.toBeInstanceOf(SignatureValidationFailedException);
    });
  });

  describe('resolveStampImage: firmante biométrico', () => {
    it('estampa un QR para la firma biométrica y no busca una rúbrica', async () => {
      const image = await service.resolveStampImage(
        { id: 'doc-1' } as never,
        {
          id: 'col-1',
          signatureType: SIGNATURE_TYPE_ENUM.BIOMETRIC,
          status: COLLABORATOR_STATUS_ENUM.SIGNED,
          account: { user: { id: 'user-1', signatureId: null } },
        } as never,
      );

      expect(image).toEqual(Buffer.from('qr-png'));
      expect(
        signatureQrService.generateAdvancedSignaturePng,
      ).toHaveBeenCalledWith(
        service.toAdvancedSignatureQrData(
          { id: 'doc-1' } as never,
          { id: 'col-1' } as never,
        ),
      );
      expect(signatureService.findOne).not.toHaveBeenCalled();
      expect(minioService.getFileInBytesFormat).not.toHaveBeenCalled();
    });

    it('no estampa un QR si el firmante todavía no ha firmado', async () => {
      const image = await service.resolveStampImage(
        { id: 'doc-1' } as never,
        {
          id: 'col-1',
          signatureType: SIGNATURE_TYPE_ENUM.BIOMETRIC,
          status: COLLABORATOR_STATUS_ENUM.PENDING,
        } as never,
      );
      expect(image).toBeNull();
      expect(
        signatureQrService.generateAdvancedSignaturePng,
      ).not.toHaveBeenCalled();
    });
  });

  /**
   * Historia "Corregir las proporciones del QR de firma biométrica": el QR biométrico es la misma
   * imagen que el de e.firma, pero sólo éste se encajaba sin deformar; el biométrico se estiraba
   * a la caja apaisada de la rúbrica. Ambos deben llegar a `mergeSignatureIntoPdf` con
   * `preserveAspectRatio`, y la rúbrica de una firma simple debe seguir llenando su caja.
   */
  describe('stampSignaturesOnto: proporciones del QR', () => {
    const document = {
      id: 'doc-1',
      objectKey: 'docs/doc-1.pdf',
      signatureCoordinates: { x: 50, y: 200, width: 200, height: 80 },
    } as never;

    /**
     * Arma un firmante ya firmado del tipo indicado.
     *
     * @param signatureType - Tipo de firma.
     * @param simpleSignature - Posiciones configuradas, o `null` para el apilado automático.
     * @returns El colaborador listo para estampar.
     * @throws Nunca lanza.
     * @example
     * signedSigner(SIGNATURE_TYPE_ENUM.BIOMETRIC);
     */
    const signedSigner = (
      signatureType: SIGNATURE_TYPE_ENUM,
      simpleSignature: unknown = null,
    ) =>
      ({
        id: `col-${signatureType}`,
        signatureType,
        status: COLLABORATOR_STATUS_ENUM.SIGNED,
        simpleSignature,
      }) as never;

    it.each([SIGNATURE_TYPE_ENUM.BIOMETRIC, SIGNATURE_TYPE_ENUM.FIEL])(
      'encaja sin deformar el QR de una firma %s apilada automáticamente',
      async (signatureType) => {
        await service.stampSignaturesOnto(document, [
          signedSigner(signatureType),
        ]);

        expect(
          documentSigningService.mergeSignatureIntoPdf,
        ).toHaveBeenCalledWith(
          Buffer.from('pdf'),
          Buffer.from('qr-png'),
          { x: 50, y: 200, width: 200, height: 80 },
          undefined,
          { preserveAspectRatio: true },
        );
      },
    );

    it('encaja sin deformar el QR biométrico en la caja que dibujó el usuario', async () => {
      await service.stampSignaturesOnto(document, [
        signedSigner(SIGNATURE_TYPE_ENUM.BIOMETRIC, {
          signatureCoordinates: [
            {
              page: 2,
              xRatio: 0.1,
              yRatio: 0.5,
              widthRatio: 0.4,
              heightRatio: 0.1,
            },
          ],
        }),
      ]);

      expect(documentSigningService.mergeSignatureIntoPdf).toHaveBeenCalledWith(
        Buffer.from('pdf'),
        Buffer.from('qr-png'),
        expect.objectContaining({ width: 240, height: 80 }),
        1,
        { preserveAspectRatio: true, normalizeSize: false },
      );
    });

    it('en un documento mixto sólo los QR se encajan; la rúbrica llena su caja', async () => {
      jest
        .spyOn(service, 'resolveStampImage')
        .mockImplementation(async (_document, collaborator) =>
          collaborator.signatureType === SIGNATURE_TYPE_ENUM.SIMPLE
            ? Buffer.from('rubrica-png')
            : Buffer.from('qr-png'),
        );

      await service.stampSignaturesOnto(document, [
        signedSigner(SIGNATURE_TYPE_ENUM.SIMPLE),
        signedSigner(SIGNATURE_TYPE_ENUM.FIEL),
        signedSigner(SIGNATURE_TYPE_ENUM.BIOMETRIC),
      ]);

      const optionsByImage =
        documentSigningService.mergeSignatureIntoPdf.mock.calls.map(
          ([, image, , , options]) => [String(image), options],
        );
      expect(optionsByImage).toEqual([
        ['rubrica-png', { preserveAspectRatio: false }],
        ['qr-png', { preserveAspectRatio: true }],
        ['qr-png', { preserveAspectRatio: true }],
      ]);
    });
  });

  it('devuelve en la consulta pública los bytes de la captura biométrica en Base64', async () => {
    const attemptRepo = {
      findOne: jest.fn().mockResolvedValue({ livenessImageKey: 'live.jpg' }),
    };
    (documentRepository as any).manager = {
      getRepository: jest.fn().mockReturnValue(attemptRepo),
    };
    const bytes = Buffer.from('captura');
    minioService.getSensitiveObject = jest.fn().mockResolvedValue(bytes);
    const result = await service.toCompletedPublicSigner('doc-1', {
      id: 'col-1',
      signatureType: SIGNATURE_TYPE_ENUM.BIOMETRIC,
      ipAddress: '127.0.0.1',
      resolvedAt: new Date('2026-01-01T00:00:00Z'),
    } as never);
    expect(result.signatureType).toBe(SIGNATURE_TYPE_ENUM.BIOMETRIC);
    expect(result.electronicSignature).toBe(
      Buffer.from('captura').toString('base64'),
    );
    expect(result.certificateSerialNumber).toBeNull();
    expect([...bytes].every((byte) => byte === 0)).toBe(true);
  });

  // Historia "Implementar la programación inicial de recordatorios": sólo una invitación aceptada
  // programa el primer recordatorio; la decisión de si aplica es de `ReminderScheduleService`.
  describe('programación del primer recordatorio tras invitar', () => {
    const document = {
      id: 'doc-1',
      fileName: 'contrato.pdf',
      createdBy: 'creator-1',
      isSequential: true,
      remindersEnabled: true,
      createdViaApiKeyId: null,
      status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
    };
    const signer = (id: string, signingOrder: number) => ({
      id,
      documentId: 'doc-1',
      colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
      status: COLLABORATOR_STATUS_ENUM.PENDING,
      signatureType: SIGNATURE_TYPE_ENUM.SIMPLE,
      signingOrder,
      email: `${id}@correo.com`,
    });

    it('notifyNextSigner programa al firmante en turno después del envío', async () => {
      collaboratorRepository.find.mockResolvedValue([
        signer('s2', 2),
        signer('s1', 1),
      ]);
      documentRepository.findOne.mockResolvedValue(document);

      await service.notifyNextSigner('doc-1');

      expect(emailService.sendDocumentPendingNotification).toHaveBeenCalled();
      expect(reminderSchedules.scheduleAfterInvitation).toHaveBeenCalledTimes(
        1,
      );
      expect(reminderSchedules.scheduleAfterInvitation).toHaveBeenCalledWith({
        documentId: 'doc-1',
        collaboratorId: 's1',
      });
    });

    it('notifyNextSigner no programa si el correo falla', async () => {
      collaboratorRepository.find.mockResolvedValue([signer('s1', 1)]);
      documentRepository.findOne.mockResolvedValue(document);
      emailService.sendDocumentPendingNotification.mockRejectedValue(
        new Error('SendGrid caído'),
      );

      await expect(service.notifyNextSigner('doc-1')).rejects.toThrow(
        'SendGrid caído',
      );
      expect(reminderSchedules.scheduleAfterInvitation).not.toHaveBeenCalled();
    });

    it('sendSimpleSignatureInvitations programa sólo las invitaciones aceptadas', async () => {
      documentRepository.findOne.mockResolvedValue({
        ...document,
        isSequential: false,
      });
      collaboratorRepository.find.mockResolvedValue([
        signer('s1', 1),
        signer('s2', 2),
      ]);
      emailService.sendDocumentInvitationNotification
        .mockRejectedValueOnce(new Error('rebotó'))
        .mockResolvedValueOnce(undefined);

      await service.sendSimpleSignatureInvitations('doc-1');

      expect(reminderSchedules.scheduleAfterInvitation).toHaveBeenCalledTimes(
        1,
      );
      expect(reminderSchedules.scheduleAfterInvitation).toHaveBeenCalledWith({
        documentId: 'doc-1',
        collaboratorId: 's2',
      });
    });
  });

  describe('findOne', () => {
    it('lanza NotFoundException si el documento no existe', async () => {
      documentRepository.findOne.mockResolvedValue(null);

      await expect(service.findOne('missing-doc')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // Historia "Visualización pública de documentos firmados mediante MinIO": esta ruta no tiene
  // ningún control de acceso (cualquiera con el UUID la puede llamar), así que el gate por
  // status === SIGNED es la única defensa contra exponer el archivo de un documento que no
  // debería ser público todavía.
  describe('getDocumentMinioURL: bucket según el estatus del documento', () => {
    it.each([
      // Firmado y con cancelación en curso sirven la versión definitiva (documento + hoja de
      // firmas) desde `finalized_documents` — ver historia "Anexar hoja existente...".
      [DOCUMENT_STATUS_ENUM.COMPLETED, BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS],
      [
        DOCUMENT_STATUS_ENUM.CANCELLATION_PENDING,
        BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
      ],
      [DOCUMENT_STATUS_ENUM.REJECTED, BUCKET_TYPES_ENUM.REJECTED_DOCUMENTS],
      [DOCUMENT_STATUS_ENUM.CANCELLED, BUCKET_TYPES_ENUM.CANCELLED_DOCUMENTS],
      [DOCUMENT_STATUS_ENUM.CREATED, BUCKET_TYPES_ENUM.CREATED_DOCUMENTS],
      [
        DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
        BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
      ],
      [DOCUMENT_STATUS_ENUM.EXPIRED, BUCKET_TYPES_ENUM.CREATED_DOCUMENTS],
    ])('status=%s resuelve el bucket %s', async (status, expectedBucket) => {
      documentRepository.findOne.mockResolvedValue({
        id: 'doc-1',
        fileName: 'contrato.pdf',
        status,
        objectKey: 'object-key-1',
      });

      await service.getDocumentMinioURL('doc-1');

      expect(minioService.getFile).toHaveBeenCalledWith(
        'object-key-1',
        expectedBucket,
      );
    });

    it('nunca sirve el documento original cuando el documento ya está firmado', async () => {
      documentRepository.findOne.mockResolvedValue({
        id: 'doc-1',
        fileName: 'contrato.pdf',
        status: DOCUMENT_STATUS_ENUM.COMPLETED,
        objectKey: 'object-key-1',
      });

      await service.getDocumentMinioURL('doc-1');

      expect(minioService.getFile).not.toHaveBeenCalledWith(
        'object-key-1',
        BUCKET_TYPES_ENUM.CREATED_DOCUMENTS,
      );
    });

    /**
     * Historia "Actualizar el previsualizador con el avance de firmas": el estatus por sí solo no
     * alcanza para decidir qué versión sirve un documento PENDING — depende de si ya firmó
     * alguien. Es la única excepción a STATUS_BUCKET_MAP.
     */
    it.each([
      [0, BUCKET_TYPES_ENUM.CREATED_DOCUMENTS],
      [undefined, BUCKET_TYPES_ENUM.CREATED_DOCUMENTS],
      [1, BUCKET_TYPES_ENUM.PARTIALLY_SIGNED_DOCUMENTS],
      [3, BUCKET_TYPES_ENUM.PARTIALLY_SIGNED_DOCUMENTS],
    ])(
      'pendiente con completedSignersCount=%s resuelve el bucket %s',
      async (completedSignersCount, expectedBucket) => {
        documentRepository.findOne.mockResolvedValue({
          id: 'doc-1',
          fileName: 'contrato.pdf',
          status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
          objectKey: 'object-key-1',
          completedSignersCount,
        });

        await service.getDocumentMinioURL('doc-1');

        expect(minioService.getFile).toHaveBeenCalledWith(
          'object-key-1',
          expectedBucket,
        );
      },
    );

    /**
     * Historia "Descargar documentos usando el nombre del archivo en lugar del ID".
     *
     * La descarga y la previsualización salen de esta misma ruta y sólo se diferencian en el
     * nombre con el que baja el archivo. El nombre lo pone el backend desde `file_name`: es el
     * dato guardado, y así ninguna pantalla puede bautizar el archivo por su cuenta.
     */
    describe('nombre del archivo descargado', () => {
      beforeEach(() => {
        documentRepository.findOne.mockResolvedValue({
          id: 'doc-1',
          fileName: 'Contrato de servicios.pdf',
          status: DOCUMENT_STATUS_ENUM.COMPLETED,
          objectKey: 'object-key-1',
        });
      });

      it('con asAttachment, pide el archivo con el nombre del documento', async () => {
        await service.getDocumentMinioURL('doc-1', { asAttachment: true });

        expect(minioService.getFile).toHaveBeenCalledWith(
          'object-key-1',
          BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
          undefined,
          'Contrato de servicios.pdf',
        );
      });

      /**
       * El visor consume esta misma ruta: una cabecera `attachment` haría que el PDF se descargue
       * en lugar de mostrarse dentro de la pantalla de detalle.
       */
      it('sin asAttachment, no manda ningún nombre de descarga', async () => {
        await service.getDocumentMinioURL('doc-1');

        expect(minioService.getFile).toHaveBeenCalledWith(
          'object-key-1',
          BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
        );
      });

      /** El ID es justamente lo que se dejó de usar como nombre visible. */
      it('nunca nombra el archivo con la clave del objeto ni con el ID', async () => {
        await service.getDocumentMinioURL('doc-1', { asAttachment: true });

        const [, , , downloadName] = minioService.getFile.mock.calls.at(-1)!;
        expect(downloadName).not.toBe('object-key-1');
        expect(downloadName).not.toBe('doc-1');
      });
    });

    // La vista previa solo aplica mientras se está firmando: un documento ya firmado, rechazado o
    // cancelado tiene su propia versión definitiva y no debe caer nunca en el bucket de avance.
    it.each([
      DOCUMENT_STATUS_ENUM.COMPLETED,
      DOCUMENT_STATUS_ENUM.REJECTED,
      DOCUMENT_STATUS_ENUM.CANCELLED,
    ])('status=%s nunca sirve la vista previa del avance', async (status) => {
      documentRepository.findOne.mockResolvedValue({
        id: 'doc-1',
        fileName: 'contrato.pdf',
        status,
        objectKey: 'object-key-1',
        completedSignersCount: 2,
      });

      await service.getDocumentMinioURL('doc-1');

      expect(minioService.getFile).not.toHaveBeenCalledWith(
        'object-key-1',
        BUCKET_TYPES_ENUM.PARTIALLY_SIGNED_DOCUMENTS,
      );
    });
  });
  describe('huella del PDF final (final_document_digest)', () => {
    const FINAL_PDF = Buffer.from('pdf-con-hoja-anexada');
    const FINAL_DIGEST = createHash('sha256').update(FINAL_PDF).digest('hex');

    function signedDocumentEntity() {
      return {
        id: 'doc-1',
        objectKey: 'doc-1.pdf',
        fileName: 'contrato.pdf',
        createdBy: 'creator-1',
        totalPages: 3,
        status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
        sealingPendingAt: null,
      } as unknown as DocumentEntity;
    }

    function signer(signatureType: SIGNATURE_TYPE_ENUM) {
      return {
        id: `col-${signatureType}`,
        colaboratorType: 'SIGNER',
        signatureType,
        status: COLLABORATOR_STATUS_ENUM.SIGNED,
        advancedSignature: null,
      } as unknown as CollaboratorEntity;
    }

    /**
     * Transacción simulada que registra lo que se guardó con cada repositorio y lo que se insertó en
     * el historial de huellas (`insert().into(…).values(…).orIgnore()`).
     */
    function mockCloseTransaction(
      update = jest.fn(
        async (): Promise<{ affected: number }> => ({
          affected: 1,
        }),
      ),
    ) {
      const saved: { entity: unknown; value: any }[] = [];
      const inserted: { entity: unknown; value: any; orIgnore: boolean }[] = [];
      const manager = {
        getRepository: (entity: unknown) => ({
          save: jest.fn(async (value: any) => {
            // Copia: la prueba mira el documento TAL COMO se guardó.
            saved.push({ entity, value: { ...value } });
            return value;
          }),
          update,
        }),
        createQueryBuilder: () => {
          const row = { entity: undefined as unknown, value: undefined as any };
          const builder = {
            insert: () => builder,
            into: (entity: unknown) => ((row.entity = entity), builder),
            values: (value: unknown) => ((row.value = value), builder),
            orIgnore: () => builder,
            execute: jest.fn(async () => {
              inserted.push({ ...row, orIgnore: true });
            }),
          };
          return builder;
        },
      };
      Object.assign(saved, { inserted, update });
      (documentRepository as any).manager = {
        transaction: jest.fn(async (work: (m: unknown) => unknown) =>
          work(manager),
        ),
      };
      return saved;
    }

    beforeEach(() => {
      jest
        .spyOn(service, 'stampSignaturesOnto')
        .mockResolvedValue(Buffer.from('pdf-firmado'));
      jest.spyOn(service, 'sendCompletionEmails').mockResolvedValue(undefined);
      jest
        .spyOn(service as any, 'freezeSimpleSealingRequest')
        .mockResolvedValue({ frozenRequest: null, blocker: null });
      (service as any).registerSealingJob.execute.mockResolvedValue({
        job: { status: 'PENDING', requestObjectKey: null },
      });
    });

    it('attachSignaturesSheet devuelve el SHA-256 de los bytes que sube a finalized_documents', async () => {
      const digest = await service.attachSignaturesSheet(
        signedDocumentEntity(),
        [signer(SIGNATURE_TYPE_ENUM.SIMPLE)],
        Buffer.from('pdf-firmado'),
        'Firmante',
      );

      const [uploaded] = minioService.uploadPdfAObject.mock.calls[0];
      expect(digest).toBe(
        createHash('sha256').update(uploaded.file).digest('hex'),
      );
      expect(digest).toBe(FINAL_DIGEST);
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
      // No es el hash del PDF antes de la hoja.
      expect(digest).not.toBe(
        createHash('sha256').update(Buffer.from('pdf-firmado')).digest('hex'),
      );
    });

    it('un byte distinto en el PDF final da otro digest', async () => {
      documentSigningService.appendPdfPages.mockResolvedValue(
        Buffer.from('pdf-con-hoja-anexadA'),
      );

      const digest = await service.attachSignaturesSheet(
        signedDocumentEntity(),
        [signer(SIGNATURE_TYPE_ENUM.SIMPLE)],
        Buffer.from('pdf-firmado'),
        'Firmante',
      );

      expect(digest).not.toBe(FINAL_DIGEST);
    });

    /**
     * Historias "Mostrar la hoja de evidencia solo después del sellado" y "Registrar evidencia para
     * Verify al completar la certificación": con sellado pendiente se publica SÓLO el documento con
     * las firmas, y su huella NO se registra (criterio 1: Verify no reconoce el PDF entregado antes
     * del sellado). Ni `final_document_digest` ni el historial `document_final_digests`.
     */
    const SIGNED_PDF = Buffer.from('pdf-firmado');
    const SIGNED_DIGEST = createHash('sha256').update(SIGNED_PDF).digest('hex');

    it.each([
      ['firma avanzada', SIGNATURE_TYPE_ENUM.FIEL],
      ['firma simple', SIGNATURE_TYPE_ENUM.SIMPLE],
      ['firma biométrica', SIGNATURE_TYPE_ENUM.BIOMETRIC],
    ])(
      '%s: el cierre publica el documento firmado sin hoja de sellado y no registra su huella para Verify',
      async (_, signatureType) => {
        (service as any).sealingRequestSnapshots.freezeBiometricRequest = jest
          .fn()
          .mockResolvedValue({ objectKey: 'snapshot', hash: 'hash' });
        const saved = mockCloseTransaction();
        const document = signedDocumentEntity();
        const last = signer(signatureType);

        await service.finalizeSignedDocument(document, [last], last);

        // Ninguna hoja: ni se genera ni se anexa.
        expect(documentSigningService.appendPdfPages).not.toHaveBeenCalled();
        expect(
          summaryDocumentService.generateSummaryPdf,
        ).not.toHaveBeenCalled();
        expect(
          advancedSummaryDocumentService.generateAdvancedSummaryPdf,
        ).not.toHaveBeenCalled();
        // Lo publicado en finalized_documents son exactamente los bytes firmados.
        const finalizedUpload = minioService.uploadPdfAObject.mock.calls.find(
          ([, bucket]) => bucket === BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
        );
        expect(finalizedUpload?.[0].file).toEqual(SIGNED_PDF);
        expect(finalizedUpload?.[3]).toBe('doc-1.pdf');

        const savedDocument = saved.find(
          ({ entity }) => entity === DocumentEntity,
        )?.value;
        expect(savedDocument).toEqual(
          expect.objectContaining({
            status: DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
            finalDocumentDigest: null,
          }),
        );
        expect((saved as any).inserted).toEqual([]);
      },
    );

    it('si el trabajo nace bloqueado (CERTIFICATION_FAILED) también publica sólo el documento firmado', async () => {
      (service as any).registerSealingJob.execute.mockResolvedValue({
        job: { status: 'RECONCILIATION_REQUIRED', requestObjectKey: null },
      });
      const saved = mockCloseTransaction();
      const last = signer(SIGNATURE_TYPE_ENUM.SIMPLE);

      await service.finalizeSignedDocument(
        signedDocumentEntity(),
        [last],
        last,
      );

      expect(documentSigningService.appendPdfPages).not.toHaveBeenCalled();
      expect(
        saved.find(({ entity }) => entity === DocumentEntity)?.value,
      ).toEqual(
        expect.objectContaining({
          status: DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED,
          finalDocumentDigest: null,
        }),
      );
      // Requiere atención: sigue sin huella para Verify hasta completar la certificación.
      expect((saved as any).inserted).toEqual([]);
    });

    /**
     * Sin contrato de sellado (una mezcla de tipos de firma) no habrá constancia que esperar: el
     * documento termina `COMPLETED` y la hoja de evidencia se anexa al cerrar, como siempre.
     */
    it('sin contrato de sellado anexa la hoja al cerrar y guarda la huella de esa versión', async () => {
      const saved = mockCloseTransaction();
      const simple = signer(SIGNATURE_TYPE_ENUM.SIMPLE);
      const advanced = signer(SIGNATURE_TYPE_ENUM.FIEL);

      await service.finalizeSignedDocument(
        signedDocumentEntity(),
        [simple, advanced],
        advanced,
      );

      expect(documentSigningService.appendPdfPages).toHaveBeenCalledWith(
        SIGNED_PDF,
        expect.any(Buffer),
      );
      expect(
        (service as any).registerSealingJob.execute,
      ).not.toHaveBeenCalled();
      expect(
        saved.find(({ entity }) => entity === DocumentEntity)?.value,
      ).toEqual(
        expect.objectContaining({
          status: DOCUMENT_STATUS_ENUM.COMPLETED,
          finalDocumentDigest: FINAL_DIGEST,
        }),
      );
      expect((saved as any).inserted).toEqual([
        expect.objectContaining({
          value: expect.objectContaining({ digest: FINAL_DIGEST }),
        }),
      ]);
    });

    it('el correo de cierre adjunta la versión publicada en finalized_documents', async () => {
      documentRepository.findOne.mockResolvedValue(signedDocumentEntity());
      collaboratorRepository.find.mockResolvedValue([]);
      (service.sendCompletionEmails as jest.Mock).mockRestore();

      await service.sendCompletionEmails('doc-1');

      expect(minioService.getFileInBytesFormat).toHaveBeenCalledWith(
        'doc-1.pdf',
        BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
      );
    });

    /**
     * Al terminar el sellado se publica la versión con la hoja de sellos y la constancia, sobre el
     * MISMO PDF firmado que se publicó al cerrar. Sólo ESA versión entra al historial y a
     * `final_document_digest`: la del cierre nunca se registró, así que Verify sólo reconoce la
     * certificada.
     */
    it('tras el sellado publica la hoja con la constancia y registra sólo la huella de esa versión', async () => {
      const saved = mockCloseTransaction();
      const document = signedDocumentEntity();
      const last = signer(SIGNATURE_TYPE_ENUM.SIMPLE);

      await service.finalizeSignedDocument(document, [last], last);
      // Lo que hace `RefreshSealedDocumentEvidenceService` en `UPDATING_EVIDENCE_PDF`.
      const sealedAt = new Date('2026-12-11T12:00:00.000Z');
      const sealedDigest = await service.attachSignaturesSheet(
        document,
        [last],
        SIGNED_PDF,
        'Firmante',
        {
          sealedAt,
          integrityEvidence: {
            certificateSubjectCommonName: 'PSC Prueba',
            certificateSerialNumber: '0123',
          },
        } as never,
      );
      await service.persistFinalDocumentDigest('doc-1', sealedDigest);

      const [sheetInfo] =
        summaryDocumentService.generateSummaryPdf.mock.calls[0];
      expect(sheetInfo.conservationRecord).toEqual({
        tsaCertificate: 'PSC Prueba',
        serialNumber: '0123',
        issuedAt: sealedAt,
      });
      expect(documentSigningService.appendPdfPages).toHaveBeenCalledWith(
        SIGNED_PDF,
        expect.any(Buffer),
      );
      const finalizedFiles = minioService.uploadPdfAObject.mock.calls
        .filter(
          ([, bucket]) => bucket === BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS,
        )
        .map(([file]) => file.file);
      expect(finalizedFiles).toEqual([SIGNED_PDF, FINAL_PDF]);

      expect(sealedDigest).toBe(FINAL_DIGEST);
      expect(sealedDigest).not.toBe(SIGNED_DIGEST);
      expect(
        (saved as any).inserted.map(({ value }: any) => [
          value.digest,
          value.source,
        ]),
      ).toEqual([
        [FINAL_DIGEST, FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.EVIDENCE_UPDATED],
      ]);
      expect((saved as any).update).toHaveBeenCalledWith(
        { id: 'doc-1' },
        { finalDocumentDigest: FINAL_DIGEST },
      );
    });

    /**
     * Estado al recibir la última firma: depende de si el documento requiere certificación y de
     * cómo nació su trabajo de sellado.
     */
    describe('estado al cerrar', () => {
      it('con firma biométrica registra el trabajo y deja el documento pendiente de certificación', async () => {
        const saved = mockCloseTransaction();
        const last = signer(SIGNATURE_TYPE_ENUM.BIOMETRIC);
        (service as any).sealingRequestSnapshots.freezeBiometricRequest = jest
          .fn()
          .mockResolvedValue({ objectKey: 'snapshot', hash: 'hash' });

        await service.finalizeSignedDocument(
          signedDocumentEntity(),
          [last],
          last,
        );

        expect(
          (service as any).registerSealingJob.execute,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            sealType: 'BIOMETRIC',
            request: { objectKey: 'snapshot', hash: 'hash' },
          }),
          expect.anything(),
        );
        expect(
          saved.find(({ entity }) => entity === DocumentEntity)?.value,
        ).toEqual(
          expect.objectContaining({
            status: DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
          }),
        );
      });

      it.each([
        ['RECONCILIATION_REQUIRED', DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED],
        ['COMPLETED', DOCUMENT_STATUS_ENUM.COMPLETED],
        ['RETRY_SCHEDULED', DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING],
      ])(
        'con un trabajo en %s, el documento queda en %s',
        async (jobStatus, expected) => {
          (service as any).registerSealingJob.execute.mockResolvedValue({
            job: { status: jobStatus, requestObjectKey: null },
          });
          const saved = mockCloseTransaction();
          const last = signer(SIGNATURE_TYPE_ENUM.FIEL);

          await service.finalizeSignedDocument(
            signedDocumentEntity(),
            [last],
            last,
          );

          expect(
            saved.find(({ entity }) => entity === DocumentEntity)?.value.status,
          ).toBe(expected);
        },
      );
    });

    it('si la versión firmada no se puede publicar, el documento no se cierra', async () => {
      const saved = mockCloseTransaction();
      minioService.uploadPdfAObject.mockImplementation(
        async (_file: unknown, bucket: BUCKET_TYPES_ENUM) => {
          if (bucket === BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS) {
            throw new Error('minio caído');
          }
        },
      );
      const document = signedDocumentEntity();
      const last = signer(SIGNATURE_TYPE_ENUM.FIEL);

      await expect(
        service.finalizeSignedDocument(document, [last], last),
      ).rejects.toThrow();
      expect([...saved]).toEqual([]);
      expect((saved as any).inserted).toEqual([]);
      expect(
        (documentRepository as any).manager.transaction,
      ).not.toHaveBeenCalled();
    });

    it('hasFinalDocumentDigest busca la huella en el historial, con el origen si se pide', async () => {
      const exists = jest.fn().mockResolvedValue(true);
      const getRepository = jest.fn().mockReturnValue({ exists });
      (documentRepository as any).manager = { getRepository };

      await expect(
        service.hasFinalDocumentDigest(
          'doc-1',
          FINAL_DIGEST,
          FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.EVIDENCE_UPDATED,
        ),
      ).resolves.toBe(true);
      await service.hasFinalDocumentDigest('doc-1', FINAL_DIGEST);

      expect(getRepository).toHaveBeenCalledWith(DocumentFinalDigestEntity);
      expect(exists.mock.calls).toEqual([
        [
          {
            where: {
              documentId: 'doc-1',
              digest: FINAL_DIGEST,
              source: FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.EVIDENCE_UPDATED,
            },
          },
        ],
        [{ where: { documentId: 'doc-1', digest: FINAL_DIGEST } }],
      ]);
    });

    it('persistFinalDocumentDigest reemplaza la versión vigente y la agrega al historial', async () => {
      const saved = mockCloseTransaction() as any;

      await service.persistFinalDocumentDigest('doc-1', FINAL_DIGEST);

      expect(saved.update).toHaveBeenCalledWith(
        { id: 'doc-1' },
        { finalDocumentDigest: FINAL_DIGEST },
      );
      expect(saved.inserted).toEqual([
        expect.objectContaining({
          entity: DocumentFinalDigestEntity,
          value: {
            documentId: 'doc-1',
            digest: FINAL_DIGEST,
            source: FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.EVIDENCE_UPDATED,
          },
        }),
      ]);
    });

    it('persistFinalDocumentDigest registra el origen indicado (backfill)', async () => {
      const saved = mockCloseTransaction() as any;

      await service.persistFinalDocumentDigest(
        'doc-1',
        FINAL_DIGEST,
        FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.BACKFILL,
      );

      expect(saved.inserted[0].value.source).toBe(
        FINAL_DOCUMENT_DIGEST_SOURCE_ENUM.BACKFILL,
      );
    });

    it('persistFinalDocumentDigest falla sin tocar el historial si el documento no existe', async () => {
      const saved = mockCloseTransaction(
        jest.fn(async () => ({ affected: 0 })),
      ) as any;

      await expect(
        service.persistFinalDocumentDigest('doc-1', FINAL_DIGEST),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(saved.inserted).toEqual([]);
    });
  });
});
