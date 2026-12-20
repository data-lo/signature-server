import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DocumentEntity } from '../entities/document.entity';
import { ReminderPolicyService } from './reminder-policy.service';
import { ReminderScheduleEntity } from './reminder-schedule.entity';
import { ReminderScheduleService } from './reminder-schedule.service';

/**
 * Recordatorios de firma: la programación (`ReminderScheduleService`) y sus reglas de
 * elegibilidad (`ReminderPolicyService`).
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
  providers: [ReminderScheduleService, ReminderPolicyService],
  exports: [ReminderScheduleService, ReminderPolicyService],
})
export class RemindersModule {}
