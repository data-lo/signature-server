import { TAX_PERSON_TYPE_ENUM } from '../enums/tax-person-type.enum';
import type { BillingTaxDetailsEntity } from './billing-tax-details.entity';

/** Datos fiscales tal como los devuelve la API, al cliente y al equipo interno. */
export interface BillingTaxDetailsResponse {
  id: string;
  billingProfileId: string;
  legalName: string;
  taxId: string;
  personType: TAX_PERSON_TYPE_ENUM;
  invoiceUsageCode: string;
  taxRegimeCode: string;
  taxPostalCode: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Lo que recibe el equipo interno: los datos fiscales más el propietario del perfil, para saber a
 * quién corresponde la factura sin otra consulta.
 */
export interface InternalBillingTaxDetailsResponse extends BillingTaxDetailsResponse {
  /** Cuenta personal dueña del perfil; `null` si es de una organización. */
  personalAccountId: string | null;
  /** Organización dueña del perfil; `null` si es de una cuenta personal. */
  organizationId: string | null;
}

/**
 * Traduce la fila a la respuesta de la API, sin la relación con el perfil.
 *
 * @param entity - Fila de `billing_tax_details`.
 * @returns Los datos fiscales para la respuesta.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * toBillingTaxDetailsResponse(saved).taxId; // 'ACM800101AB1'
 * ```
 */
export function toBillingTaxDetailsResponse(
  entity: BillingTaxDetailsEntity,
): BillingTaxDetailsResponse {
  return {
    id: entity.id,
    billingProfileId: entity.billingProfileId,
    legalName: entity.legalName,
    taxId: entity.taxId,
    personType: entity.personType,
    invoiceUsageCode: entity.invoiceUsageCode,
    taxRegimeCode: entity.taxRegimeCode,
    taxPostalCode: entity.taxPostalCode,
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
  };
}
