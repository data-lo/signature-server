import { TAX_PERSON_TYPE_ENUM } from '../enums/tax-person-type.enum';
import { InvalidBillingTaxDetailsException } from '../exceptions/billing.exceptions';
import {
  assertValidBillingTaxDetails,
  findBillingTaxDetailsViolation,
  findTaxIdViolation,
  isValidTaxIdDate,
  type BillingTaxDetailsInput,
} from './billing-tax-details.validation';
import {
  SAT_INVOICE_PURPOSES,
  SAT_TAX_REGIMES,
  findSatInvoicePurpose,
} from './sat-tax-catalogs';

const NATURAL = TAX_PERSON_TYPE_ENUM.NATURAL_PERSON;
const LEGAL = TAX_PERSON_TYPE_ENUM.LEGAL_PERSON;

const LEGAL_INPUT: BillingTaxDetailsInput = {
  legalName: 'ACME SA DE CV',
  taxId: 'ACM800101AB1',
  personType: LEGAL,
  invoicePurpose: 'G03',
  taxRegimeCode: '601',
  taxPostalCode: '06600',
};

const NATURAL_INPUT: BillingTaxDetailsInput = {
  legalName: 'ANA LÓPEZ PÉREZ',
  taxId: 'LOPA800101AB1',
  personType: NATURAL,
  invoicePurpose: 'D01',
  taxRegimeCode: '605',
  taxPostalCode: '01000',
};

describe('isValidTaxIdDate', () => {
  it.each(['800101', '991231', '000229', '240229'])('acepta %s', (date) => {
    expect(isValidTaxIdDate(date)).toBe(true);
  });

  it.each(['801301', '800132', '800431', '800000', '010229'])(
    'rechaza %s',
    (date) => {
      expect(isValidTaxIdDate(date)).toBe(false);
    },
  );
});

describe('findTaxIdViolation', () => {
  it('acepta RFC de persona física y moral, con Ñ y &', () => {
    expect(findTaxIdViolation('LOPA800101AB1', NATURAL)).toBeNull();
    expect(findTaxIdViolation('ÑA&800101AB1', LEGAL)).toBeNull();
  });

  it('exige 13 caracteres a la persona física y 12 a la moral', () => {
    expect(findTaxIdViolation('ACM800101AB1', NATURAL)).toMatch(/13/);
    expect(findTaxIdViolation('LOPA800101AB1', LEGAL)).toMatch(/12/);
  });

  it('rechaza minúsculas, símbolos y homoclaves cortas', () => {
    expect(findTaxIdViolation('acm800101ab1', LEGAL)).not.toBeNull();
    expect(findTaxIdViolation('ACM800101A-1', LEGAL)).not.toBeNull();
    expect(findTaxIdViolation('ACM800101AB', LEGAL)).not.toBeNull();
  });

  it('rechaza una fecha que no existe', () => {
    expect(findTaxIdViolation('LOPA800230AB1', NATURAL)).toMatch(/fecha/);
  });

  it('rechaza los RFC genéricos aunque tengan formato de persona física', () => {
    expect(findTaxIdViolation('XAXX010101000', NATURAL)).toMatch(/genéricos/);
    expect(findTaxIdViolation('XEXX010101000', NATURAL)).toMatch(/genéricos/);
  });
});

describe('findBillingTaxDetailsViolation', () => {
  it('acepta datos válidos de persona moral y de persona física', () => {
    expect(findBillingTaxDetailsViolation(LEGAL_INPUT)).toBeNull();
    expect(findBillingTaxDetailsViolation(NATURAL_INPUT)).toBeNull();
  });

  it('rechaza el nombre vacío y el que excede 254 caracteres', () => {
    expect(
      findBillingTaxDetailsViolation({ ...LEGAL_INPUT, legalName: '' }),
    ).toMatch(/obligatorio/);
    expect(
      findBillingTaxDetailsViolation({
        ...LEGAL_INPUT,
        legalName: 'A'.repeat(255),
      }),
    ).toMatch(/254/);
  });

  it.each(['6600', '066000', '06 60', '00123'])(
    'rechaza el código postal %s',
    (taxPostalCode) => {
      expect(
        findBillingTaxDetailsViolation({ ...LEGAL_INPUT, taxPostalCode }),
      ).toMatch(/cinco dígitos/);
    },
  );

  it('acepta códigos postales con cero inicial', () => {
    expect(
      findBillingTaxDetailsViolation({
        ...LEGAL_INPUT,
        taxPostalCode: '01000',
      }),
    ).toBeNull();
  });

  it('rechaza un régimen que no corresponde al tipo de persona', () => {
    expect(
      findBillingTaxDetailsViolation({ ...LEGAL_INPUT, taxRegimeCode: '605' }),
    ).toMatch(/605 no aplica a personas morales/);
    expect(
      findBillingTaxDetailsViolation({
        ...NATURAL_INPUT,
        taxRegimeCode: '601',
      }),
    ).toMatch(/601 no aplica a personas físicas/);
  });

  it('acepta los regímenes compartidos (610, 626) para ambos tipos', () => {
    expect(
      findBillingTaxDetailsViolation({
        ...LEGAL_INPUT,
        taxRegimeCode: '626',
      }),
    ).toBeNull();
    expect(
      findBillingTaxDetailsViolation({
        ...NATURAL_INPUT,
        invoicePurpose: 'G03',
        taxRegimeCode: '626',
      }),
    ).toBeNull();
  });

  it('rechaza un uso que no admite el régimen', () => {
    expect(
      findBillingTaxDetailsViolation({
        ...NATURAL_INPUT,
        invoicePurpose: 'G03',
        taxRegimeCode: '605',
      }),
    ).toMatch(/G03 no está permitido para el régimen fiscal 605/);
    expect(
      findBillingTaxDetailsViolation({
        ...NATURAL_INPUT,
        invoicePurpose: 'G01',
        taxRegimeCode: '616',
      }),
    ).toMatch(/G01 no está permitido para el régimen fiscal 616/);
  });

  it('S01 vale con cualquier régimen del tipo de persona', () => {
    for (const regime of SAT_TAX_REGIMES) {
      const personType = regime.personTypes[0];
      const base = personType === LEGAL ? LEGAL_INPUT : NATURAL_INPUT;
      expect(
        findBillingTaxDetailsViolation({
          ...base,
          personType,
          invoicePurpose: 'S01',
          taxRegimeCode: regime.code,
        }),
      ).toBeNull();
    }
  });

  it('reporta un solo problema, el primero en orden', () => {
    expect(
      findBillingTaxDetailsViolation({
        ...LEGAL_INPUT,
        taxId: 'MAL',
        taxRegimeCode: '999',
      }),
    ).toMatch(/RFC/);
  });
});

describe('assertValidBillingTaxDetails', () => {
  it('lanza InvalidBillingTaxDetailsException con el motivo', () => {
    expect(() =>
      assertValidBillingTaxDetails({ ...LEGAL_INPUT, invoicePurpose: 'D01' }),
    ).toThrow(InvalidBillingTaxDetailsException);
  });

  it('no lanza con datos válidos', () => {
    expect(() => assertValidBillingTaxDetails(LEGAL_INPUT)).not.toThrow();
  });
});

describe('catálogos del SAT', () => {
  it('todas las claves de uso caben en varchar(3) y no incluyen CP01 ni CN01', () => {
    for (const purpose of SAT_INVOICE_PURPOSES) {
      expect(purpose.code).toHaveLength(3);
    }
    expect(findSatInvoicePurpose('CP01')).toBeUndefined();
    expect(findSatInvoicePurpose('CN01')).toBeUndefined();
  });

  it('cada uso sólo nombra regímenes del catálogo compatibles con sus tipos de persona', () => {
    for (const purpose of SAT_INVOICE_PURPOSES) {
      for (const code of purpose.taxRegimeCodes) {
        const regime = SAT_TAX_REGIMES.find((r) => r.code === code);
        expect(regime).toBeDefined();
        expect(
          regime!.personTypes.some((type) =>
            purpose.personTypes.includes(type),
          ),
        ).toBe(true);
      }
    }
  });

  it('no repite claves', () => {
    const regimes = SAT_TAX_REGIMES.map((r) => r.code);
    const purposes = SAT_INVOICE_PURPOSES.map((p) => p.code);
    expect(new Set(regimes).size).toBe(regimes.length);
    expect(new Set(purposes).size).toBe(purposes.length);
  });
});
