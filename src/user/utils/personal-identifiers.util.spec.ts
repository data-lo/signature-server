import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { RegisterDto } from 'src/auth/dto/register.dto';
import { UpdatePreRegistrationDto } from 'src/auth/dto/update-pre-registration.dto';
import { AcceptInvitationDto } from 'src/account/dto/accept-invitation.dto';

import { CreateUserDto } from '../dto/create-user.dto';
import {
  normalizeCountry,
  normalizePersonalIdentifier,
  resolveTaxIdInput,
  validatePersonalIdentifier,
} from './personal-identifiers.util';

/**
 * Propiedades con error al validar un cuerpo como lo hace el `ValidationPipe` global.
 *
 * @param cls - Clase del DTO.
 * @param body - Cuerpo plano.
 * @returns Los nombres de las propiedades rechazadas.
 *
 * @example
 * await invalidProperties(RegisterDto, { ... }); // ['taxId']
 */
async function invalidProperties<T extends object>(
  cls: new () => T,
  body: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, body), {
    whitelist: true,
  });
  return errors.map((error) => error.property);
}

const REGISTER_BASE = {
  firstName: 'Ana',
  lastName: 'Gómez',
  email: 'ana@empresa.com',
  nationalId: 'GOMA900101MDFRNN01',
  password: 'mi gato duerme en la azotea',
  confirmPassword: 'mi gato duerme en la azotea',
  turnstileToken: 'token',
  acceptedTerms: true,
};

describe('validatePersonalIdentifier', () => {
  describe('México (reglas vigentes)', () => {
    it.each([
      ['nationalId', 'GOMA900101MDFRNN01'],
      ['taxId', 'GOMA900101XYZ'],
      ['taxId', 'ABC900101XY1'],
    ] as const)('acepta %s %s', (kind, value) => {
      expect(validatePersonalIdentifier(kind, value, 'MX')).toBeNull();
    });

    it.each([
      [
        'nationalId',
        'GOMA900101',
        'La CURP (nationalId) debe tener 18 caracteres',
      ],
      ['taxId', 'ABC', 'El RFC (taxId) debe tener 12 o 13 caracteres'],
      [
        'taxId',
        'GOMA900101XYZ1',
        'El RFC (taxId) debe tener 12 o 13 caracteres',
      ],
    ] as const)('rechaza %s %s', (kind, value, message) => {
      expect(validatePersonalIdentifier(kind, value, 'MX')).toBe(message);
    });

    it('sin país aplica las reglas de México', () => {
      expect(validatePersonalIdentifier('taxId', '12345678-9', undefined)).toBe(
        'El RFC (taxId) debe tener 12 o 13 caracteres',
      );
    });
  });

  describe('otros países', () => {
    it.each([
      ['CL', 'nationalId', '12.345.678-5'],
      ['ES', 'nationalId', '12345678Z'],
      ['BR', 'taxId', '123.456.789-09'],
      ['US', 'taxId', '123-45-6789'],
      ['AR', 'taxId', '20-12345678-9'],
      ['CO', 'nationalId', '1020304050'],
      ['co', 'taxId', '900123456'],
    ] as const)('%s acepta %s %s', (country, kind, value) => {
      expect(validatePersonalIdentifier(kind, value, country)).toBeNull();
    });

    it.each([
      ['nationalId', 'AB'],
      ['taxId', '-12345'],
      ['taxId', 'A'.repeat(31)],
      ['nationalId', '123<script>'],
    ] as const)('rechaza %s %p con la forma genérica', (kind, value) => {
      expect(validatePersonalIdentifier(kind, value, 'CL')).toMatch(
        /de 3 a 30 letras, números/,
      );
    });
  });

  it('rechaza lo que no es texto', () => {
    expect(validatePersonalIdentifier('taxId', 123, 'MX')).toBe(
      'taxId debe ser texto',
    );
  });
});

describe('normalizadores', () => {
  it('normalizeCountry pasa a mayúsculas y usa MX por omisión', () => {
    expect(normalizeCountry(' co ')).toBe('CO');
    expect(normalizeCountry('')).toBe('MX');
    expect(normalizeCountry(null)).toBe('MX');
  });

  it('normalizePersonalIdentifier recorta y pasa a mayúsculas', () => {
    expect(normalizePersonalIdentifier(' goma900101xyz ')).toBe(
      'GOMA900101XYZ',
    );
  });

  it('resolveTaxIdInput prefiere taxId y cae al obsoleto rfc', () => {
    expect(resolveTaxIdInput({ taxId: 'NUEVO', rfc: 'VIEJO' })).toBe('NUEVO');
    expect(resolveTaxIdInput({ rfc: 'VIEJO' })).toBe('VIEJO');
    expect(resolveTaxIdInput({})).toBeUndefined();
  });
});

describe('DTO con identificadores por país', () => {
  describe('RegisterDto', () => {
    it('acepta taxId con las reglas de México', async () => {
      expect(
        await invalidProperties(RegisterDto, {
          ...REGISTER_BASE,
          taxId: 'GOMA900101XYZ',
        }),
      ).toEqual([]);
    });

    it('acepta el campo obsoleto rfc en lugar de taxId', async () => {
      expect(
        await invalidProperties(RegisterDto, {
          ...REGISTER_BASE,
          rfc: 'GOMA900101XYZ',
        }),
      ).toEqual([]);
    });

    it('exige taxId si no llega ninguno de los dos', async () => {
      expect(await invalidProperties(RegisterDto, REGISTER_BASE)).toEqual([
        'taxId',
      ]);
    });

    it('rechaza un RFC mexicano mal formado, también por el campo obsoleto', async () => {
      expect(
        await invalidProperties(RegisterDto, {
          ...REGISTER_BASE,
          taxId: 'ABC',
        }),
      ).toEqual(['taxId']);
      expect(
        await invalidProperties(RegisterDto, { ...REGISTER_BASE, rfc: 'ABC' }),
      ).toEqual(['rfc']);
    });

    it('con otro país acepta identificadores que no son CURP ni RFC', async () => {
      expect(
        await invalidProperties(RegisterDto, {
          ...REGISTER_BASE,
          country: 'cl',
          nationalId: '12.345.678-5',
          taxId: '12.345.678-5',
        }),
      ).toEqual([]);
    });

    it('con México rechaza un identificador nacional que no mide 18', async () => {
      expect(
        await invalidProperties(RegisterDto, {
          ...REGISTER_BASE,
          nationalId: '12.345.678-5',
          taxId: 'GOMA900101XYZ',
        }),
      ).toEqual(['nationalId']);
    });

    it('rechaza un país que no es ISO 3166-1 alfa-2', async () => {
      expect(
        await invalidProperties(RegisterDto, {
          ...REGISTER_BASE,
          taxId: 'GOMA900101XYZ',
          country: 'MEX',
        }),
      ).toEqual(['country']);
    });
  });

  describe('CreateUserDto', () => {
    const base = {
      firstName: 'Ana',
      lastName: 'Gómez',
      email: 'ana@empresa.com',
      roles: ['signer'],
      nationalId: 'GOMA900101MDFRNN01',
    };

    it('taxId es opcional y se valida por país', async () => {
      expect(await invalidProperties(CreateUserDto, base)).toEqual([]);
      expect(
        await invalidProperties(CreateUserDto, { ...base, taxId: 'ABC' }),
      ).toEqual(['taxId']);
      expect(
        await invalidProperties(CreateUserDto, {
          ...base,
          country: 'ES',
          nationalId: '12345678Z',
          taxId: 'B12345678',
        }),
      ).toEqual([]);
    });
  });

  describe('UpdatePreRegistrationDto', () => {
    const base = { currentEmail: 'ana@empresa.com', password: 'secreto' };

    it('corrige taxId y acepta el obsoleto rfc', async () => {
      expect(
        await invalidProperties(UpdatePreRegistrationDto, {
          ...base,
          taxId: 'GOMA900101XYZ',
        }),
      ).toEqual([]);
      expect(
        await invalidProperties(UpdatePreRegistrationDto, {
          ...base,
          rfc: 'GOMA900101XYZ',
        }),
      ).toEqual([]);
    });
  });

  describe('AcceptInvitationDto', () => {
    it('busca por taxId de cualquier país y acepta el obsoleto rfc', async () => {
      expect(
        await invalidProperties(AcceptInvitationDto, {
          taxId: '20-12345678-9',
        }),
      ).toEqual([]);
      expect(
        await invalidProperties(AcceptInvitationDto, { rfc: 'XAXX010101000' }),
      ).toEqual([]);
      expect(await invalidProperties(AcceptInvitationDto, {})).toEqual([
        'taxId',
      ]);
    });
  });
});
