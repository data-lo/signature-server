import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

import { UserEntity } from 'src/user/entities/user.entity';

/**
 * Estado de los recordatorios de configuración de firma de un usuario: una fila por usuario.
 *
 * La crea el propio proceso programado la primera vez que el usuario resulta elegible, así que los
 * usuarios anteriores a la tabla también reciben recordatorios. No guarda si el usuario es
 * elegible: eso se decide en cada pasada contra `users` (ver `isSigningSetupReminderEligible`), y
 * por eso completar la configuración detiene los recordatorios sin tocar esta tabla.
 *
 * - `lastSentAt` y `sentCount` sólo se escriben tras un envío exitoso; un fallo no los toca.
 *   Con `sentCount` en 3 no se envían más recordatorios.
 * - `leaseToken` / `leaseExpiresAt`: reclamo de una instancia mientras envía. Otra instancia no
 *   toma la fila hasta que el reclamo se libere o venza.
 * - `nextAttemptAt`: tras un fallo, no se reintenta antes de esta fecha.
 *
 * Va en una tabla aparte y no en `users` para no mover `users.updated_at` en cada envío.
 */
@Entity('signing_setup_reminders')
export class SigningSetupReminderEntity {
  @PrimaryColumn('uuid', { name: 'user_id' })
  userId: string;

  @OneToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user?: UserEntity;

  /** Último envío exitoso. `null` si todavía no se envió ninguno. */
  @Column({ name: 'last_sent_at', type: 'timestamptz', nullable: true })
  lastSentAt: Date | null;

  /**
   * Recordatorios enviados con éxito, incluido el primero. Al llegar a
   * `SIGNING_SETUP_REMINDER_MAX_SENDS` (3) ya no se envían más. Los fallos no cuentan.
   */
  @Column({ name: 'sent_count', type: 'integer', default: 0 })
  sentCount: number;

  /** Fallos seguidos desde el último envío exitoso. */
  @Column({ name: 'failure_count', type: 'integer', default: 0 })
  failureCount: number;

  @Column({ name: 'last_failed_at', type: 'timestamptz', nullable: true })
  lastFailedAt: Date | null;

  /** Tras un fallo, primer momento en que puede reintentarse. */
  @Column({ name: 'next_attempt_at', type: 'timestamptz', nullable: true })
  nextAttemptAt: Date | null;

  @Column({ name: 'lease_token', type: 'uuid', nullable: true })
  leaseToken: string | null;

  @Column({ name: 'lease_expires_at', type: 'timestamptz', nullable: true })
  leaseExpiresAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
