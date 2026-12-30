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
import {
  DEFAULT_SIGNATURE_REMINDERS_SETTINGS,
  SignatureRemindersConfig,
} from './signature-reminders.config';

/** Normaliza espacios para comparar fragmentos del SQL. */
const sql = (call: unknown[]) => String(call[0]).replace(/\s+/g, ' ');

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
  let reminderScheduleRepository: {
    createQueryBuilder: jest.Mock;
    manager: { query: jest.Mock };
  };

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
      manager: {
        query: jest.fn().mockResolvedValue([[{ collaborator_id: 'c-1' }], 1]),
      },
    };
    service = new ReminderScheduleService(
      reminderScheduleRepository as never,
      documentRepository as never,
      collaboratorRepository as never,
      new ReminderPolicyService(),
      {
        getSettings: () => ({ ...DEFAULT_SIGNATURE_REMINDERS_SETTINGS }),
      } as unknown as SignatureRemindersConfig,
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

  describe('resultado de un intento', () => {
    const lease = { collaboratorId: 'c-1', leaseToken: 'consumer-tok' };
    const query = () => reminderScheduleRepository.manager.query;

    /** Toda escritura de resultado exige el token, una programación activa y libera la reserva. */
    function expectLeasedUpdate(call: unknown[]) {
      expect(sql(call)).toContain(
        'WHERE collaborator_id = $1 AND next_attempt_at IS NOT NULL AND lease_token = $2',
      );
      expect(sql(call)).toContain(
        'lease_token = NULL, lease_expires_at = NULL',
      );
    }

    it('markAsSent: +24 h, last_sent_at, sent_count + 1, failure_count en 0', async () => {
      await expect(service.markAsSent(lease)).resolves.toBe(true);

      const [call] = query().mock.calls;
      expectLeasedUpdate(call);
      expect(sql(call)).toContain('last_sent_at = now()');
      expect(sql(call)).toContain('sent_count = sent_count + 1');
      expect(sql(call)).toContain('failure_count = 0');
      expect(sql(call)).toContain(
        'next_attempt_at = now() + make_interval(mins => $3)',
      );
      expect(call[1]).toEqual(['c-1', 'consumer-tok', 24 * 60]);
    });

    it('markAsFailed: +1 h y failure_count + 1, sin tocar last_sent_at ni sent_count', async () => {
      await expect(service.markAsFailed(lease)).resolves.toBe(true);

      const [call] = query().mock.calls;
      expectLeasedUpdate(call);
      expect(sql(call)).toContain('failure_count = failure_count + 1');
      expect(sql(call)).not.toContain('sent_count');
      expect(sql(call)).not.toContain('last_sent_at');
      expect(call[1]).toEqual(['c-1', 'consumer-tok', 60]);
    });

    it('fallos consecutivos: cada llamada suma sobre el valor de la fila, no sobre uno leído', async () => {
      await service.markAsFailed(lease);
      await service.markAsFailed(lease);

      for (const call of query().mock.calls) {
        expect(sql(call)).toContain('failure_count = failure_count + 1');
      }
    });

    it('finishReminder: next_attempt_at en NULL sin tocar contadores', async () => {
      await expect(service.finishReminder(lease)).resolves.toBe(true);

      const [call] = query().mock.calls;
      expectLeasedUpdate(call);
      expect(sql(call)).toContain('SET next_attempt_at = NULL');
      expect(sql(call)).not.toContain('count');
      expect(call[1]).toEqual(['c-1', 'consumer-tok']);
    });

    it('deferReminder: por omisión aplaza un intervalo, o lo que se indique, sin contar nada', async () => {
      await service.deferReminder(lease);
      await service.deferReminder(lease, 30);

      const [first, second] = query().mock.calls;
      expectLeasedUpdate(first);
      expect(sql(first)).not.toContain('count');
      expect(first[1]).toEqual(['c-1', 'consumer-tok', 24 * 60]);
      expect(second[1]).toEqual(['c-1', 'consumer-tok', 30]);
    });

    it('token viejo: no escribe y devuelve false', async () => {
      query().mockResolvedValue([[], 0]);

      await expect(service.markAsSent(lease)).resolves.toBe(false);
      await expect(service.markAsFailed(lease)).resolves.toBe(false);
      await expect(service.finishReminder(lease)).resolves.toBe(false);
      await expect(service.deferReminder(lease)).resolves.toBe(false);
    });

    it('usa el EntityManager de la transacción si se pasa', async () => {
      const transactional = { query: jest.fn().mockResolvedValue([[], 0]) };

      await service.deferReminder(lease, 60, transactional as never);

      expect(transactional.query).toHaveBeenCalledTimes(1);
      expect(query()).not.toHaveBeenCalled();
    });
  });
});
