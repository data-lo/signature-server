import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { BillingProfileEntity } from '../profiles/billing-profile.entity';
import { TAX_PERSON_TYPE_ENUM } from '../enums/tax-person-type.enum';

/**
 * Datos fiscales del receptor de las facturas de un perfil de facturación.
 *
 * Los consulta el equipo interno para emitir y enviar las facturas a mano; no los usa ningún
 * flujo automático. Cuelgan de `billing_profiles` y no de la cuenta, así que heredan su regla de
 * propietario: una cuenta personal **o** una organización, nunca las dos (ver
 * `CHK_billing_profiles_exactly_one_owner`). Por eso todos los miembros de una organización ven y
 * editan el mismo registro.
 *
 * **Cero o uno por perfil**: `billing_profile_id` es único. El registro no existe hasta que el
 * cliente lo captura, y desde entonces se reemplaza completo en cada edición.
 *
 * Los CHECK de la tabla repiten la forma del RFC, del código postal y del nombre como última
 * barrera; las claves del SAT y sus combinaciones sólo se validan en el dominio (ver
 * `sat-tax-catalogs.ts` para el porqué).
 */
@Entity('billing_tax_details')
@Check(
  'CHK_billing_tax_details_legal_name_not_blank',
  `btrim("legal_name") <> ''`,
)
@Check(
  'CHK_billing_tax_details_tax_id_matches_person_type',
  `("person_type" = 'NATURAL_PERSON' AND "tax_id" ~ '^[A-ZÑ&]{4}[0-9]{6}[A-Z0-9]{3}$') OR ("person_type" = 'LEGAL_PERSON' AND "tax_id" ~ '^[A-ZÑ&]{3}[0-9]{6}[A-Z0-9]{3}$')`,
)
@Check(
  'CHK_billing_tax_details_tax_postal_code_format',
  `"tax_postal_code" ~ '^[0-9]{5}$'`,
)
export class BillingTaxDetailsEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'billing_profile_id', type: 'uuid', unique: true })
  billingProfileId: string;

  /** Si se borra el perfil (al borrarse la cuenta u organización), sus datos fiscales se van con él. */
  @OneToOne(() => BillingProfileEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'billing_profile_id' })
  billingProfile: BillingProfileEntity;

  /** Nombre o razón social del receptor, como aparece en su constancia de situación fiscal. */
  @Column({ name: 'legal_name', type: 'varchar', length: 254 })
  legalName: string;

  /** RFC del receptor, sin espacios y en mayúsculas. */
  @Column({ name: 'tax_id', type: 'varchar', length: 13 })
  taxId: string;

  @Column({
    name: 'person_type',
    type: 'enum',
    enum: TAX_PERSON_TYPE_ENUM,
    enumName: 'billing_tax_person_type_enum',
  })
  personType: TAX_PERSON_TYPE_ENUM;

  /**
   * Clave de `c_UsoCFDI` (`G03`, `S01`…). En la API se llama `invoiceUsageCode`; la columna
   * conserva el nombre `invoice_purpose` con el que la creó la migración 113.
   */
  @Column({ name: 'invoice_purpose', type: 'varchar', length: 3 })
  invoiceUsageCode: string;

  /** Clave de `c_RegimenFiscal` (`601`, `626`…). */
  @Column({ name: 'tax_regime_code', type: 'varchar', length: 3 })
  taxRegimeCode: string;

  /** Código postal del domicilio fiscal; texto para conservar los ceros iniciales. */
  @Column({ name: 'tax_postal_code', type: 'varchar', length: 5 })
  taxPostalCode: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
