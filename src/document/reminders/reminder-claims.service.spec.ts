import { ReminderClaimsService } from './reminder-claims.service';

/** Normaliza espacios para comparar fragmentos del SQL. */
const sql = (call: unknown[]) => String(call[0]).replace(/\s+/g, ' ');

describe('ReminderClaimsService', () => {
  let manager: { query: jest.Mock };
  let service: ReminderClaimsService;

  beforeEach(() => {
    manager = { query: jest.fn() };
    // `DataSource` reducido: sus consultas directas y las de su `manager` van al mismo doble.
    service = new ReminderClaimsService({
      manager,
      query: (...args: unknown[]) => manager.query(...args),
    } as never);
  });

  describe('findDueReminders', () => {
    it('sólo vencidos y disponibles, los más atrasados primero, con FOR UPDATE SKIP LOCKED', async () => {
      manager.query.mockResolvedValue([
        {
          collaborator_id: 'c-1',
          next_attempt_at: new Date('2026-12-19T10:00:00Z'),
        },
      ]);

      await expect(
        service.findDueReminders(manager as never, 25),
      ).resolves.toEqual([
        {
          collaboratorId: 'c-1',
          nextAttemptAt: new Date('2026-12-19T10:00:00Z'),
        },
      ]);

      const [call] = manager.query.mock.calls;
      expect(sql(call)).toContain('next_attempt_at IS NOT NULL');
      expect(sql(call)).toContain('next_attempt_at <= now()');
      expect(sql(call)).toContain(
        '(lease_expires_at IS NULL OR lease_expires_at < now())',
      );
      expect(sql(call)).toContain('ORDER BY next_attempt_at, collaborator_id');
      expect(sql(call)).toContain('LIMIT $1 FOR UPDATE SKIP LOCKED');
      expect(call[1]).toEqual([25]);
    });

    it('tabla vacía: devuelve un arreglo vacío', async () => {
      manager.query.mockResolvedValue([]);

      await expect(
        service.findDueReminders(manager as never, 100),
      ).resolves.toEqual([]);
    });
  });

  describe('reserveReminder', () => {
    it('asigna token y vencimiento sólo si la fila sigue disponible', async () => {
      const expires = new Date('2026-12-19T10:15:00Z');
      manager.query.mockResolvedValue([
        [
          {
            collaborator_id: 'c-1',
            lease_token: 'tok-1',
            lease_expires_at: expires,
          },
        ],
        1,
      ]);

      await expect(
        service.reserveReminder(manager as never, 'c-1', 15),
      ).resolves.toEqual({
        collaboratorId: 'c-1',
        leaseToken: 'tok-1',
        leaseExpiresAt: expires,
      });

      const [call] = manager.query.mock.calls;
      expect(sql(call)).toContain('SET lease_token = gen_random_uuid()');
      expect(sql(call)).toContain('make_interval(mins => $2)');
      expect(sql(call)).toContain(
        'AND (lease_expires_at IS NULL OR lease_expires_at < now())',
      );
      expect(call[1]).toEqual(['c-1', 15]);
    });

    it('devuelve null si otra reserva ganó', async () => {
      manager.query.mockResolvedValue([[], 0]);

      await expect(
        service.reserveReminder(manager as never, 'c-1', 15),
      ).resolves.toBeNull();
    });
  });

  describe('releaseLease', () => {
    it('libera sólo si el token es del propietario', async () => {
      manager.query.mockResolvedValue([[{ collaborator_id: 'c-1' }], 1]);

      await expect(
        service.releaseLease({ collaboratorId: 'c-1', leaseToken: 'tok-1' }),
      ).resolves.toBe(true);

      const [call] = manager.query.mock.calls;
      expect(sql(call)).toContain(
        'SET lease_token = NULL, lease_expires_at = NULL',
      );
      expect(sql(call)).toContain(
        'WHERE collaborator_id = $1 AND lease_token = $2',
      );
      expect(call[1]).toEqual(['c-1', 'tok-1']);
    });

    it('devuelve false si la reserva ya no era suya', async () => {
      manager.query.mockResolvedValue([[], 0]);

      await expect(
        service.releaseLease({ collaboratorId: 'c-1', leaseToken: 'viejo' }),
      ).resolves.toBe(false);
    });

    it('acepta el EntityManager de una transacción', async () => {
      const tx = { query: jest.fn().mockResolvedValue([[], 0]) };

      await service.releaseLease(
        { collaboratorId: 'c-1', leaseToken: 'tok-1' },
        tx as never,
      );

      expect(tx.query).toHaveBeenCalled();
      expect(manager.query).not.toHaveBeenCalled();
    });
  });

  describe('hasPendingEvent', () => {
    it('busca un evento de recordatorio sin publicar del colaborador', async () => {
      manager.query.mockResolvedValue([{ '?column?': 1 }]);

      await expect(
        service.hasPendingEvent(manager as never, 'c-1'),
      ).resolves.toBe(true);

      const [call] = manager.query.mock.calls;
      expect(sql(call)).toContain('FROM events WHERE published_at IS NULL');
      expect(sql(call)).toContain('AND event_type = $1');
      expect(sql(call)).toContain("AND metadata ->> 'collaboratorId' = $2");
      expect(call[1]).toEqual(['notification.signature-reminder', 'c-1']);
    });

    it('sin evento pendiente devuelve false', async () => {
      manager.query.mockResolvedValue([]);

      await expect(
        service.hasPendingEvent(manager as never, 'c-1'),
      ).resolves.toBe(false);
    });
  });

  describe('reserva y contador', () => {
    it('reservar no toca sent_count', async () => {
      manager.query.mockResolvedValue([[], 0]);

      await service.reserveReminder(manager as never, 'c-1', 15);

      expect(sql(manager.query.mock.calls[0])).not.toContain('sent_count');
    });
  });

  describe('consumidor', () => {
    const reservation = { collaboratorId: 'c-1', leaseToken: 'consumer-tok' };

    it('claimReminder cambia el token del evento por uno exclusivo en un solo UPDATE', async () => {
      const expires = new Date('2026-12-19T10:15:00Z');
      manager.query.mockResolvedValue([
        [
          {
            collaborator_id: 'c-1',
            lease_token: 'consumer-tok',
            lease_expires_at: expires,
          },
        ],
        1,
      ]);

      await expect(
        service.claimReminder('c-1', 'event-tok', 15),
      ).resolves.toEqual({
        collaboratorId: 'c-1',
        leaseToken: 'consumer-tok',
        leaseExpiresAt: expires,
      });

      const [call] = manager.query.mock.calls;
      expect(sql(call)).toContain('SET lease_token = gen_random_uuid()');
      expect(sql(call)).toContain(
        'WHERE collaborator_id = $1 AND lease_token = $2 AND next_attempt_at IS NOT NULL',
      );
      expect(call[1]).toEqual(['c-1', 'event-tok', 15]);
    });

    it('claimReminder devuelve null si el token ya no está', async () => {
      manager.query.mockResolvedValue([[], 0]);

      await expect(
        service.claimReminder('c-1', 'event-tok', 15),
      ).resolves.toBeNull();
    });

    it('markSent suma el envío, reprograma y libera, sólo con el token del consumidor', async () => {
      manager.query.mockResolvedValue([[{ collaborator_id: 'c-1' }], 1]);

      await expect(service.markSent(reservation, 24)).resolves.toBe(true);

      const [call] = manager.query.mock.calls;
      expect(sql(call)).toContain('sent_count = sent_count + 1');
      expect(sql(call)).toContain('failure_count = 0');
      expect(sql(call)).toContain('make_interval(hours => $3)');
      expect(sql(call)).toContain('lease_token = NULL');
      expect(sql(call)).toContain('AND lease_token = $2');
      expect(call[1]).toEqual(['c-1', 'consumer-tok', 24]);
    });

    it('markFailed suma el fallo y programa el reintento sin tocar sent_count', async () => {
      manager.query.mockResolvedValue([[{ collaborator_id: 'c-1' }], 1]);

      await service.markFailed(reservation, 60);

      const [call] = manager.query.mock.calls;
      expect(sql(call)).toContain('failure_count = failure_count + 1');
      expect(sql(call)).toContain('make_interval(mins => $3)');
      expect(sql(call)).not.toContain('sent_count');
      expect(call[1]).toEqual(['c-1', 'consumer-tok', 60]);
    });

    it('finishReserved termina la programación con el token del consumidor', async () => {
      manager.query.mockResolvedValue([[], 0]);

      await expect(service.finishReserved(reservation)).resolves.toBe(false);

      const [call] = manager.query.mock.calls;
      expect(sql(call)).toContain('SET next_attempt_at = NULL');
      expect(call[1]).toEqual(['c-1', 'consumer-tok']);
    });
  });

  describe('finishSchedule', () => {
    it('deja next_attempt_at en NULL y quita la reserva', async () => {
      manager.query.mockResolvedValue([[{ collaborator_id: 'c-1' }], 1]);

      await expect(
        service.finishSchedule(manager as never, 'c-1'),
      ).resolves.toBe(true);
      expect(sql(manager.query.mock.calls[0])).toContain(
        'SET next_attempt_at = NULL, lease_token = NULL, lease_expires_at = NULL',
      );
    });
  });
});
