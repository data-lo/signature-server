import {
  Check,
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { CatalogItemEntity } from './catalog-item.entity';
import { CREDIT_TYPE_ENUM } from '../enums/credit-type.enum';

/**
 * Datos propios de un ítem que acredita créditos; el dinero vive en catalog_prices.
 *
 * `quantity` es cuántos créditos concede una unidad, y `creditType` de qué tipo son: un paquete
 * biométrico acredita créditos `BIOMETRIC` con la misma compra suelta que uno de documentos. Una
 * compra de N unidades acredita `quantity × N`.
 *
 * Hasta la migración 109 la tabla era `document_credit_packs` y la columna `documents_granted`.
 */
@Entity('credit_packs')
@Check('CHK_credit_packs_quantity_positive', '"quantity" > 0')
export class CreditPackEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'catalog_item_id', unique: true })
  catalogItemId: string;

  @OneToOne(() => CatalogItemEntity, (item) => item.creditPack, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'catalog_item_id' })
  catalogItem: CatalogItemEntity;

  /** Créditos que concede UNA unidad del paquete; siempre mayor que cero. */
  @Column({ name: 'quantity', type: 'integer' })
  quantity: number;

  @Column({
    name: 'credit_type',
    type: 'enum',
    enum: CREDIT_TYPE_ENUM,
    enumName: 'credit_type_enum',
    default: CREDIT_TYPE_ENUM.DOCUMENT,
  })
  creditType: CREDIT_TYPE_ENUM;
}
