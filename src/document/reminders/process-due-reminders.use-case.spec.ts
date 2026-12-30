import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DocumentEntity } from '../entities/document.entity';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import { COLLABORATOR_STATUS_ENUM } from '../enum/collaborator-status.enum';
import { DOCUMENT_STATUS_ENUM } from '../enum/document-status.enum';
import { ProcessDueRemindersUseCase } from './process-due-reminders.use-case';
import { ReminderPolicyService } from './reminder-policy.service';
import { SignatureRemindersConfig } from './signature-reminders.config';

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
    id: 'c-1',
    documentId: 'doc-1',
    colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
    status: COLLABORATOR_STATUS_ENUM.PENDING,
    email: 'firmante@correo.com',
    signingOrder: 1,
    ...overrides,
  } as CollaboratorEntity;
}

const NO_RECOVERY = { found: 0, released: 0, pendingEvent: 0, uncertain: 0 };

const due = (collaboratorId: string) => ({
  collaboratorId,
  nextAttemptAt: new Date('2026-12-19T10:00:00Z'),
});

describe('ProcessDueRemindersUseCase', () => {
  let enabled: boolean;
  let manager: { getRepository: jest.Mock };
  let collaboratorFind: jest.Mock;
  let dataSource: { transaction: jest.Mock };
  let claims: Record<string, jest.Mock>;
  let schedules: { deferReminder: jest.Mock };
  let order: string[];
  let notificationEvents: {
    enqueueSignatureReminder: jest.Mock;
    flushOutbox: jest.Mock;
  };
  let useCase: ProcessDueRemindersUseCase;

  beforeEach(() => {
    enabled = true;
    order = [];
    collaboratorFind = jest.fn();
    manager = {
      getRepository: jest.fn(() => ({ find: collaboratorFind })),
    };
    dataSource = {
      transaction: jest.fn(async (work) => work(manager)),
    };
    claims = {
      findDueReminders: jest.fn().mockResolvedValue([]),
      reserveReminder: jest.fn(async (_m, collaboratorId) => ({
        collaboratorId,
        leaseToken: `tok-${collaboratorId}`,
        leaseExpiresAt: new Date(),
      })),
      finishSchedule: jest.fn().mockResolvedValue(true),
      releaseLease: jest.fn(),
      hasPendingEvent: jest.fn().mockResolvedValue(false),
      recoverStaleReservations: jest.fn(async () => {
        order.push('recover');
        return { ...NO_RECOVERY };
      }),
    };
    claims.findDueReminders.mockImplementation(async () => {
      order.push('findDue');
      return [];
    });
    schedules = { deferReminder: jest.fn().mockResolvedValue(true) };
    notificationEvents = {
      enqueueSignatureReminder: jest.fn().mockResolvedValue({ id: 'event-1' }),
      flushOutbox: jest.fn().mockResolvedValue(0),
    };
    const config = {
      isEnabled: () => enabled,
      getSettings: () => ({
        enabled,
        batchSize: 7,
        intervalHours: 24,
        leaseMinutes: 15,
        retryMinutes: 60,
      }),
    } as unknown as SignatureRemindersConfig;

    useCase = new ProcessDueRemindersUseCase(
      dataSource as never,
      config,
      claims as never,
      schedules as never,
      new ReminderPolicyService(),
      notificationEvents as never,
    );
  });

  it('desactivado: no abre transacción ni consulta', async () => {
    enabled = false;

    await expect(useCase.execute()).resolves.toEqual({
      enabled: false,
      found: 0,
      reserved: 0,
      finished: 0,
      deferred: 0,
      pendingEvent: 0,
      published: 0,
      recovery: NO_RECOVERY,
    });
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(notificationEvents.flushOutbox).not.toHaveBeenCalled();
  });

  it('tabla vacía: termina sin errores ni más consultas', async () => {
    await expect(useCase.execute()).resolves.toEqual({
      enabled: true,
      found: 0,
      reserved: 0,
      finished: 0,
      deferred: 0,
      pendingEvent: 0,
      published: 0,
      recovery: NO_RECOVERY,
    });
    expect(claims.findDueReminders).toHaveBeenCalledWith(manager, 7);
    expect(collaboratorFind).not.toHaveBeenCalled();
    expect(notificationEvents.flushOutbox).not.toHaveBeenCalled();
  });

  it('usa el tamaño de lote configurado dentro de la transacción', async () => {
    await useCase.execute();

    // Una transacción para la recuperación y otra para el lote.
    expect(dataSource.transaction).toHaveBeenCalledTimes(2);
    expect(claims.findDueReminders).toHaveBeenCalledWith(manager, 7);
  });

  describe('recuperación de reservas vencidas', () => {
    it('corre al inicio de cada pasada, antes de leer el lote, con el tamaño de lote', async () => {
      claims.recoverStaleReservations.mockImplementation(async () => {
        order.push('recover');
        return { found: 2, released: 1, pendingEvent: 0, uncertain: 1 };
      });

      const summary = await useCase.execute();

      expect(order).toEqual(['recover', 'findDue']);
      expect(claims.recoverStaleReservations).toHaveBeenCalledWith(manager, 7);
      expect(summary.recovery).toEqual({
        found: 2,
        released: 1,
        pendingEvent: 0,
        uncertain: 1,
      });
    });

    it('si falla, la pasada sigue y la recuperación queda en cero', async () => {
      claims.recoverStaleReservations.mockRejectedValue(new Error('deadlock'));
      jest
        .spyOn(useCase['logger'], 'error')
        .mockImplementation(() => undefined);

      const summary = await useCase.execute();

      expect(claims.findDueReminders).toHaveBeenCalled();
      expect(summary.recovery).toEqual(NO_RECOVERY);
    });

    it('desactivado: tampoco recupera', async () => {
      enabled = false;

      await useCase.execute();

      expect(claims.recoverStaleReservations).not.toHaveBeenCalled();
    });
  });

  it('reserva los elegibles con la duración configurada y termina los que ya no aplican', async () => {
    claims.findDueReminders.mockResolvedValue([
      due('c-1'),
      due('c-signed'),
      due('c-gone'),
    ]);
    const document = buildDocument();
    const signer = { ...buildSigner(), document };
    const signed = {
      ...buildSigner({
        id: 'c-signed',
        status: COLLABORATOR_STATUS_ENUM.SIGNED,
        signingOrder: 0,
      }),
      document,
    };
    collaboratorFind
      .mockResolvedValueOnce([signer, signed])
      .mockResolvedValueOnce([signer, signed]);

    await expect(useCase.execute()).resolves.toMatchObject({
      enabled: true,
      found: 3,
      reserved: 1,
      finished: 2,
    });
    expect(claims.reserveReminder).toHaveBeenCalledTimes(1);
    expect(claims.reserveReminder).toHaveBeenCalledWith(manager, 'c-1', 15);
    expect(claims.finishSchedule).toHaveBeenCalledWith(manager, 'c-signed');
    expect(claims.finishSchedule).toHaveBeenCalledWith(manager, 'c-gone');
  });

  it('termina la programación si el documento ya no está en firma', async () => {
    claims.findDueReminders.mockResolvedValue([due('c-1')]);
    const document = buildDocument({ status: DOCUMENT_STATUS_ENUM.CANCELLED });
    const signer = { ...buildSigner(), document };
    collaboratorFind.mockResolvedValue([signer]);

    const summary = await useCase.execute();

    expect(summary).toMatchObject({ reserved: 0, finished: 1 });
    expect(claims.reserveReminder).not.toHaveBeenCalled();
  });

  it('no cuenta como reservado lo que otra instancia ganó', async () => {
    claims.findDueReminders.mockResolvedValue([due('c-1')]);
    const signer = { ...buildSigner(), document: buildDocument() };
    collaboratorFind.mockResolvedValue([signer]);
    claims.reserveReminder.mockResolvedValue(null);
    jest.spyOn(useCase['logger'], 'warn').mockImplementation(() => undefined);

    await expect(useCase.execute()).resolves.toMatchObject({
      found: 1,
      reserved: 0,
    });
  });

  it('respeta el orden de firma: quien espera turno se reserva y aplaza, sin evento', async () => {
    claims.findDueReminders.mockResolvedValue([due('c-2')]);
    const document = buildDocument();
    const first = { ...buildSigner({ id: 'c-1', signingOrder: 1 }), document };
    const second = { ...buildSigner({ id: 'c-2', signingOrder: 2 }), document };
    collaboratorFind
      .mockResolvedValueOnce([second])
      .mockResolvedValueOnce([first, second]);

    await expect(useCase.execute()).resolves.toMatchObject({
      reserved: 0,
      finished: 0,
      deferred: 1,
    });
    expect(claims.reserveReminder).toHaveBeenCalledWith(manager, 'c-2', 15);
    expect(schedules.deferReminder).toHaveBeenCalledWith(
      expect.objectContaining({ collaboratorId: 'c-2', leaseToken: 'tok-c-2' }),
      undefined,
      manager,
    );
    expect(claims.finishSchedule).not.toHaveBeenCalled();
    expect(notificationEvents.enqueueSignatureReminder).not.toHaveBeenCalled();
  });

  it('documento aún en aprobación: aplaza en vez de terminar', async () => {
    claims.findDueReminders.mockResolvedValue([due('c-1')]);
    const document = buildDocument({
      status: DOCUMENT_STATUS_ENUM.PENDING_APPROVAL,
    });
    collaboratorFind.mockResolvedValue([{ ...buildSigner(), document }]);

    await expect(useCase.execute()).resolves.toMatchObject({
      deferred: 1,
      finished: 0,
    });
  });

  it('aplazar sin reserva (otra instancia ganó) no cuenta', async () => {
    claims.findDueReminders.mockResolvedValue([due('c-1')]);
    const document = buildDocument({
      status: DOCUMENT_STATUS_ENUM.PENDING_APPROVAL,
    });
    collaboratorFind.mockResolvedValue([{ ...buildSigner(), document }]);
    claims.reserveReminder.mockResolvedValue(null);

    await expect(useCase.execute()).resolves.toMatchObject({ deferred: 0 });
    expect(schedules.deferReminder).not.toHaveBeenCalled();
  });

  describe('evento en la outbox', () => {
    let document: DocumentEntity;

    beforeEach(() => {
      document = buildDocument();
      claims.findDueReminders.mockResolvedValue([due('c-1')]);
      collaboratorFind.mockResolvedValue([{ ...buildSigner(), document }]);
    });

    it('registra el evento con el token de la reserva, en la misma transacción', async () => {
      await useCase.execute();

      expect(claims.reserveReminder).toHaveBeenCalledWith(manager, 'c-1', 15);
      expect(notificationEvents.enqueueSignatureReminder).toHaveBeenCalledWith(
        manager,
        { documentId: 'doc-1', collaboratorId: 'c-1', leaseToken: 'tok-c-1' },
      );
      expect(claims.reserveReminder.mock.invocationCallOrder[0]).toBeLessThan(
        notificationEvents.enqueueSignatureReminder.mock.invocationCallOrder[0],
      );
    });

    it('publica después del commit', async () => {
      const order: string[] = [];
      dataSource.transaction.mockImplementation(async (work) => {
        const result = await work(manager);
        order.push('commit');
        return result;
      });
      notificationEvents.flushOutbox.mockImplementation(async () => {
        order.push('flush');
        return 1;
      });

      const summary = await useCase.execute();

      // Una ronda por cada lote de 20 reservados, más una para atrasados.
      // También confirma la transacción de la recuperación, antes del lote.
      expect(order).toEqual(['commit', 'commit', 'flush', 'flush']);
      expect(summary.published).toBe(2);
    });

    it('si falla el evento, el error revierte el lote completo (reserva incluida)', async () => {
      notificationEvents.enqueueSignatureReminder.mockRejectedValue(
        new Error('enum sin el valor'),
      );

      await expect(useCase.execute()).rejects.toThrow('enum sin el valor');
      expect(notificationEvents.flushOutbox).not.toHaveBeenCalled();
    });

    it('con un evento anterior sin publicar no reserva ni registra otro', async () => {
      claims.hasPendingEvent.mockResolvedValue(true);

      await expect(useCase.execute()).resolves.toMatchObject({
        found: 1,
        reserved: 0,
        pendingEvent: 1,
        finished: 0,
      });
      expect(claims.hasPendingEvent).toHaveBeenCalledWith(manager, 'c-1');
      expect(claims.reserveReminder).not.toHaveBeenCalled();
      expect(
        notificationEvents.enqueueSignatureReminder,
      ).not.toHaveBeenCalled();
    });

    it('sin reserva no hay evento', async () => {
      claims.reserveReminder.mockResolvedValue(null);
      jest.spyOn(useCase['logger'], 'warn').mockImplementation(() => undefined);

      await useCase.execute();

      expect(
        notificationEvents.enqueueSignatureReminder,
      ).not.toHaveBeenCalled();
    });

    it('Kafka caído: el resumen no falla y los eventos quedan pendientes', async () => {
      notificationEvents.flushOutbox.mockRejectedValue(new Error('broker'));
      jest
        .spyOn(useCase['logger'], 'error')
        .mockImplementation(() => undefined);

      await expect(useCase.execute()).resolves.toMatchObject({
        reserved: 1,
        published: 0,
      });
    });

    it('repite el flush hasta cubrir lo reservado y para cuando no publica nada', async () => {
      notificationEvents.flushOutbox
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(0);

      const summary = await useCase.execute();

      expect(notificationEvents.flushOutbox).toHaveBeenCalledTimes(2);
      expect(summary.published).toBe(1);
    });
  });

  it('propaga el error de la base (la transacción se revierte)', async () => {
    claims.findDueReminders.mockRejectedValue(new Error('conexión perdida'));

    await expect(useCase.execute()).rejects.toThrow('conexión perdida');
  });
});
