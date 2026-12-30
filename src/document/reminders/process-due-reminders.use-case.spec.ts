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
  let useCase: ProcessDueRemindersUseCase;

  beforeEach(() => {
    enabled = true;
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
      new ReminderPolicyService(),
    );
  });

  it('desactivado: no abre transacción ni consulta', async () => {
    enabled = false;

    await expect(useCase.execute()).resolves.toEqual({
      enabled: false,
      found: 0,
      reserved: 0,
      finished: 0,
    });
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('tabla vacía: termina sin errores ni más consultas', async () => {
    await expect(useCase.execute()).resolves.toEqual({
      enabled: true,
      found: 0,
      reserved: 0,
      finished: 0,
    });
    expect(claims.findDueReminders).toHaveBeenCalledWith(manager, 7);
    expect(collaboratorFind).not.toHaveBeenCalled();
  });

  it('usa el tamaño de lote configurado dentro de la transacción', async () => {
    await useCase.execute();

    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(claims.findDueReminders).toHaveBeenCalledWith(manager, 7);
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

    await expect(useCase.execute()).resolves.toEqual({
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

  it('respeta el orden de firma de cada documento al validar', async () => {
    claims.findDueReminders.mockResolvedValue([due('c-2')]);
    const document = buildDocument();
    const first = { ...buildSigner({ id: 'c-1', signingOrder: 1 }), document };
    const second = { ...buildSigner({ id: 'c-2', signingOrder: 2 }), document };
    collaboratorFind
      .mockResolvedValueOnce([second])
      .mockResolvedValueOnce([first, second]);

    await expect(useCase.execute()).resolves.toMatchObject({
      reserved: 0,
      finished: 1,
    });
  });

  it('propaga el error de la base (la transacción se revierte)', async () => {
    claims.findDueReminders.mockRejectedValue(new Error('conexión perdida'));

    await expect(useCase.execute()).rejects.toThrow('conexión perdida');
  });
});
