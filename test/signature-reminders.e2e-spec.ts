import { randomUUID } from 'crypto';
import { config } from 'dotenv';
import { readdirSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';

import { CollaboratorEntity } from './../src/document/entities/collaborator.entity';
import { DocumentEntity } from './../src/document/entities/document.entity';
import { ReminderClaimsService } from './../src/document/reminders/reminder-claims.service';
import { ReminderPolicyService } from './../src/document/reminders/reminder-policy.service';
import { ReminderScheduleEntity } from './../src/document/reminders/reminder-schedule.entity';
import { ReminderScheduleService } from './../src/document/reminders/reminder-schedule.service';
import {
  DEFAULT_SIGNATURE_REMINDERS_SETTINGS,
  SignatureRemindersConfig,
} from './../src/document/reminders/signature-reminders.config';

config();

/** Fila de `reminder_schedules` con lo que comparan las pruebas. */
interface ScheduleRow {
  next_attempt_at: Date | null;
  last_sent_at: Date | null;
  sent_count: number;
  failure_count: number;
  lease_token: string | null;
  lease_expires_at: Date | null;
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * Resultados, reintentos y recuperación de reservas de recordatorios de firma contra Postgres real
 * (base desechable con TODAS las migraciones).
 *
 * Lo que sólo se prueba aquí y no con dobles: los valores que deja cada resultado, que un token
 * viejo no sobrescribe, que dos escrituras concurrentes con el mismo token dejan un solo
 * resultado, que dos recuperaciones simultáneas no toman la misma reserva y que la consulta de
 * reservas vencidas distingue el estado del evento de su token en la outbox.
 */
describe('Recordatorios de firma: resultados y recuperación (e2e)', () => {
  const DATABASE_NAME = `signature_reminders_e2e_${process.pid}_${Date.now()}`;
  const baseUrl = process.env.POSTGRES_DB_URL as string;
  const adminUrl = baseUrl.replace(/\/[^/?]+(\?.*)?$/, '/postgres$1');
  const databaseUrl = baseUrl.replace(
    /\/[^/?]+(\?.*)?$/,
    `/${DATABASE_NAME}$1`,
  );

  let dataSource: DataSource;
  let schedules: ReminderScheduleService;
  let claims: ReminderClaimsService;
  const ids: Record<string, string> = {};

  async function adminQuery(sql: string): Promise<void> {
    const client = new Client({ connectionString: adminUrl });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  }

  async function insertReturningId(
    sql: string,
    params: unknown[],
  ): Promise<string> {
    const [row] = await dataSource.query(`${sql} RETURNING id`, params);
    return row.id as string;
  }

  /** Firmante pendiente con su programación vencida, sin reserva. */
  async function createDueSchedule(): Promise<string> {
    const documentId = await insertReturningId(
      `INSERT INTO documents (object_key, file_name, file_type, total_pages, ip_address, original_hash, created_by, account_id, total_signers, status, signature_type, reminders_enabled)
       VALUES ($1, 'contrato.pdf', 'application/pdf', 1, '127.0.0.1', 'hash', $2, $3, 1, 'PENDING_SIGNATURE', 'FIEL', true)`,
      [`${randomUUID()}.pdf`, ids.user, ids.account],
    );
    const collaboratorId = await insertReturningId(
      `INSERT INTO collaborators (document_id, ip_address, colaborator_type, signature_type, status) VALUES ($1, '127.0.0.1', 'SIGNER', 'FIEL', 'PENDING')`,
      [documentId],
    );
    await dataSource.query(
      `INSERT INTO reminder_schedules (collaborator_id, invited_at, next_attempt_at)
       VALUES ($1, now() - interval '25 hours', now() - interval '1 hour')`,
      [collaboratorId],
    );
    return collaboratorId;
  }

  /** Reserva la programación como lo hace el proceso programado; devuelve el token. */
  async function reserve(collaboratorId: string): Promise<string> {
    const reservation = await claims.reserveReminder(
      dataSource.manager,
      collaboratorId,
      15,
    );
    return reservation!.leaseToken;
  }

  /** Vence la reserva de la programación, como si hubieran pasado sus minutos. */
  async function expireLease(collaboratorId: string): Promise<void> {
    await dataSource.query(
      `UPDATE reminder_schedules SET lease_expires_at = now() - interval '1 minute' WHERE collaborator_id = $1`,
      [collaboratorId],
    );
  }

  /** Evento de outbox del token, publicado o no. */
  async function insertEvent(
    collaboratorId: string,
    leaseToken: string,
    published: boolean,
  ): Promise<void> {
    await dataSource.query(
      `INSERT INTO events (event_type, metadata, published_at)
       VALUES ('notification.signature-reminder', $1, $2)`,
      [
        JSON.stringify({
          documentId: randomUUID(),
          collaboratorId,
          leaseToken,
          topic: 'notification.signature-reminder',
        }),
        published ? new Date() : null,
      ],
    );
  }

  async function scheduleOf(collaboratorId: string): Promise<ScheduleRow> {
    const [row] = await dataSource.query(
      `SELECT next_attempt_at, last_sent_at, sent_count, failure_count, lease_token, lease_expires_at
         FROM reminder_schedules WHERE collaborator_id = $1`,
      [collaboratorId],
    );
    return row as ScheduleRow;
  }

  /** Milisegundos entre ahora y una fecha de la base. */
  const fromNow = (date: Date | null) => (date as Date).getTime() - Date.now();

  beforeAll(async () => {
    await adminQuery(`CREATE DATABASE "${DATABASE_NAME}"`);

    dataSource = new DataSource({
      type: 'postgres',
      url: databaseUrl,
      entities: [join(__dirname, '..', 'src', '**', '*.entity{.ts,.js}')],
      // Sin los `*.spec.ts` de la carpeta: un glob los cargaría como migraciones dentro de Jest.
      migrations: readdirSync(join(__dirname, '..', 'src', 'migrations'))
        .filter(
          (file) => /^\d+-.+\.ts$/.test(file) && !file.endsWith('.spec.ts'),
        )
        .map((file) => join(__dirname, '..', 'src', 'migrations', file)),
      migrationsTransactionMode: 'each',
    });
    await dataSource.initialize();
    await dataSource.runMigrations();

    schedules = new ReminderScheduleService(
      dataSource.getRepository(ReminderScheduleEntity),
      dataSource.getRepository(DocumentEntity),
      dataSource.getRepository(CollaboratorEntity),
      new ReminderPolicyService(),
      {
        getSettings: () => ({ ...DEFAULT_SIGNATURE_REMINDERS_SETTINGS }),
      } as unknown as SignatureRemindersConfig,
    );
    claims = new ReminderClaimsService(dataSource, schedules);

    ids.user = await insertReturningId(
      // PROVISIONED: el CHECK de credenciales sólo aplica a usuarios activos.
      `INSERT INTO users (first_name, last_name, email, roles, lifecycle_status) VALUES ('Ana', 'López', $1, 'user', 'PROVISIONED')`,
      [`ana-${randomUUID()}@correo.example`],
    );
    ids.account = await insertReturningId(
      `INSERT INTO accounts (user_id, account_type, email) VALUES ($1, 'PERSONAL', 'ana@correo.example')`,
      [ids.user],
    );
  }, 180_000);

  afterAll(async () => {
    await dataSource?.destroy();
    await adminQuery(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${DATABASE_NAME}' AND pid <> pg_backend_pid()`,
    );
    await adminQuery(`DROP DATABASE IF EXISTS "${DATABASE_NAME}"`);
  });

  describe('resultados', () => {
    it('envío exitoso: siguiente en 24 h, last_sent_at, sent_count + 1, failure_count en 0 y sin reserva', async () => {
      const collaboratorId = await createDueSchedule();
      await dataSource.query(
        `UPDATE reminder_schedules SET failure_count = 2 WHERE collaborator_id = $1`,
        [collaboratorId],
      );
      const leaseToken = await reserve(collaboratorId);

      await expect(
        schedules.markAsSent({ collaboratorId, leaseToken }),
      ).resolves.toBe(true);

      const row = await scheduleOf(collaboratorId);
      expect(fromNow(row.next_attempt_at)).toBeGreaterThan(
        24 * HOUR_MS - 60_000,
      );
      expect(fromNow(row.next_attempt_at)).toBeLessThan(24 * HOUR_MS + 60_000);
      expect(Math.abs(fromNow(row.last_sent_at))).toBeLessThan(60_000);
      expect(row).toMatchObject({
        sent_count: 1,
        failure_count: 0,
        lease_token: null,
        lease_expires_at: null,
      });
    });

    it('fallos consecutivos: reintento en 1 h, failure_count acumulado, sin tocar envíos', async () => {
      const collaboratorId = await createDueSchedule();

      for (let attempt = 1; attempt <= 3; attempt++) {
        const leaseToken = await reserve(collaboratorId);
        await expect(
          schedules.markAsFailed({ collaboratorId, leaseToken }),
        ).resolves.toBe(true);
        // Para la siguiente vuelta, el reintento ya venció.
        if (attempt < 3) {
          const row = await scheduleOf(collaboratorId);
          expect(row.failure_count).toBe(attempt);
        }
      }

      const row = await scheduleOf(collaboratorId);
      expect(fromNow(row.next_attempt_at)).toBeGreaterThan(HOUR_MS - 60_000);
      expect(fromNow(row.next_attempt_at)).toBeLessThan(HOUR_MS + 60_000);
      expect(row).toMatchObject({
        sent_count: 0,
        last_sent_at: null,
        failure_count: 3,
        lease_token: null,
      });
    });

    it('participación finalizada: next_attempt_at en NULL, contadores intactos; ya no es vencida', async () => {
      const collaboratorId = await createDueSchedule();
      const leaseToken = await reserve(collaboratorId);

      await schedules.finishReminder({ collaboratorId, leaseToken });

      expect(await scheduleOf(collaboratorId)).toMatchObject({
        next_attempt_at: null,
        sent_count: 0,
        failure_count: 0,
        lease_token: null,
      });
      const due = await dataSource.transaction((manager) =>
        claims.findDueReminders(manager, 1000),
      );
      expect(due.map((reminder) => reminder.collaboratorId)).not.toContain(
        collaboratorId,
      );
    });

    it('esperando turno: aplazado sin contar nada', async () => {
      const collaboratorId = await createDueSchedule();
      const leaseToken = await reserve(collaboratorId);

      await schedules.deferReminder({ collaboratorId, leaseToken }, 30);

      const row = await scheduleOf(collaboratorId);
      expect(fromNow(row.next_attempt_at)).toBeGreaterThan(29 * 60_000);
      expect(row).toMatchObject({
        sent_count: 0,
        failure_count: 0,
        lease_token: null,
      });
    });
  });

  describe('propiedad del token', () => {
    it('un consumidor con token viejo no sobrescribe el resultado posterior', async () => {
      const collaboratorId = await createDueSchedule();
      const eventToken = await reserve(collaboratorId);
      const first = await claims.claimReminder(collaboratorId, eventToken, 15);

      // El primer consumidor se queda colgado; su reserva vence y la recuperación la aplaza.
      await expireLease(collaboratorId);
      await dataSource.transaction((manager) =>
        claims.recoverStaleReservations(manager, 1000),
      );
      // Más tarde, otra pasada reserva y otro consumidor registra un fallo confirmado.
      await dataSource.query(
        `UPDATE reminder_schedules SET next_attempt_at = now() - interval '1 minute' WHERE collaborator_id = $1`,
        [collaboratorId],
      );
      const second = await claims.claimReminder(
        collaboratorId,
        await reserve(collaboratorId),
        15,
      );
      await schedules.markAsFailed(second!);
      const afterSecond = await scheduleOf(collaboratorId);

      // El primero despierta e intenta registrar su envío y su fallo: nada cambia.
      await expect(schedules.markAsSent(first!)).resolves.toBe(false);
      await expect(schedules.markAsFailed(first!)).resolves.toBe(false);
      await expect(schedules.finishReminder(first!)).resolves.toBe(false);
      expect(await scheduleOf(collaboratorId)).toEqual(afterSecond);
      expect(afterSecond).toMatchObject({ sent_count: 0, failure_count: 1 });
    });

    it('éxito y fallo concurrentes con el mismo token: sólo uno se escribe', async () => {
      const collaboratorId = await createDueSchedule();
      const lease = {
        collaboratorId,
        leaseToken: await reserve(collaboratorId),
      };

      const results = await Promise.all([
        schedules.markAsSent(lease),
        schedules.markAsFailed(lease),
      ]);

      expect(results.filter(Boolean)).toHaveLength(1);
      const row = await scheduleOf(collaboratorId);
      expect(row.sent_count + row.failure_count).toBe(1);
    });
  });

  describe('recuperación de reservas vencidas', () => {
    it('una reserva vencida ya no es "disponible": findDueReminders la salta', async () => {
      const collaboratorId = await createDueSchedule();
      await reserve(collaboratorId);
      await expireLease(collaboratorId);

      const due = await dataSource.transaction((manager) =>
        claims.findDueReminders(manager, 1000),
      );

      expect(due.map((reminder) => reminder.collaboratorId)).not.toContain(
        collaboratorId,
      );
      await dataSource.query(
        `UPDATE reminder_schedules SET next_attempt_at = NULL WHERE collaborator_id = $1`,
        [collaboratorId],
      );
    });

    it('distingue el evento de cada token: pendiente se deja, publicado se libera, sin evento se aplaza', async () => {
      const pending = await createDueSchedule();
      const published = await createDueSchedule();
      const claimed = await createDueSchedule();
      const active = await createDueSchedule();

      await insertEvent(pending, await reserve(pending), false);
      await insertEvent(published, await reserve(published), true);
      const claimedEventToken = await reserve(claimed);
      await insertEvent(claimed, claimedEventToken, true);
      await claims.claimReminder(claimed, claimedEventToken, 15);
      await reserve(active); // vigente: no se toca
      await Promise.all([pending, published, claimed].map(expireLease));

      const expired = await dataSource.transaction((manager) =>
        claims.findExpiredReservations(manager, 1000),
      );
      const stateOf = (collaboratorId: string) =>
        expired.find(
          (reservation) => reservation.collaboratorId === collaboratorId,
        )?.eventState;
      expect(stateOf(pending)).toBe('PENDING');
      expect(stateOf(published)).toBe('PUBLISHED');
      expect(stateOf(claimed)).toBe('NONE');
      expect(stateOf(active)).toBeUndefined();

      const pendingBefore = await scheduleOf(pending);
      const recovery = await dataSource.transaction((manager) =>
        claims.recoverStaleReservations(manager, 1000),
      );
      expect(recovery).toMatchObject({
        pendingEvent: 1,
        released: 1,
        uncertain: 1,
      });

      // Pendiente: intacta, el consumidor la reclamará con su token cuando Kafka vuelva.
      expect(await scheduleOf(pending)).toEqual(pendingBefore);
      // Publicada sin reclamar: liberada y otra vez vencida, sin contar nada.
      expect(await scheduleOf(published)).toMatchObject({
        lease_token: null,
        sent_count: 0,
        failure_count: 0,
      });
      expect(
        fromNow((await scheduleOf(published)).next_attempt_at),
      ).toBeLessThan(0);
      // Reclamada sin resultado: aplazada un intervalo completo, sin reenviar ya.
      const uncertain = await scheduleOf(claimed);
      expect(uncertain.lease_token).toBeNull();
      expect(fromNow(uncertain.next_attempt_at)).toBeGreaterThan(23 * HOUR_MS);
      expect(uncertain).toMatchObject({ sent_count: 0, failure_count: 0 });
      // Vigente: sigue reservada.
      expect((await scheduleOf(active)).lease_token).not.toBeNull();
    });

    it('el evento viejo de una reserva liberada ya no se puede reclamar', async () => {
      const collaboratorId = await createDueSchedule();
      const eventToken = await reserve(collaboratorId);
      await insertEvent(collaboratorId, eventToken, true);
      await expireLease(collaboratorId);

      await dataSource.transaction((manager) =>
        claims.recoverStaleReservations(manager, 1000),
      );

      await expect(
        claims.claimReminder(collaboratorId, eventToken, 15),
      ).resolves.toBeNull();
    });

    it('dos recuperaciones simultáneas no toman la misma reserva', async () => {
      const stale = await Promise.all(
        Array.from({ length: 6 }, () => createDueSchedule()),
      );
      for (const collaboratorId of stale) {
        await insertEvent(collaboratorId, await reserve(collaboratorId), true);
        await expireLease(collaboratorId);
      }

      // Cada transacción bloquea lo que encuentra; la otra salta esas filas (SKIP LOCKED).
      const [first, second] = await Promise.all([
        dataSource.transaction(async (manager) => {
          const recovery = await claims.recoverStaleReservations(manager, 1000);
          await manager.query('SELECT pg_sleep(0.3)');
          return recovery;
        }),
        dataSource.transaction(async (manager) => {
          await manager.query('SELECT pg_sleep(0.05)');
          return claims.recoverStaleReservations(manager, 1000);
        }),
      ]);

      expect(first.released + second.released).toBe(stale.length);
      for (const collaboratorId of stale) {
        expect((await scheduleOf(collaboratorId)).lease_token).toBeNull();
      }
    });
  });
});
