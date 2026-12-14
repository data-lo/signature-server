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
 * Huella (SHA-256 hex) de CADA versión del PDF final que la plataforma publicó para un documento.
 *
 * El PDF final se publica más de una vez: al cerrar (con sellado pendiente, el documento firmado
 * sin hoja; es el que se envía por correo) y al terminar el sellado (con la hoja de evidencia y la
 * constancia). `documents.final_document_digest` sólo
 * guarda la última; si `/verify` buscara sólo ahí, la copia del correo —para la mayoría de los
 * firmantes, la única que conservan— respondería `NOT_FOUND` en cuanto el sellado republica el
 * PDF. Esta tabla conserva todas: cualquier versión emitida verifica.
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
