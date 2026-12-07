import { config } from 'dotenv';
import { readdirSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';

import { SigningSetupReminderClaimsService } from './../src/identity-verification/signing-setup-reminders/signing-setup-reminder-claims.service';
import { SendSigningSetupRemindersUseCase } from './../src/identity-verification/signing-setup-reminders/send-signing-setup-reminders.use-case';
import { UserEntity } from './../src/user/entities/user.entity';

config({ path: join(__dirname, '..', '.env'), quiet: true } as never);

/**
 * Recordatorios de configuración de firma contra Postgres de verdad: la consulta de pendientes
 * (intervalo de 48 horas, elegibilidad, espera tras un fallo) y el reclamo concurrente, que es lo
 * que evita el doble envío con varias instancias. El correo se simula.
 *
 * **No toca `signature_db`.** Crea una base propia (`signature_reminders_e2e_*`) en el servidor de
 * `POSTGRES_DB_URL`, le aplica todas las migraciones y la borra al terminar. Las migraciones se
 * pasan como lista de archivos para no cargar los `.spec.ts` que viven en `src/migrations/`.
 */
describe('Recordatorios de configuración de firma (e2e)', () => {
  const DATABASE_NAME = `signature_reminders_e2e_${process.pid}_${Date.now()}`;
  const baseUrl = process.env.POSTGRES_DB_URL as string;
  const adminUrl = baseUrl.replace(/\/[^/?]+(\?.*)?$/, '/postgres$1');
  const databaseUrl = baseUrl.replace(
    /\/[^/?]+(\?.*)?$/,
    `/${DATABASE_NAME}$1`,
  );
  const migrationsDir = join(__dirname, '..', 'src', 'migrations');

  let dataSource: DataSource;
  let claims: SigningSetupReminderClaimsService;
  let sequence = 0;

  async function adminQuery(sql: string): Promise<void> {
    const client = new Client({ connectionString: adminUrl });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  }

  /**
   * Siembra un usuario con su ficha personal.
   *
   * @param key - Nombre con el que la prueba se refiere al usuario.
   * @param options - Antigüedad de la cuenta en horas y columnas que cambian respecto de un
   *   usuario elegible (`ACTIVE`, verificado, con la firma pendiente).
   * @returns El `users.id` creado.
   *
   * @example
   * ```ts
   * const id = await seedUser('ana', { ageHours: 72 });
   * ```
   */
  async function seedUser(
    key: string,
    options: {
      ageHours?: number;
      status?: string;
      lifecycle?: string;
      emailVerified?: boolean;
      deleted?: boolean;
    } = {},
  ): Promise<string> {
    sequence += 1;
    const [info] = await dataSource.query(
      `INSERT INTO personal_information (name, last_name, curp) VALUES ($1, 'E2E', $2) RETURNING id`,
      [key, `RCURP${sequence}`.padEnd(18, 'X')],
    );
    const [user] = await dataSource.query(
      `INSERT INTO users (first_name, last_name, email, roles, national_id, password, personal_information_id,
                          is_email_verified, is_deleted, lifecycle_status, signing_credential_status, created_at)
       VALUES ($1, 'E2E', $2, 'user', $3, 'x', $4, $5, $6, $7, $8, now() - make_interval(hours => $9))
       RETURNING id`,
      [
        key,
        `${key}@reminders-e2e.test`,
        `RNID${sequence}`.padEnd(18, 'X'),
        info.id,
        options.emailVerified ?? true,
        options.deleted ?? false,
        options.lifecycle ?? 'ACTIVE',
        options.status ?? 'SIGNATURE_PENDING',
        options.ageHours ?? 72,
      ],
    );
    return user.id;
  }

  /** Fila de recordatorio de un usuario, o `undefined`. */
  async function reminderOf(userId: string) {
    const [row] = await dataSource.query(
      `SELECT last_sent_at, sent_count, failure_count, last_failed_at, next_attempt_at, lease_token,
              next_attempt_at > now() + interval '55 minutes' AS retry_in_about_an_hour
         FROM signing_setup_reminders WHERE user_id = $1`,
      [userId],
    );
    return row;
  }

  /** Mueve el último envío exitoso al pasado para que ya toque el siguiente recordatorio. */
  async function makeNextReminderDue(userId: string): Promise<void> {
    await dataSource.query(
      `UPDATE signing_setup_reminders SET last_sent_at = now() - interval '48 hours 1 minute' WHERE user_id = $1`,
      [userId],
    );
  }

  /** Reclama hasta agotar los pendientes y devuelve los usuarios reclamados. */
  async function claimAll(): Promise<string[]> {
    const claimed: string[] = [];
    for (;;) {
      const next = await claims.claimNext();
      if (!next) return claimed;
      claimed.push(next.userId);
    }
  }

  beforeAll(async () => {
    await adminQuery(`CREATE DATABASE "${DATABASE_NAME}"`);

    dataSource = new DataSource({
      type: 'postgres',
      url: databaseUrl,
      entities: [join(__dirname, '..', 'src', '**', '*.entity{.ts,.js}')],
      migrations: readdirSync(migrationsDir)
        .filter(
          (file) => /^\d+-.+\.ts$/.test(file) && !file.endsWith('.spec.ts'),
        )
        .map((file) => join(migrationsDir, file)),
      migrationsTransactionMode: 'each',
      extra: { max: 10 },
    });
    await dataSource.initialize();
    await dataSource.runMigrations();

    claims = new SigningSetupReminderClaimsService(dataSource);
  }, 180_000);

  afterAll(async () => {
    await dataSource?.destroy();
    await adminQuery(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${DATABASE_NAME}' AND pid <> pg_backend_pid()`,
    );
    await adminQuery(`DROP DATABASE IF EXISTS "${DATABASE_NAME}"`);
  });

  beforeEach(async () => {
    await dataSource.query(`DELETE FROM signing_setup_reminders`);
    await dataSource.query(
      `DELETE FROM users WHERE email LIKE '%@reminders-e2e.test'`,
    );
  });

  describe('quién recibe recordatorios', () => {
    it('crea la fila sólo de los usuarios elegibles con 48 horas o más desde el alta', async () => {
      const due = await seedUser('due', { ageHours: 49 });
      const identity = await seedUser('identity', {
        status: 'IDENTITY_VERIFICATION_REQUIRED',
      });
      await seedUser('new', { ageHours: 47 });
      await seedUser('configured', { status: 'CONFIGURED' });
      await seedUser('review', { status: 'IDENTITY_VERIFICATION_IN_REVIEW' });
      await seedUser('failed', { status: 'IDENTITY_VERIFICATION_FAILED' });
      await seedUser('provisioned', { lifecycle: 'PROVISIONED' });
      await seedUser('unverified', { emailVerified: false });
      await seedUser('deleted', { deleted: true });

      expect(await claims.createMissingReminders()).toBe(2);
      expect(await claims.createMissingReminders()).toBe(0);

      const rows = await dataSource.query(
        `SELECT user_id FROM signing_setup_reminders ORDER BY user_id`,
      );
      expect(
        rows.map((row: { user_id: string }) => row.user_id).sort(),
      ).toEqual([due, identity].sort());
    });
  });

  describe('intervalo de 48 horas', () => {
    it('el inicial sale a las 48 horas del alta y el siguiente a las 48 del último envío exitoso', async () => {
      const userId = await seedUser('ana', { ageHours: 49 });
      await claims.createMissingReminders();

      const first = await claims.claimNext();
      expect(first?.userId).toBe(userId);
      expect(await claims.markSent(first!)).toBe(true);

      const afterSend = await reminderOf(userId);
      expect(afterSend.last_sent_at).toBeInstanceOf(Date);
      expect(afterSend.sent_count).toBe(1);
      expect(afterSend.lease_token).toBeNull();
      // Recién enviado: no toca otro.
      expect(await claims.claimNext()).toBeNull();

      await dataSource.query(
        `UPDATE signing_setup_reminders SET last_sent_at = now() - interval '47 hours 59 minutes' WHERE user_id = $1`,
        [userId],
      );
      expect(await claims.claimNext()).toBeNull();

      await dataSource.query(
        `UPDATE signing_setup_reminders SET last_sent_at = now() - interval '48 hours 1 minute' WHERE user_id = $1`,
        [userId],
      );
      const second = await claims.claimNext();
      expect(second?.userId).toBe(userId);
      await claims.markSent(second!);
      expect((await reminderOf(userId)).sent_count).toBe(2);
    });

    it('reclama primero a quien lleva más tiempo esperando', async () => {
      const recent = await seedUser('recent', { ageHours: 50 });
      const oldest = await seedUser('oldest', { ageHours: 500 });
      await claims.createMissingReminders();

      expect(await claimAll()).toEqual([oldest, recent]);
    });
  });

  describe('configuración completada', () => {
    it('al completar la configuración deja de reclamarse aunque ya pasaran 48 horas', async () => {
      const userId = await seedUser('ana', { ageHours: 200 });
      await claims.createMissingReminders();
      await claims.markSent((await claims.claimNext())!);
      await dataSource.query(
        `UPDATE signing_setup_reminders SET last_sent_at = now() - interval '5 days' WHERE user_id = $1`,
        [userId],
      );

      await dataSource.query(
        `UPDATE users SET signing_credential_status = 'CONFIGURED' WHERE id = $1`,
        [userId],
      );

      expect(await claims.claimNext()).toBeNull();
    });
  });

  describe('fallos de envío', () => {
    it('un fallo no toca la fecha del último envío exitoso y se reintenta tras la espera', async () => {
      const userId = await seedUser('ana', { ageHours: 200 });
      await claims.createMissingReminders();
      await claims.markSent((await claims.claimNext())!);
      await dataSource.query(
        `UPDATE signing_setup_reminders SET last_sent_at = now() - interval '3 days' WHERE user_id = $1`,
        [userId],
      );
      const before = (await reminderOf(userId)).last_sent_at;

      expect(await claims.markFailed((await claims.claimNext())!)).toBe(true);

      const afterFailure = await reminderOf(userId);
      expect(afterFailure.last_sent_at).toEqual(before);
      expect(afterFailure.sent_count).toBe(1);
      expect(afterFailure.failure_count).toBe(1);
      expect(afterFailure.last_failed_at).toBeInstanceOf(Date);
      expect(afterFailure.retry_in_about_an_hour).toBe(true);
      expect(afterFailure.lease_token).toBeNull();
      // Durante la espera no se reintenta.
      expect(await claims.claimNext()).toBeNull();

      await dataSource.query(
        `UPDATE signing_setup_reminders SET next_attempt_at = now() - interval '1 second' WHERE user_id = $1`,
        [userId],
      );
      const retry = await claims.claimNext();
      expect(retry?.userId).toBe(userId);
      await claims.markSent(retry!);
      const afterRetry = await reminderOf(userId);
      expect(afterRetry.failure_count).toBe(0);
      expect(afterRetry.next_attempt_at).toBeNull();
      expect(afterRetry.last_sent_at.getTime()).toBeGreaterThan(
        before.getTime(),
      );
    });
  });

  describe('tope de tres recordatorios', () => {
    it('el primero cuenta: tras tres envíos exitosos no se reclama más aunque pasen 48 horas', async () => {
      const userId = await seedUser('ana', { ageHours: 200 });
      await claims.createMissingReminders();

      for (let expected = 1; expected <= 3; expected += 1) {
        const claimed = await claims.claimNext();
        expect(claimed?.userId).toBe(userId);
        expect(await claims.markSent(claimed!)).toBe(true);
        expect((await reminderOf(userId)).sent_count).toBe(expected);
        await makeNextReminderDue(userId);
      }

      // Configuración todavía pendiente y 48 horas cumplidas, pero ya recibió tres.
      expect(await claims.claimNext()).toBeNull();
      await dataSource.query(
        `UPDATE signing_setup_reminders SET last_sent_at = now() - interval '30 days' WHERE user_id = $1`,
        [userId],
      );
      expect(await claims.claimNext()).toBeNull();
      expect((await reminderOf(userId)).sent_count).toBe(3);
    });

    it('markSent no suma si la fila ya llegó al tope, aunque el reclamo sea vigente', async () => {
      const userId = await seedUser('ana', { ageHours: 200 });
      await claims.createMissingReminders();
      await dataSource.query(
        `UPDATE signing_setup_reminders SET sent_count = 2 WHERE user_id = $1`,
        [userId],
      );
      const claimed = await claims.claimNext();
      // Otro camino lo deja en el tope mientras el reclamo sigue vigente.
      await dataSource.query(
        `UPDATE signing_setup_reminders SET sent_count = 3 WHERE user_id = $1`,
        [userId],
      );

      expect(await claims.markSent(claimed!)).toBe(false);
      expect((await reminderOf(userId)).sent_count).toBe(3);
    });

    it('los fallos no consumen el tope: tres exitosos con fallos de por medio', async () => {
      const userId = await seedUser('ana', { ageHours: 200 });
      await claims.createMissingReminders();
      const failingEmail = jest.fn(async () => {
        throw new Error('SendGrid 503');
      });
      const workingEmail = jest.fn(async () => undefined);
      const useCaseWith = (send: jest.Mock) =>
        new SendSigningSetupRemindersUseCase(
          claims,
          dataSource.getRepository(UserEntity),
          { sendSigningSetupReminderNotification: send } as never,
        );

      for (let round = 1; round <= 3; round += 1) {
        expect(await useCaseWith(failingEmail).execute(50)).toMatchObject({
          failed: 1,
        });
        const afterFailure = await reminderOf(userId);
        expect(afterFailure.sent_count).toBe(round - 1);
        // La espera del reintento vence y el reintento sale bien.
        await dataSource.query(
          `UPDATE signing_setup_reminders SET next_attempt_at = now() - interval '1 second' WHERE user_id = $1`,
          [userId],
        );
        expect(await useCaseWith(workingEmail).execute(50)).toMatchObject({
          sent: 1,
        });
        expect((await reminderOf(userId)).sent_count).toBe(round);
        await makeNextReminderDue(userId);
      }

      expect(await useCaseWith(workingEmail).execute(50)).toMatchObject({
        claimed: 0,
      });
      expect(failingEmail).toHaveBeenCalledTimes(3);
      expect(workingEmail).toHaveBeenCalledTimes(3);
    });
  });

  describe('varias instancias', () => {
    it('un recordatorio reclamado no lo toma otra instancia hasta que vence su reclamo', async () => {
      const userId = await seedUser('ana');
      await claims.createMissingReminders();

      const mine = await claims.claimNext();
      expect(mine?.userId).toBe(userId);
      expect(await claims.claimNext()).toBeNull();

      // Con un token ajeno no se registra nada.
      expect(
        await claims.markSent({
          userId,
          leaseToken: '00000000-0000-4000-8000-000000000000',
        }),
      ).toBe(false);
      expect((await reminderOf(userId)).last_sent_at).toBeNull();

      // Si el reclamo vence (la instancia murió), otra lo recupera y el token viejo ya no sirve.
      await dataSource.query(
        `UPDATE signing_setup_reminders SET lease_expires_at = now() - interval '1 second' WHERE user_id = $1`,
        [userId],
      );
      const theirs = await claims.claimNext();
      expect(theirs?.userId).toBe(userId);
      expect(theirs?.leaseToken).not.toBe(mine?.leaseToken);
      expect(await claims.markSent(mine!)).toBe(false);
      expect(await claims.markSent(theirs!)).toBe(true);
    });

    it('reclamos simultáneos desde varias conexiones nunca toman el mismo usuario', async () => {
      const userIds: string[] = [];
      for (let i = 0; i < 30; i += 1) {
        userIds.push(await seedUser(`concurrent${i}`, { ageHours: 49 + i }));
      }
      // Varias instancias crean filas a la vez: ON CONFLICT DO NOTHING evita duplicados.
      const created = await Promise.all(
        Array.from({ length: 4 }, () => claims.createMissingReminders()),
      );
      expect(created.reduce((total, count) => total + count, 0)).toBe(30);

      // Ocho "instancias", cada una con su propio servicio sobre el pool compartido de conexiones.
      const workers = Array.from({ length: 8 }, () =>
        (async () => {
          const service = new SigningSetupReminderClaimsService(dataSource);
          const claimed: string[] = [];
          for (;;) {
            const next = await service.claimNext();
            if (!next) return claimed;
            claimed.push(next.userId);
          }
        })(),
      );
      const claimed = (await Promise.all(workers)).flat();

      expect(claimed).toHaveLength(30);
      expect(new Set(claimed).size).toBe(30);
      expect([...claimed].sort()).toEqual([...userIds].sort());
    });
  });

  describe('tope con varias instancias simultáneas', () => {
    /**
     * Ocho pasadas completas a la vez (como ocho instancias del cron) en cada ronda de 48 horas.
     * Cada usuario recibe exactamente un correo por ronda y ninguno pasa de tres en total.
     */
    it('ocho instancias a la vez nunca mandan más de tres recordatorios por persona', async () => {
      const userIds: string[] = [];
      for (let i = 0; i < 10; i += 1) {
        userIds.push(await seedUser(`capped${i}`, { ageHours: 100 + i }));
      }
      const sent: string[] = [];
      const sendSigningSetupReminderNotification = jest.fn(
        async (to: string) => {
          // Un envío lento abre la ventana en la que otra instancia intentaría reclamar la fila.
          await new Promise((resolve) => setTimeout(resolve, 5));
          sent.push(to);
        },
      );
      const runEightInstances = () =>
        Promise.all(
          Array.from({ length: 8 }, () =>
            new SendSigningSetupRemindersUseCase(
              new SigningSetupReminderClaimsService(dataSource),
              dataSource.getRepository(UserEntity),
              { sendSigningSetupReminderNotification } as never,
            ).execute(50),
          ),
        );

      for (let round = 1; round <= 5; round += 1) {
        await runEightInstances();
        for (const userId of userIds) await makeNextReminderDue(userId);
      }

      const counts = await dataSource.query(
        `SELECT sent_count FROM signing_setup_reminders WHERE user_id = ANY($1::uuid[])`,
        [userIds],
      );
      expect(counts).toHaveLength(10);
      expect(
        counts.every((row: { sent_count: number }) => row.sent_count === 3),
      ).toBe(true);
      // Exactamente tres correos por persona: 10 × 3, ninguno repetido de más.
      expect(sent).toHaveLength(30);
      const perPerson = sent.reduce<Record<string, number>>((acc, to) => {
        acc[to] = (acc[to] ?? 0) + 1;
        return acc;
      }, {});
      expect(Object.values(perPerson).every((count) => count === 3)).toBe(true);
    });
  });

  describe('pasada completa con SendSigningSetupRemindersUseCase', () => {
    it('envía a quien toca, guarda la fecha sólo de los exitosos y no repite en la pasada siguiente', async () => {
      const ok = await seedUser('ok', { ageHours: 60 });
      const broken = await seedUser('broken', { ageHours: 70 });
      await seedUser('configured', { status: 'CONFIGURED' });
      await seedUser('new', { ageHours: 1 });

      const sendSigningSetupReminderNotification = jest.fn(
        async (to: string) => {
          if (to.startsWith('broken@')) throw new Error('SendGrid 503');
        },
      );
      const useCase = new SendSigningSetupRemindersUseCase(
        claims,
        dataSource.getRepository(UserEntity),
        { sendSigningSetupReminderNotification } as never,
      );

      const first = await useCase.execute(50);
      expect(first).toMatchObject({
        created: 2,
        claimed: 2,
        sent: 1,
        failed: 1,
      });
      expect(
        sendSigningSetupReminderNotification.mock.calls
          .map(([to]) => to)
          .sort(),
      ).toEqual(['broken@reminders-e2e.test', 'ok@reminders-e2e.test']);
      expect((await reminderOf(ok)).last_sent_at).toBeInstanceOf(Date);
      expect((await reminderOf(broken)).last_sent_at).toBeNull();
      expect((await reminderOf(broken)).failure_count).toBe(1);

      const second = await useCase.execute(50);
      expect(second).toMatchObject({ created: 0, claimed: 0 });
      expect(sendSigningSetupReminderNotification).toHaveBeenCalledTimes(2);
    });
  });
});
