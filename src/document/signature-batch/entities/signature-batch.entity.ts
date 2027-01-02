import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

import { UserEntity } from 'src/user/entities/user.entity';
import { OrganizationEntity } from 'src/account/entities/organization.entity';
import { SIGNATURE_TYPE_ENUM } from '../../enum/signature-type.enum';
import { SIGNATURE_BATCH_STATUS_ENUM } from '../enum/signature-batch-status.enum';
import { SignatureBatchItemEntity } from './signature-batch-item.entity';

/**
 * Una solicitud de firma masiva: quién la pidió, con qué tipo de firma y cómo terminó (ver
 * migración `CreateSignatureBatches`).
 *
 * `status` es informativo: no impide que los mismos documentos entren en lotes posteriores.
 *
 * La idempotencia es por usuario (`UQ_signature_batches_actor_idempotency_key`), no por
 * organización: la clave la genera el cliente del usuario, y el usuario es el mismo actor en
 * cualquiera de sus cuentas. Reusar una clave desde otra organización con otra selección no
 * repite el lote: `requestFingerprint` (derivado de la selección y los parámetros, cuenta activa
 * incluida) no coincide, y el flujo de la firma masiva debe tratarlo como un conflicto.
 */
@Entity('signature_batches')
@Unique('UQ_signature_batches_actor_idempotency_key', [
  'actorUserId',
  'idempotencyKey',
])
export class SignatureBatchEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Usuario que solicitó la operación. */
  @Column({ name: 'actor_user_id', type: 'uuid' })
  actorUserId: string;

  @ManyToOne(() => UserEntity)
  @JoinColumn({ name: 'actor_user_id' })
  actorUser: UserEntity;

  /** Organización de la cuenta activa al pedirlo; `null` desde la cuenta personal. */
  @Column({ name: 'organization_id', type: 'uuid', nullable: true })
  organizationId: string | null;

  @ManyToOne(() => OrganizationEntity, { nullable: true })
  @JoinColumn({ name: 'organization_id' })
  organization: OrganizationEntity | null;

  @Column({
    name: 'signature_type',
    type: 'enum',
    enum: SIGNATURE_TYPE_ENUM,
    enumName: 'signature_batches_signature_type_enum',
  })
  signatureType: SIGNATURE_TYPE_ENUM;

  @Column({
    type: 'enum',
    enum: SIGNATURE_BATCH_STATUS_ENUM,
    enumName: 'signature_batches_status_enum',
    default: SIGNATURE_BATCH_STATUS_ENUM.PENDING,
  })
  status: SIGNATURE_BATCH_STATUS_ENUM;

  /** Clave que manda el cliente para reconocer una solicitud repetida. */
  @Column({ name: 'idempotency_key', type: 'varchar', length: 255 })
  idempotencyKey: string;

  /** Huella de la selección y los parámetros de la solicitud (p. ej. SHA-256 en hexadecimal). */
  @Column({ name: 'request_fingerprint', type: 'varchar', length: 128 })
  requestFingerprint: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  /** Cuándo terminó de procesarse el lote; `null` mientras siga abierto. */
  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;

  @OneToMany(() => SignatureBatchItemEntity, (item) => item.batch)
  items: SignatureBatchItemEntity[];
}
