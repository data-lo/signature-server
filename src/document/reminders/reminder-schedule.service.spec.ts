import { Logger } from '@nestjs/common';

import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DocumentEntity } from '../entities/document.entity';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import { COLLABORATOR_STATUS_ENUM } from '../enum/collaborator-status.enum';
import { DOCUMENT_STATUS_ENUM } from '../enum/document-status.enum';
import { ReminderPolicyService } from './reminder-policy.service';
import { ReminderScheduleEntity } from './reminder-schedule.entity';
import {
  FIRST_SIGNATURE_REMINDER_DELAY_MS,
  ReminderScheduleService,
} from './reminder-schedule.service';

function buildDocument(overrides: Partial<DocumentEntity> = {}) {
  return {
    id: 'doc-1',
    status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
    remindersEnabled: true,
    createdViaApiKeyId: null,
    isSequential: true,
    ...overrides,
  } as DocumentEntity;
}

function buildSigner(overrides: Partial<CollaboratorEntity> = {}) {
  return {
    id: 'signer-1',
    documentId: 'doc-1',
    colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
    status: COLLABORATOR_STATUS_ENUM.PENDING,
    email: 'firmante@correo.com',
    signingOrder: 1,
    ...overrides,
  } as CollaboratorEntity;
}

describe('ReminderScheduleService', () => {
  let service: ReminderScheduleService;
  let documentRepository: { findOne: jest.Mock };
  let collaboratorRepository: { find: jest.Mock };
  let insertBuilder: Record<string, jest.Mock>;
  let reminderScheduleRepository: { createQueryBuilder: jest.Mock };

  const invitedAt = new Date('2026-12-19T10:00:00.000Z');

  beforeEach(() => {
    documentRepository = {
      findOne: jest.fn().mockResolvedValue(buildDocument()),
    };
    collaboratorRepository = {
      find: jest.fn().mockResolvedValue([buildSigner()]),
    };
    insertBuilder = {
      insert: jest.fn().mockReturnThis(),
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      orIgnore: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      execute: jest
        .fn()
        .mockResolvedValue({ raw: [{ collaborator_id: 'signer-1' }] }),
    };
    reminderScheduleRepository = {
      createQueryBuilder: jest.fn(() => insertBuilder),
    };
    service = new ReminderScheduleService(
      reminderScheduleRepository as never,
      documentRepository as never,
      collaboratorRepository as never,
      new ReminderPolicyService(),
    );
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('calculateNextAttempt', () => {
    it('programa 24 horas después de la invitación', () => {
      expect(service.calculateNextAttempt(invitedAt).toISOString()).toBe(
        '2026-12-20T10:00:00.000Z',
      );
      expect(FIRST_SIGNATURE_REMINDER_DELAY_MS).toBe(24 * 60 * 60 * 1000);
    });
  });

  describe('createScheduleIfMissing', () => {
    it('inserta con ON CONFLICT DO NOTHING y el primer intento a 24 h', async () => {
      await expect(
        service.createScheduleIfMissing('signer-1', invitedAt),
      ).resolves.toBe(true);

      expect(insertBuilder.into).toHaveBeenCalledWith(ReminderScheduleEntity);
      expect(insertBuilder.values).toHaveBeenCalledWith({
        collaboratorId: 'signer-1',
        invitedAt,
        nextAttemptAt: new Date('2026-12-20T10:00:00.000Z'),
      });
      expect(insertBuilder.orIgnore).toHaveBeenCalled();
    });

    it('devuelve false si la programación ya existía (sin duplicados)', async () => {
      insertBuilder.execute.mockResolvedValue({ raw: [] });

      await expect(
        service.createScheduleIfMissing('signer-1', invitedAt),
      ).resolves.toBe(false);
    });
  });

  describe('scheduleAfterInvitation', () => {
    const invitation = {
      documentId: 'doc-1',
      collaboratorId: 'signer-1',
      invitedAt,
    };

    it('programa al firmante elegible', async () => {
      await expect(service.scheduleAfterInvitation(invitation)).resolves.toBe(
        true,
      );
      expect(collaboratorRepository.find).toHaveBeenCalledWith({
        where: {
          documentId: 'doc-1',
          colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
        },
        relations: { account: { user: true } },
      });
      expect(insertBuilder.execute).toHaveBeenCalled();
    });

    it('usa la hora actual si no se indica invitedAt', async () => {
      jest.useFakeTimers().setSystemTime(invitedAt);
      try {
        await service.scheduleAfterInvitation({
          documentId: 'doc-1',
          collaboratorId: 'signer-1',
        });
      } finally {
        jest.useRealTimers();
      }
      expect(insertBuilder.values).toHaveBeenCalledWith(
        expect.objectContaining({ invitedAt }),
      );
    });

    it.each([
      ['recordatorios apagados', { remindersEnabled: false }],
      ['documento de integración', { createdViaApiKeyId: 'api-key-1' }],
      [
        'en aprobación previa',
        { status: DOCUMENT_STATUS_ENUM.PENDING_APPROVAL },
      ],
    ])('no programa: %s', async (_case, overrides) => {
      documentRepository.findOne.mockResolvedValue(buildDocument(overrides));

      await expect(service.scheduleAfterInvitation(invitation)).resolves.toBe(
        false,
      );
      expect(collaboratorRepository.find).not.toHaveBeenCalled();
      expect(insertBuilder.execute).not.toHaveBeenCalled();
    });

    it('no programa si el documento no existe', async () => {
      documentRepository.findOne.mockResolvedValue(null);

      await expect(service.scheduleAfterInvitation(invitation)).resolves.toBe(
        false,
      );
    });

    it('no programa a un colaborador que no es firmante (testigo, revisor)', async () => {
      await expect(
        service.scheduleAfterInvitation({
          ...invitation,
          collaboratorId: 'witness-1',
        }),
      ).resolves.toBe(false);
      expect(insertBuilder.execute).not.toHaveBeenCalled();
    });

    it('respeta el orden de firma', async () => {
      collaboratorRepository.find.mockResolvedValue([
        buildSigner({ id: 'signer-0', signingOrder: 0 }),
        buildSigner(),
      ]);

      await expect(service.scheduleAfterInvitation(invitation)).resolves.toBe(
        false,
      );
      expect(insertBuilder.execute).not.toHaveBeenCalled();
    });

    it('no lanza si la base falla: lo registra y devuelve false', async () => {
      insertBuilder.execute.mockRejectedValue(new Error('conexión perdida'));
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(service.scheduleAfterInvitation(invitation)).resolves.toBe(
        false,
      );
      expect(error).toHaveBeenCalled();
    });
  });
});
