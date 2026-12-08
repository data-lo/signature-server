import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

import { parseRetryAfter, SealApiService } from './seal-api.service';
import { SealDocumentDto } from '../dto/seal-document.dto';
import { SimpleSignatureDTO } from '../dto/simple-signature.dto';
import { SealDocumentResponse } from '../interfaces/seal-document-response.interface';
import {
  SealProviderConfigurationException,
  SealProviderResponseException,
  SealProviderTimeoutException,
  SealProviderUnavailableException,
  SealIdempotencyConflictException,
  SealOperationInProgressException,
  SealReconciliationRequiredException,
} from '../exceptions/seal.exceptions';
import { IDENTITY_DOCUMENT_TYPE_ENUM } from 'src/user/enums/identity-document-type.enum';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const SEAL_CONFIG: Record<string, string> = {
  SEAL_SERVICE_URL: 'http://seal-service:3002',
  SEAL_SERVICE_API_KEY: 'api-key-de-prueba',
};

const DTO: SealDocumentDto = {
  documentId: '2b3d9c2e-6d4a-4f6f-9f4e-0b9f1d2a3c4d',
  originalHash: 'hash-original',
  signatures: [
    {
      signatureBase64: 'firma-en-base64',
      algorithm: 'sha256',
      signedAt: '2026-08-13T18:45:56.000Z',
      certificate: {
        rfc: 'PEAJ800101XXX',
        name: 'JUAN PEREZ',
        issuer: 'SERVICIO DE ADMINISTRACION TRIBUTARIA',
        serialNumber: '00001000000512345678',
        certificateNumber: '30001000000500003416',
        certificatePem:
          '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----',
      },
      ocspEvidence: {
        status: 'good',
        verifiedAt: '2026-08-13T18:45:56.000Z',
        ocspResponse: 'respuesta-ocsp-en-base64',
        ocspUrl: 'https://cfdi.sat.gob.mx/edofiel',
      },
    },
  ],
};

const RESPONSE: SealDocumentResponse = {
  documentId: DTO.documentId,
  hashHex: 'abc123',
  hashAlgorithm: 'sha256',
  hashVersion: 'v1',
  canonicalString: 'v1||13:hash-original|5:doc-1',
  sealedAt: '2026-08-13T19:00:00.000Z',
  timeStamp: {
    status: true,
    hashProcessed: 'abc123',
    fileBase64: 'tsr-en-base64',
    uuid: 'ts-uuid',
  },
  nom151: {
    status: true,
    hashProcessed: 'abc123',
    file: 'nom151-en-base64',
    uuid: 'nom-uuid',
    pdfFile: 'pdf-en-base64',
  },
};

/** Documento de firma simple ya completo, con un firmante. */
const SIMPLE_DTO: SimpleSignatureDTO = {
  documentId: '2b3d9c2e-6d4a-4f6f-9f4e-0b9f1d2a3c4d',
  originalHash: 'hash-original',
  signedHash: 'hash-firmado',
  signatures: [
    {
      curp: 'RAMJ850101MDFXXX01',
      identityDocumentType: IDENTITY_DOCUMENT_TYPE_ENUM.NATIONAL_ID,
      email: 'firmante@example.com',
      name: 'Juana',
      lastName: 'Ramírez Soto',
      signedAt: '2026-08-20T15:04:05.000Z',
      verificationData: {
        code: '123456',
        verificationMethod: 'EMAIL_OTP',
        usedAt: '2026-08-20T15:03:00.000Z',
      },
      signatureMedia: {
        signatureImage: 'iVBORw0KGgo=',
        identityDocumentFrontImage: '/9j/4AAQ-anverso',
        identityDocumentBackImage: '/9j/4AAQ-reverso',
      },
    },
  ],
};

/** Reproduce la forma que `axios.isAxiosError` reconoce, sin depender de la red. */
function axiosError(
  partial: {
    status?: number;
    code?: string;
    data?: unknown;
    headers?: Record<string, string>;
  } = {},
): unknown {
  return {
    isAxiosError: true,
    code: partial.code,
    response: partial.status
      ? {
          status: partial.status,
          data: partial.data,
          headers: partial.headers ?? {},
        }
      : undefined,
    message: 'fallo simulado',
  };
}

describe('SealApiService', () => {
  let service: SealApiService;
  let configValues: Record<string, string>;

  beforeEach(async () => {
    jest.clearAllMocks();
    configValues = { ...SEAL_CONFIG };
    mockedAxios.isAxiosError.mockImplementation(
      (error: unknown): error is never =>
        Boolean((error as { isAxiosError?: boolean })?.isAxiosError),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SealApiService,
        {
          provide: ConfigService,
          useValue: { get: jest.fn((key: string) => configValues[key]) },
        },
      ],
    }).compile();

    service = module.get(SealApiService);
  });

  it('manda el arreglo de firmas con el documentId y autentica con la API key en x-api-key', async () => {
    mockedAxios.post.mockResolvedValue({ data: RESPONSE });

    const result = await service.generateDocumentSeals(DTO);

    expect(mockedAxios.post).toHaveBeenCalledWith(
      'http://seal-service:3002/seal/signature',
      DTO,
      expect.objectContaining({
        headers: {
          'x-api-key': 'api-key-de-prueba',
          'Idempotency-Key': `signature-server:document:${DTO.documentId}:v1`,
        },
      }),
    );
    expect(result).toEqual(RESPONSE);
  });

  describe('firmas simples', () => {
    it('manda el DTO a /seal/simple-signature con la API key', async () => {
      mockedAxios.post.mockResolvedValue({ status: 200, data: RESPONSE });

      await service.sendSimpleSignatures(SIMPLE_DTO);

      expect(mockedAxios.post).toHaveBeenCalledWith(
        'http://seal-service:3002/seal/simple-signature',
        SIMPLE_DTO,
        expect.objectContaining({
          headers: {
            'x-api-key': 'api-key-de-prueba',
            'Idempotency-Key': `signature-server:document:${SIMPLE_DTO.documentId}:v1`,
          },
        }),
      );
    });

    it('conserva el estado original y el Retry-After de un 429', async () => {
      mockedAxios.post.mockRejectedValue(
        axiosError({ status: 429, headers: { 'retry-after': '90' } }),
      );

      const error = await service
        .sendSimpleSignatures(SIMPLE_DTO)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(SealProviderResponseException);
      expect(error).toEqual(
        expect.objectContaining({ upstreamStatus: 429, retryAfterMs: 90_000 }),
      );
    });

    it('rechaza una respuesta incompleta, igual que la avanzada', async () => {
      mockedAxios.post.mockResolvedValue({ status: 200, data: {} });

      await expect(
        service.sendSimpleSignatures(SIMPLE_DTO),
      ).rejects.toBeInstanceOf(SealProviderResponseException);
    });

    it('sin configuración, falla sin llegar a llamar al proveedor', async () => {
      configValues = {};

      await expect(
        service.sendSimpleSignatures(SIMPLE_DTO),
      ).rejects.toBeInstanceOf(SealProviderConfigurationException);
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it.each([
      [
        'un error HTTP',
        axiosError({ status: 500 }),
        SealProviderResponseException,
      ],
      [
        'un timeout',
        axiosError({ code: 'ETIMEDOUT' }),
        SealProviderTimeoutException,
      ],
      [
        'un fallo de conexión',
        axiosError({ code: 'ECONNREFUSED' }),
        SealProviderUnavailableException,
      ],
    ])(
      'traduce %s a su excepción de dominio',
      async (_caso, error, expected) => {
        mockedAxios.post.mockRejectedValue(error);

        await expect(
          service.sendSimpleSignatures(SIMPLE_DTO),
        ).rejects.toBeInstanceOf(expected);
      },
    );

    it('no registra datos personales ni la rúbrica cuando el proveedor falla', async () => {
      const logged: string[] = [];
      const loggerSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation((message: unknown) => {
          logged.push(String(message));
        });
      mockedAxios.post.mockRejectedValue(axiosError({ status: 400 }));

      await expect(service.sendSimpleSignatures(SIMPLE_DTO)).rejects.toThrow();

      const registrado = logged.join(' ');
      expect(registrado).toContain(SIMPLE_DTO.documentId);
      for (const dato of [
        'RAMJ850101MDFXXX01',
        'firmante@example.com',
        'Juana',
        '123456',
        'iVBORw0KGgo=',
      ]) {
        expect(registrado).not.toContain(dato);
      }

      // Se restaura para no dejar silenciado el logger del resto del archivo.
      loggerSpy.mockRestore();
    });
  });

  it('normaliza la barra final de SEAL_SERVICE_URL para no armar una ruta con doble slash', async () => {
    configValues.SEAL_SERVICE_URL = 'http://seal-service:3002/';
    mockedAxios.post.mockResolvedValue({ data: RESPONSE });

    await service.generateDocumentSeals(DTO);

    expect(mockedAxios.post).toHaveBeenCalledWith(
      'http://seal-service:3002/seal/signature',
      expect.anything(),
      expect.anything(),
    );
  });

  it('sin configuración, falla con un error explícito y sin llegar a llamar al proveedor', async () => {
    configValues = {};

    await expect(service.generateDocumentSeals(DTO)).rejects.toBeInstanceOf(
      SealProviderConfigurationException,
    );
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it('traduce un error HTTP del proveedor a SealProviderResponseException', async () => {
    mockedAxios.post.mockRejectedValue(axiosError({ status: 401 }));

    await expect(service.generateDocumentSeals(DTO)).rejects.toBeInstanceOf(
      SealProviderResponseException,
    );
  });

  it('traduce un timeout a SealProviderTimeoutException', async () => {
    mockedAxios.post.mockRejectedValue(axiosError({ code: 'ECONNABORTED' }));

    await expect(service.generateDocumentSeals(DTO)).rejects.toBeInstanceOf(
      SealProviderTimeoutException,
    );
  });

  it('traduce un fallo de conexión a SealProviderUnavailableException', async () => {
    mockedAxios.post.mockRejectedValue(axiosError({ code: 'ECONNREFUSED' }));

    await expect(service.generateDocumentSeals(DTO)).rejects.toBeInstanceOf(
      SealProviderUnavailableException,
    );
  });

  it.each([['hashHex'], ['canonicalString'], ['timeStamp'], ['nom151']])(
    'rechaza la respuesta si le falta %s, en vez de dejar que reviente después como error de constraint',
    async (missingField) => {
      // Todos estos terminan en columnas NOT NULL de document_seals: sin esta comprobación, una
      // respuesta incompleta falla más tarde, como un error de Postgres que no dice nada del
      // origen real. `canonicalString` además es lo único que permite reconstruir el hash sellado.
      const incomplete = { ...RESPONSE };
      delete incomplete[missingField as keyof SealDocumentResponse];
      mockedAxios.post.mockResolvedValue({ data: incomplete });

      await expect(service.generateDocumentSeals(DTO)).rejects.toBeInstanceOf(
        SealProviderResponseException,
      );
    },
  );

  it('detecta un cambio de contrato del proveedor (p. ej. que renombre hashHex) en vez de guardar un hash vacío', async () => {
    const { hashHex, ...sinHashHex } = RESPONSE;
    mockedAxios.post.mockResolvedValue({
      data: { ...sinHashHex, signHashHex: hashHex },
    });

    await expect(service.generateDocumentSeals(DTO)).rejects.toBeInstanceOf(
      SealProviderResponseException,
    );
  });
  /**
   * Historia "Implementar idempotencia y recuperación de resultados en Seal Service": cada envío
   * lleva la clave estable del documento, y el contrato de Seal Service se traduce a excepciones
   * que distinguen "sigue en proceso", "el payload cambió" y "resultado incierto".
   */
  describe('idempotencia', () => {
    it('repetir el envío usa la misma clave y el mismo payload', async () => {
      mockedAxios.post.mockResolvedValue({ status: 200, data: RESPONSE });

      await service.generateDocumentSeals(DTO);
      await service.generateDocumentSeals(DTO);

      const [first, second] = mockedAxios.post.mock.calls;
      expect(second[1]).toEqual(first[1]);
      expect(second[2]!.headers).toEqual(first[2]!.headers);
    });

    it('ordena las firmas de forma estable, sin importar el orden en que llegaron', async () => {
      mockedAxios.post.mockResolvedValue({ status: 200, data: RESPONSE });
      const second = {
        ...DTO.signatures[0],
        signatureBase64: 'otra-firma',
        certificate: { ...DTO.signatures[0].certificate, rfc: 'AAAA010101AAA' },
      };

      await service.generateDocumentSeals({
        ...DTO,
        signatures: [DTO.signatures[0], second],
      });
      await service.generateDocumentSeals({
        ...DTO,
        signatures: [second, DTO.signatures[0]],
      });

      const [first, again] = mockedAxios.post.mock.calls;
      expect(again[1]).toEqual(first[1]);
      expect(
        (first[1] as SealDocumentDto).signatures.map(
          ({ certificate }) => certificate.rfc,
        ),
      ).toEqual(['AAAA010101AAA', DTO.signatures[0].certificate.rfc]);
    });

    it('un 202 significa que sigue en proceso, sin otra emisión', async () => {
      mockedAxios.post.mockResolvedValue({
        status: 202,
        data: { status: 'PROCESSING' },
      });

      await expect(service.generateDocumentSeals(DTO)).rejects.toBeInstanceOf(
        SealOperationInProgressException,
      );
    });

    it('un 409 IDEMPOTENCY_KEY_REUSED es un conflicto: el payload cambió', async () => {
      mockedAxios.post.mockRejectedValue(
        axiosError({ status: 409, data: { code: 'IDEMPOTENCY_KEY_REUSED' } }),
      );

      await expect(
        service.sendSimpleSignatures(SIMPLE_DTO),
      ).rejects.toBeInstanceOf(SealIdempotencyConflictException);
    });

    it('un 409 SEAL_RECONCILIATION_REQUIRED se distingue de un fallo confirmado', async () => {
      mockedAxios.post.mockRejectedValue(
        axiosError({
          status: 409,
          data: {
            code: 'SEAL_RECONCILIATION_REQUIRED',
            reasonCode: 'PSC_UNCERTAIN_RESULT',
          },
        }),
      );

      const error = await service.generateDocumentSeals(DTO).catch((e) => e);

      expect(error).toBeInstanceOf(SealReconciliationRequiredException);
      expect((error as SealReconciliationRequiredException).reasonCode).toBe(
        'PSC_UNCERTAIN_RESULT',
      );
    });

    it('consulta el resultado por la clave del documento', async () => {
      const lookup = {
        idempotencyKey: `signature-server:document:${DTO.documentId}:v1`,
        status: 'COMPLETED',
      };
      mockedAxios.get.mockResolvedValue({ status: 200, data: lookup });

      await expect(service.getSealOperation(DTO.documentId)).resolves.toEqual(
        lookup,
      );
      expect(mockedAxios.get).toHaveBeenCalledWith(
        `http://seal-service:3002/seal/operations/${encodeURIComponent(lookup.idempotencyKey)}`,
        expect.objectContaining({
          headers: { 'x-api-key': 'api-key-de-prueba' },
        }),
      );
    });

    it('acepta el 404 de la consulta como NOT_FOUND', async () => {
      mockedAxios.get.mockResolvedValue({
        status: 404,
        data: { status: 'NOT_FOUND' },
      });

      await expect(service.getSealOperation(DTO.documentId)).resolves.toEqual({
        status: 'NOT_FOUND',
      });
      const [, config] = mockedAxios.get.mock.calls[0];
      expect(config!.validateStatus!(404)).toBe(true);
      expect(config!.validateStatus!(500)).toBe(false);
    });
  });
});

describe('parseRetryAfter', () => {
  const NOW = new Date('2026-11-19T20:00:00.000Z');

  it.each([
    ['120', 120_000],
    [['30'], 30_000],
    ['Thu, 19 Nov 2026 20:01:00 GMT', 60_000],
    ['Thu, 19 Nov 2026 19:00:00 GMT', 0],
    ['999999', 12 * 60 * 60 * 1000],
    [undefined, null],
    ['', null],
    ['pronto', null],
  ])('%p → %p', (header, expected) => {
    expect(parseRetryAfter(header, NOW)).toBe(expected);
  });
});
