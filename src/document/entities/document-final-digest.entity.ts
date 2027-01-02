import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { FINAL_DOCUMENT_DIGEST_SOURCE_ENUM } from '../enum/final-document-digest-source.enum';
import { DocumentEntity } from './document.entity';

/**
 * Huella (SHA-256 hex) de cada versión del PDF final que la plataforma registró como verificable.
 *
 * Con sellado, sólo se registra el PDF con la hoja de evidencia y la constancia
 * (`EVIDENCE_UPDATED`): el documento firmado sin hoja que se publica al cerrar NO entra, así que
 * Verify no lo reconoce. Sin contrato de sellado, la versión del cierre ya es la final
 * (`DOCUMENT_CLOSED`). `documents.final_document_digest` sólo guarda la vigente; esta tabla conserva
 * también las anteriores (copias del cierre registradas antes de este cambio, backfill), para que
 * cualquier versión ya registrada siga verificando.
 *
 * Única por `(document_id, digest)`: registrar la misma versión dos veces (reintento del cierre o
 * de la fase del sellado) no duplica filas.
 */
@Entity('document_final_digests')
export class DocumentFinalDigestEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'document_id', type: 'uuid' })
  documentId: string;

  @ManyToOne(() => DocumentEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'document_id' })
  document: DocumentEntity;

  /** SHA-256 hex minúsculo de los bytes publicados en `finalized_documents`. */
  @Column({ name: 'digest', type: 'varchar', length: 64 })
  digest: string;

  @Column({ name: 'source', type: 'varchar', length: 32 })
  source: FINAL_DOCUMENT_DIGEST_SOURCE_ENUM;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
