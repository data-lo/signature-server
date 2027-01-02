import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

import { CollaboratorEntity } from '../entities/collaborator.entity';

/**
 * Programación de los recordatorios de firma de una participación: una fila por colaborador.
 *
 * La llave es `collaboratorId` y no hay `documentId`: el colaborador ya identifica el documento.
 * Sigue el patrón de `SigningSetupReminderEntity`.
 *
 * - `invitedAt`: primera invitación aceptada; de ahí se cuentan los plazos.
 * - `nextAttemptAt`: próxima ejecución. `null` cuando la programación terminó (firmó, se agotaron
 *   los envíos o el documento dejó de aceptar firmas); así sale de
 *   `IDX_reminder_schedules_next_attempt_at`.
 * - `lastSentAt` y `sentCount` sólo se escriben tras un envío aceptado; un fallo no los toca.
 * - `failureCount`: fallos seguidos desde el último envío aceptado.
 * - `leaseToken` / `leaseExpiresAt`: reclamo de una instancia mientras envía. Otra instancia no
 *   toma la fila hasta que el reclamo se libere o venza.
 */
@Entity('reminder_schedules')
@Check(
  'CHK_reminder_schedules_counts',
  '"sent_count" >= 0 AND "failure_count" >= 0',
)
@Index('IDX_reminder_schedules_next_attempt_at', ['nextAttemptAt'], {
  where: '"next_attempt_at" IS NOT NULL',
})
export class ReminderScheduleEntity {
  @PrimaryColumn('uuid', { name: 'collaborator_id' })
  collaboratorId: string;

  @OneToOne(() => CollaboratorEntity, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'collaborator_id',
    foreignKeyConstraintName: 'FK_reminder_schedules_collaborator_id',
  })
  collaborator?: CollaboratorEntity;

  /** Primera invitación aceptada. */
  @Column({ name: 'invited_at', type: 'timestamptz' })
  invitedAt: Date;

  /** Próxima ejecución. `null` al finalizar la programación. */
  @Column({ name: 'next_attempt_at', type: 'timestamptz', nullable: true })
  nextAttemptAt: Date | null;

  /** Último recordatorio aceptado. `null` si todavía no se envió ninguno. */
  @Column({ name: 'last_sent_at', type: 'timestamptz', nullable: true })
  lastSentAt: Date | null;

  /** Recordatorios aceptados. Los fallos no cuentan. */
  @Column({ name: 'sent_count', type: 'integer', default: 0 })
  sentCount: number;

  /** Fallos seguidos desde el último recordatorio aceptado. */
  @Column({ name: 'failure_count', type: 'integer', default: 0 })
  failureCount: number;

  @Column({ name: 'lease_token', type: 'uuid', nullable: true })
  leaseToken: string | null;

  @Column({ name: 'lease_expires_at', type: 'timestamptz', nullable: true })
  leaseExpiresAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
