import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

import { DocumentEntity } from '../../entities/document.entity';
import { CollaboratorEntity } from '../../entities/collaborator.entity';
import { SIGNATURE_BATCH_ITEM_STATUS_ENUM } from '../enum/signature-batch-item-status.enum';
import { SignatureBatchEntity } from './signature-batch.entity';

/**
 * Un documento solicitado dentro de un lote de firma masiva y el resultado de su intento (ver
 * migración `CreateSignatureBatches`).
 *
 * Un documento aparece una sola vez por lote (`UQ_signature_batch_items_batch_document`), pero
 * puede volver a aparecer en otros lotes: no hay unicidad global sobre `document_id` ni sobre
 * `document_id` + `collaborator_id`.
 *
 * Esa misma restricción única es la que referencia `collaborators` (`signature_batch_id`,
 * `document_id`): una firma registrada como `BATCH` sólo puede apuntar a un lote que de verdad
 * incluyó ese documento.
 */
@Entity('signature_batch_items')
@Unique('UQ_signature_batch_items_batch_document', ['batchId', 'documentId'])
export class SignatureBatchItemEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'batch_id', type: 'uuid' })
  batchId: string;

  @ManyToOne(() => SignatureBatchEntity, (batch) => batch.items, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'batch_id' })
  batch: SignatureBatchEntity;

  @Column({ name: 'document_id', type: 'uuid' })
  documentId: string;

  @ManyToOne(() => DocumentEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'document_id' })
  document: DocumentEntity;

  /** Colaborador del usuario resuelto para el intento; `null` si no llegó a resolverse. */
  @Column({ name: 'collaborator_id', type: 'uuid', nullable: true })
  collaboratorId: string | null;

  @ManyToOne(() => CollaboratorEntity, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'collaborator_id' })
  collaborator: CollaboratorEntity | null;

  /** Hash de la versión del documento que revisó el firmante, cuando esté disponible. */
  @Column({
    name: 'reviewed_hash',
    type: 'varchar',
    length: 128,
    nullable: true,
  })
  reviewedHash: string | null;

  @Column({
    type: 'enum',
    enum: SIGNATURE_BATCH_ITEM_STATUS_ENUM,
    enumName: 'signature_batch_items_status_enum',
    default: SIGNATURE_BATCH_ITEM_STATUS_ENUM.PENDING,
  })
  status: SIGNATURE_BATCH_ITEM_STATUS_ENUM;

  /** Código estable del error del intento, cuando falló o quedó a revisión. */
  @Column({ name: 'error_code', type: 'varchar', length: 64, nullable: true })
  errorCode: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  /** Cuándo terminó el intento; `null` mientras siga pendiente. */
  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;
}
