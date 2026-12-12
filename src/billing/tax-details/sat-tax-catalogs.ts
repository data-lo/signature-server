import { TAX_PERSON_TYPE_ENUM } from '../enums/tax-person-type.enum';

/**
 * Catálogos del SAT para los datos fiscales del receptor de un CFDI 4.0 (Anexo 20):
 * `c_RegimenFiscal` y `c_UsoCFDI`, con la columna "Régimen fiscal receptor" de este último.
 *
 * **Viven en código y no en una tabla** porque cambian sólo cuando el SAT publica una revisión del
 * Anexo 20, y lo que hay que hacer en ese caso —revisar qué combinaciones dejan de valer y qué
 * pasa con los registros ya capturados— es una decisión de código, no un `UPDATE`. Por la misma
 * razón la base no tiene un CHECK con estas claves: guardarlas allí obligaría a migrar el esquema
 * por cada revisión del catálogo.
 *
 * **Fuera del catálogo de uso, a propósito: `CP01` (Pagos) y `CN01` (Nómina).** Son las únicas
 * claves de cuatro caracteres y ninguna aplica a quien nos compra: `CP01` lo usa el emisor en el
 * complemento de pago y `CN01` sólo el patrón en el recibo de nómina. Por eso
 * `invoice_purpose` cabe en `varchar(3)`.
 */

/** Una clave de `c_RegimenFiscal` y los tipos de contribuyente que pueden tributar en ella. */
export interface SatTaxRegime {
  code: string;
  description: string;
  personTypes: readonly TAX_PERSON_TYPE_ENUM[];
}

/** Una clave de `c_UsoCFDI` con los tipos de contribuyente y regímenes del receptor que la admiten. */
export interface SatInvoicePurpose {
  code: string;
  description: string;
  personTypes: readonly TAX_PERSON_TYPE_ENUM[];
  taxRegimeCodes: readonly string[];
}

const NATURAL = TAX_PERSON_TYPE_ENUM.NATURAL_PERSON;
const LEGAL = TAX_PERSON_TYPE_ENUM.LEGAL_PERSON;
const BOTH = [NATURAL, LEGAL] as const;

/** `c_RegimenFiscal`, vigente para CFDI 4.0. */
export const SAT_TAX_REGIMES: readonly SatTaxRegime[] = [
  {
    code: '601',
    description: 'General de Ley Personas Morales',
    personTypes: [LEGAL],
  },
  {
    code: '603',
    description: 'Personas Morales con Fines no Lucrativos',
    personTypes: [LEGAL],
  },
  {
    code: '605',
    description: 'Sueldos y Salarios e Ingresos Asimilados a Salarios',
    personTypes: [NATURAL],
  },
  { code: '606', description: 'Arrendamiento', personTypes: [NATURAL] },
  {
    code: '607',
    description: 'Régimen de Enajenación o Adquisición de Bienes',
    personTypes: [NATURAL],
  },
  { code: '608', description: 'Demás ingresos', personTypes: [NATURAL] },
  {
    code: '610',
    description:
      'Residentes en el Extranjero sin Establecimiento Permanente en México',
    personTypes: BOTH,
  },
  {
    code: '611',
    description: 'Ingresos por Dividendos (socios y accionistas)',
    personTypes: [NATURAL],
  },
  {
    code: '612',
    description:
      'Personas Físicas con Actividades Empresariales y Profesionales',
    personTypes: [NATURAL],
  },
  {
    code: '614',
    description: 'Ingresos por intereses',
    personTypes: [NATURAL],
  },
  {
    code: '615',
    description: 'Régimen de los ingresos por obtención de premios',
    personTypes: [NATURAL],
  },
  {
    code: '616',
    description: 'Sin obligaciones fiscales',
    personTypes: [NATURAL],
  },
  {
    code: '620',
    description:
      'Sociedades Cooperativas de Producción que optan por diferir sus ingresos',
    personTypes: [LEGAL],
  },
  { code: '621', description: 'Incorporación Fiscal', personTypes: [NATURAL] },
  {
    code: '622',
    description: 'Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras',
    personTypes: [LEGAL],
  },
  {
    code: '623',
    description: 'Opcional para Grupos de Sociedades',
    personTypes: [LEGAL],
  },
  { code: '624', description: 'Coordinados', personTypes: [LEGAL] },
  {
    code: '625',
    description:
      'Régimen de las Actividades Empresariales con ingresos a través de Plataformas Tecnológicas',
    personTypes: [NATURAL],
  },
  {
    code: '626',
    description: 'Régimen Simplificado de Confianza',
    personTypes: BOTH,
  },
];

/** Regímenes que admiten los usos de adquisición, gastos e inversiones (`G01`–`G03`, `I01`–`I08`). */
const BUSINESS_REGIMES = [
  '601',
  '603',
  '606',
  '612',
  '620',
  '621',
  '622',
  '623',
  '624',
  '625',
  '626',
] as const;

/** Regímenes que admiten las deducciones personales (`D01`–`D10`); todos son de persona física. */
const PERSONAL_DEDUCTION_REGIMES = [
  '605',
  '606',
  '607',
  '608',
  '611',
  '612',
  '614',
  '615',
  '625',
] as const;

/** `S01` (Sin efectos fiscales) lo admite cualquier régimen del catálogo. */
const ALL_REGIMES = SAT_TAX_REGIMES.map((regime) => regime.code);

/**
 * Arma una entrada de uso de adquisición, gasto o inversión: la admiten personas físicas y morales
 * con los regímenes de `BUSINESS_REGIMES`.
 *
 * @param code - Clave de `c_UsoCFDI`.
 * @param description - Descripción del SAT.
 * @returns La entrada del catálogo.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * businessPurpose('G03', 'Gastos en general');
 * ```
 */
function businessPurpose(code: string, description: string): SatInvoicePurpose {
  return {
    code,
    description,
    personTypes: BOTH,
    taxRegimeCodes: BUSINESS_REGIMES,
  };
}

/**
 * Arma una entrada de deducción personal: sólo persona física, con los regímenes de
 * `PERSONAL_DEDUCTION_REGIMES`.
 *
 * @param code - Clave de `c_UsoCFDI`.
 * @param description - Descripción del SAT.
 * @returns La entrada del catálogo.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * personalDeductionPurpose('D04', 'Donativos');
 * ```
 */
function personalDeductionPurpose(
  code: string,
  description: string,
): SatInvoicePurpose {
  return {
    code,
    description,
    personTypes: [NATURAL],
    taxRegimeCodes: PERSONAL_DEDUCTION_REGIMES,
  };
}

/** `c_UsoCFDI` vigente para CFDI 4.0, sin `CP01` ni `CN01` (ver el encabezado del archivo). */
export const SAT_INVOICE_PURPOSES: readonly SatInvoicePurpose[] = [
  businessPurpose('G01', 'Adquisición de mercancías'),
  businessPurpose('G02', 'Devoluciones, descuentos o bonificaciones'),
  businessPurpose('G03', 'Gastos en general'),
  businessPurpose('I01', 'Construcciones'),
  businessPurpose('I02', 'Mobiliario y equipo de oficina por inversiones'),
  businessPurpose('I03', 'Equipo de transporte'),
  businessPurpose('I04', 'Equipo de computo y accesorios'),
  businessPurpose('I05', 'Dados, troqueles, moldes, matrices y herramental'),
  businessPurpose('I06', 'Comunicaciones telefónicas'),
  businessPurpose('I07', 'Comunicaciones satelitales'),
  businessPurpose('I08', 'Otra maquinaria y equipo'),
  personalDeductionPurpose(
    'D01',
    'Honorarios médicos, dentales y gastos hospitalarios',
  ),
  personalDeductionPurpose(
    'D02',
    'Gastos médicos por incapacidad o discapacidad',
  ),
  personalDeductionPurpose('D03', 'Gastos funerales'),
  personalDeductionPurpose('D04', 'Donativos'),
  personalDeductionPurpose(
    'D05',
    'Intereses reales efectivamente pagados por créditos hipotecarios (casa habitación)',
  ),
  personalDeductionPurpose('D06', 'Aportaciones voluntarias al SAR'),
  personalDeductionPurpose('D07', 'Primas por seguros de gastos médicos'),
  personalDeductionPurpose(
    'D08',
    'Gastos de transportación escolar obligatoria',
  ),
  personalDeductionPurpose(
    'D09',
    'Depósitos en cuentas para el ahorro, primas que tengan como base planes de pensiones',
  ),
  personalDeductionPurpose(
    'D10',
    'Pagos por servicios educativos (colegiaturas)',
  ),
  {
    code: 'S01',
    description: 'Sin efectos fiscales',
    personTypes: BOTH,
    taxRegimeCodes: ALL_REGIMES,
  },
];

/**
 * Busca una clave de régimen fiscal en `c_RegimenFiscal`.
 *
 * @param code - Clave de tres dígitos (`'601'`).
 * @returns La entrada del catálogo, o `undefined` si la clave no existe.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * findSatTaxRegime('626')?.description; // 'Régimen Simplificado de Confianza'
 * ```
 */
export function findSatTaxRegime(code: string): SatTaxRegime | undefined {
  return SAT_TAX_REGIMES.find((regime) => regime.code === code);
}

/**
 * Busca una clave de uso de CFDI en `c_UsoCFDI`.
 *
 * @param code - Clave de tres caracteres (`'G03'`).
 * @returns La entrada del catálogo, o `undefined` si la clave no existe o es `CP01`/`CN01`.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * findSatInvoicePurpose('G03')?.taxRegimeCodes.includes('601'); // true
 * ```
 */
export function findSatInvoicePurpose(
  code: string,
): SatInvoicePurpose | undefined {
  return SAT_INVOICE_PURPOSES.find((purpose) => purpose.code === code);
}
