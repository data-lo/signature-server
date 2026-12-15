import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { AuditService } from './audit.service';
import { AuditAction, AuditDocument } from './schema/audit-document';
import { HashService } from '../common/hash/hash.service';

describe('AuditService', () => {
  let service: AuditService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuditService,
        {
          provide: getModelToken(AuditDocument.name),
          useValue: {
            findOne: jest.fn(),
            find: jest.fn(),
            create: jest.fn(),
            countDocuments: jest.fn(),
            findById: jest.fn(),
          },
        },
        {
          provide: HashService,
          useValue: {
            generateRegistryHash: jest.fn(),
            generateCiperHash: jest.fn(),
            reverseCiperHash: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<AuditService>(AuditService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  /**
   * Historia "Registrar la modalidad de firma del colaborador": los eventos nuevos llevan
   * `signingMode`; los anteriores conservan `signingAuthorization` con sus valores viejos. Se
   * comprueba con el cifrado y los hashes reales, contra un "Mongo" en memoria, que los dos se
   * siguen leyendo y verificando en la misma cadena.
   */
  describe('modalidad de firma en eventos nuevos y anteriores', () => {
    const DOCUMENT_ID = 'doc-1';
    let stored: Record<string, any>[];
    let realService: AuditService;
    let hashService: HashService;

    /** Rehace la verificación que haría un auditor externo sobre el registro descifrado. */
    const verify = async (decrypted: Record<string, any>) => {
      const { integrityHash, chainHash, previousChainHash, ...recordData } =
        decrypted;
      const chainContent = { ...recordData, integrityHash, previousChainHash };
      return {
        integrity:
          (await hashService.generateRegistryHash(recordData)) ===
          integrityHash,
        chain:
          (await hashService.generateRegistryHash(chainContent)) === chainHash,
      };
    };

    beforeEach(() => {
      process.env.CIPHER_SECRET ??= 'clave-de-pruebas';
      stored = [];
      hashService = new HashService();
      const model = {
        findOne: jest.fn(() => ({
          sort: () => ({ lean: async () => stored.at(-1) ?? null }),
        })),
        create: jest.fn(async (record: Record<string, any>) => {
          stored.push(record);
        }),
      };
      realService = new AuditService(model as never, hashService);
    });

    const signedEvent = (fields: Record<string, string>) =>
      ({
        documentId: DOCUMENT_ID,
        operation: AuditAction.DOCUMENT_SIGNED,
        ipAddress: '10.0.0.1',
        signedAt: '2026-12-01T10:00:00.000Z',
        ...fields,
      }) as never;

    it('el evento anterior se lee tal cual se guardó y su cadena sigue verificando', async () => {
      // Así se registraba antes de la migración: mismo servicio, con el nombre y valor viejos.
      await realService.create(
        signedEvent({ signingAuthorization: 'GUEST_EMAIL_OTP' }),
      );
      await realService.create(signedEvent({ signingMode: 'WITH_ACCOUNT' }));

      const [legacy, current] = await Promise.all(
        stored.map((record) => realService.decrypt(record as never)),
      );

      expect(legacy.signingAuthorization).toBe('GUEST_EMAIL_OTP');
      expect(legacy.signingMode).toBeUndefined();
      expect(current.signingMode).toBe('WITH_ACCOUNT');
      expect(current.signingAuthorization).toBeUndefined();
      expect(current.previousChainHash).toBe(legacy.chainHash);
      expect(await verify(legacy)).toEqual({ integrity: true, chain: true });
      expect(await verify(current)).toEqual({ integrity: true, chain: true });
    });
  });
});
