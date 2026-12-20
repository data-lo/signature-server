import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DocumentEntity } from '../entities/document.entity';
import { ReminderClaimsService } from './reminder-claims.service';
import { ReminderPolicyService } from './reminder-policy.service';
import { ReminderScheduleEntity } from './reminder-schedule.entity';
import { ReminderScheduleService } from './reminder-schedule.service';
import { SignatureRemindersConfig } from './signature-reminders.config';

/**
 * Recordatorios de firma: la programación (`ReminderScheduleService`), sus reglas de
 * elegibilidad (`ReminderPolicyService`), la reserva concurrente de los vencidos
 * (`ReminderClaimsService`) y la configuración del proceso (`SignatureRemindersConfig`).
 *
 * El job y el caso de uso que procesan los vencidos viven en `DocumentModule`, que tiene el
 * productor de Kafka.
 *
 * Sólo depende de TypeORM, así que lo pueden importar `DocumentModule` y `KafkaModule` sin crear
 * dependencias circulares.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ReminderScheduleEntity,
      DocumentEntity,
      CollaboratorEntity,
    ]),
  ],
  providers: [
    ReminderScheduleService,
    ReminderPolicyService,
    ReminderClaimsService,
    SignatureRemindersConfig,
  ],
  exports: [
    ReminderScheduleService,
    ReminderPolicyService,
    ReminderClaimsService,
    SignatureRemindersConfig,
  ],
})
export class RemindersModule {}
