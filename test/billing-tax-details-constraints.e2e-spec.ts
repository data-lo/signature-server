import { randomUUID } from 'crypto';
import { config } from 'dotenv';
import { readdirSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';

import { AccountEntity } from './../src/account/entities/account.entity';
import { TAX_PERSON_TYPE_ENUM } from './../src/billing/enums/tax-person-type.enum';
import { BillingOwnerService } from './../src/billing/profiles/billing-owner.service';
import { BillingProfileEntity } from './../src/billing/profiles/billing-profile.entity';
import { BillingTaxDetailsEntity } from './../src/billing/tax-details/billing-tax-details.entity';
import { GetBillingProfileTaxDetailsUseCase } from './../src/billing/tax-details/get-billing-profile-tax-details.use-case';
import { CreateBillingTaxDetailsUseCase } from './../src/billing/tax-details/create-billing-tax-details.use-case';
import { ReplaceBillingTaxDetailsUseCase } from './../src/billing/tax-details/replace-billing-tax-details.use-case';
import { BillingTaxDetailsAlreadyExistsException } from './../src/billing/exceptions/billing.exceptions';
import type { AuthorizationContext } from './../src/authorization/interfaces/authorization-context.interface';
import { ACTION_KEY_ENUM } from './../src/roles/enums/action-key.enum';
import { PERMISSION_SCOPE_ENUM } from './../src/roles/enums/permission-scope.enum';
import { RESOURCE_KEY_ENUM } from './../src/roles/enums/resource-key.enum';

config({ quiet: true });

const MIGRATION_NAME = 'CreateBillingTaxDetails1784300000113';
const OWNER_PERMISSIONS_MIGRATION =
  'EnsureOwnerBillingPermissions1784300000114';

/**
 * Las migraciones sin sus `.spec.ts`: el glob `*.ts` también los cargaría, y Jest revienta al
 * registrar pruebas dentro de otra suite ya en curso.
 */
const MIGRATIONS_DIR = join(__dirname, '..', 'src', 'migrations');
const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR)
  .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
  .map((file) => join(MIGRATIONS_DIR, file));

const LEGAL_DETAILS = {
  legalName: 'ACME SA DE CV',
  taxId: 'ACM800101AB1',
  personType: TAX_PERSON_TYPE_ENUM.LEGAL_PERSON,
  invoiceUsageCode: 'G03',
  taxRegimeCode: '601',
  taxPostalCode: '06600',
};

const NATURAL_DETAILS = {
  legalName: 'ANA LÓPEZ PÉREZ',
  taxId: 'LOPA800101AB1',
  personType: TAX_PERSON_TYPE_ENUM.NATURAL_PERSON,
  invoiceUsageCode: 'G03',
  taxRegimeCode: '612',
  taxPostalCode: '01000',
};

/**
 * `billing_tax_details` contra Postgres real: la migración 113, sus restricciones (PK, FK con
 * cascada, unicidad por perfil y CHECK) y los casos de uso escribiendo de verdad, incluido el
 * `updated_at` que renueva TypeORM al actualizar.
 *
 * Usa una base propia creada desde cero con todas las migraciones, y la borra al terminar; no toca
 * `signature_db`.
 */
describe('billing_tax_details en Postgres (e2e)', () => {
  const DATABASE_NAME = `signature_tax_details_e2e_${process.pid}_${Date.now()}`;
  const baseUrl = process.env.POSTGRES_DB_URL as string;
  const adminUrl = baseUrl.replace(/\/[^/?]+(\?.*)?$/, '/postgres$1');
  const databaseUrl = baseUrl.replace(
    /\/[^/?]+(\?.*)?$/,
    `/${DATABASE_NAME}$1`,
  );

  let dataSource: DataSource;
  let create: CreateBillingTaxDetailsUseCase;
  let replace: ReplaceBillingTaxDetailsUseCase;
  let getInternal: GetBillingProfileTaxDetailsUseCase;
  const ids: Record<string, string> = {};

  /**
   * Ejecuta una sentencia en la base `postgres` (crear o borrar la base de la prueba).
   *
   * @param sql - Sentencia a ejecutar.
   * @returns Nada.
   * @throws {Error} Si Postgres rechaza la sentencia.
   *
   * @example
   * ```ts
   * await adminQuery(`CREATE DATABASE "x"`);
   * ```
   */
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
   * Inserta una fila y devuelve su id.
   *
   * @param sql - `INSERT` sin `RETURNING`.
   * @param params - Parámetros posicionales.
   * @returns El id de la fila creada.
   * @throws {QueryFailedError} Si la base rechaza la fila.
   *
   * @example
   * ```ts
   * await insertReturningId(`INSERT INTO organizations (name, display_name) VALUES ($1, 'ACME')`, ['acme']);
   * ```
   */
  async function insertReturningId(
    sql: string,
    params: unknown[],
  ): Promise<string> {
    const [row] = await dataSource.query(`${sql} RETURNING id`, params);
    return row.id as string;
  }

  /**
   * Inserta datos fiscales directo con SQL, saltándose el dominio, para probar las restricciones.
   *
   * @param billingProfileId - Perfil al que pertenecen.
   * @param overrides - Columnas a cambiar sobre un registro válido de persona moral.
   * @returns La promesa de la inserción.
   * @throws {QueryFailedError} Si una restricción la rechaza.
   *
   * @example
   * ```ts
   * await expect(rawInsert(profileId, { tax_postal_code: '6600' })).rejects.toThrow();
   * ```
   */
  function rawInsert(
    billingProfileId: string,
    overrides: Record<string, string> = {},
  ): Promise<unknown> {
    const row = {
      legal_name: 'ACME SA DE CV',
      tax_id: 'ACM800101AB1',
      person_type: 'LEGAL_PERSON',
      invoice_purpose: 'G03',
      tax_regime_code: '601',
      tax_postal_code: '06600',
      ...overrides,
    };
    return dataSource.query(
      `INSERT INTO billing_tax_details (billing_profile_id, legal_name, tax_id, person_type, invoice_purpose, tax_regime_code, tax_postal_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        billingProfileId,
        row.legal_name,
        row.tax_id,
        row.person_type,
        row.invoice_purpose,
        row.tax_regime_code,
        row.tax_postal_code,
      ],
    );
  }

  /**
   * Contexto autorizado de una cuenta, como lo deja `PermissionsGuard`.
   *
   * @param accountId - Cuenta activa.
   * @param organizationId - Organización de la cuenta, o `null` si es personal.
   * @returns El contexto con `BILLING.MANAGE` concedido.
   * @throws Nunca lanza.
   *
   * @example
   * ```ts
   * await create.execute(authorizationFor(ids.personalAccount, null), NATURAL_DETAILS);
   * ```
   */
  function authorizationFor(
    accountId: string,
    organizationId: string | null,
  ): AuthorizationContext {
    return {
      userId: ids.user,
      accountId,
      organizationId,
      roleId: null,
      resource: RESOURCE_KEY_ENUM.BILLING,
      action: ACTION_KEY_ENUM.MANAGE,
      scopes: [PERMISSION_SCOPE_ENUM.ANY],
    };
  }

  /**
   * Revierte migraciones, de la última hacia atrás, hasta revertir la indicada (incluida).
   *
   * @param name - Nombre de la migración hasta la que se revierte.
   * @returns Nada.
   * @throws {Error} Si la migración no está aplicada.
   *
   * @example
   * ```ts
   * await undoMigrationsThrough('CreateBillingTaxDetails1784300000113');
   * ```
   */
  async function undoMigrationsThrough(name: string): Promise<void> {
    for (;;) {
      const [last] = await dataSource.query(
        `SELECT name FROM migrations ORDER BY id DESC LIMIT 1`,
      );
      if (!last) throw new Error(`La migración ${name} no está aplicada.`);
      await dataSource.undoLastMigration({ transaction: 'each' });
      if (last.name === name) return;
    }
  }

  /**
   * Permisos `BILLING.*` (alcance `ANY`) asignados al rol de sistema OWNER.
   *
   * @returns Las acciones concedidas, ordenadas.
   * @throws {QueryFailedError} Si faltan las tablas del catálogo.
   *
   * @example
   * ```ts
   * await ownerBillingActions(); // ['MANAGE', 'READ']
   * ```
   */
  async function ownerBillingActions(): Promise<string[]> {
    const rows: Array<{ key: string }> = await dataSource.query(`
      SELECT a.key FROM roles r
      JOIN role_permissions rp ON rp.role_id = r.id
      JOIN permissions p ON p.id = rp.permission_id
      JOIN resources rs ON rs.id = p.resource_id
      JOIN actions a ON a.id = p.action_id
      WHERE r.name = 'OWNER' AND r.is_system_role AND rs.key = 'BILLING' AND p.scope = 'ANY'
      ORDER BY a.key
    `);
    return rows.map((row) => row.key);
  }

  beforeAll(async () => {
    await adminQuery(`CREATE DATABASE "${DATABASE_NAME}"`);

    dataSource = new DataSource({
      type: 'postgres',
      url: databaseUrl,
      entities: [join(__dirname, '..', 'src', '**', '*.entity{.ts,.js}')],
      migrations: MIGRATION_FILES,
      migrationsTransactionMode: 'each',
    });
    await dataSource.initialize();
    await dataSource.runMigrations();

    ids.user = await insertReturningId(
      // PROVISIONED: el CHECK de credenciales sólo aplica a usuarios activos.
      `INSERT INTO users (first_name, last_name, email, roles, lifecycle_status) VALUES ('Ana', 'López', $1, 'user', 'PROVISIONED')`,
      [`ana-${randomUUID()}@correo.mx`],
    );

    const billingOwner = new BillingOwnerService(
      dataSource.getRepository(BillingProfileEntity),
      dataSource.getRepository(AccountEntity),
    );
    const taxDetailsRepository = dataSource.getRepository(
      BillingTaxDetailsEntity,
    );
    create = new CreateBillingTaxDetailsUseCase(
      billingOwner,
      taxDetailsRepository,
    );
    replace = new ReplaceBillingTaxDetailsUseCase(
      billingOwner,
      taxDetailsRepository,
    );
    getInternal = new GetBillingProfileTaxDetailsUseCase(taxDetailsRepository);
  }, 180_000);

  afterAll(async () => {
    await dataSource?.destroy();
    await adminQuery(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${DATABASE_NAME}' AND pid <> pg_backend_pid()`,
    );
    await adminQuery(`DROP DATABASE IF EXISTS "${DATABASE_NAME}"`);
  });

  /** Una cuenta personal y una organización nuevas por prueba, cada una con su perfil. */
  beforeEach(async () => {
    ids.personalAccount = await insertReturningId(
      `INSERT INTO accounts (user_id, account_type, email) VALUES ($1, 'PERSONAL', 'ana@correo.mx')`,
      [ids.user],
    );
    ids.organization = await insertReturningId(
      `INSERT INTO organizations (name, display_name) VALUES ($1, 'ACME')`,
      [`acme-${randomUUID()}`],
    );
    ids.organizationAccount = await insertReturningId(
      `INSERT INTO accounts (user_id, account_type, email, organization_id) VALUES ($1, 'ORGANIZATION', 'ana@acme.mx', $2)`,
      [ids.user, ids.organization],
    );
    ids.personalProfile = await insertReturningId(
      `INSERT INTO billing_profiles (personal_account_id) VALUES ($1)`,
      [ids.personalAccount],
    );
    ids.organizationProfile = await insertReturningId(
      `INSERT INTO billing_profiles (organization_id) VALUES ($1)`,
      [ids.organization],
    );
  });

  describe('migración', () => {
    it('crea la tabla con PK, FK en cascada, unicidad por perfil y los CHECK', async () => {
      const constraints: Array<{ conname: string; contype: string }> =
        await dataSource.query(
          `SELECT conname, contype FROM pg_constraint WHERE conrelid = 'billing_tax_details'::regclass ORDER BY conname`,
        );

      expect(constraints).toEqual([
        {
          conname: 'CHK_billing_tax_details_legal_name_not_blank',
          contype: 'c',
        },
        {
          conname: 'CHK_billing_tax_details_tax_id_matches_person_type',
          contype: 'c',
        },
        {
          conname: 'CHK_billing_tax_details_tax_postal_code_format',
          contype: 'c',
        },
        { conname: 'FK_billing_tax_details_billing_profile_id', contype: 'f' },
        { conname: 'PK_billing_tax_details', contype: 'p' },
        { conname: 'UQ_billing_tax_details_billing_profile_id', contype: 'u' },
      ]);

      const columns: Array<Record<string, unknown>> = await dataSource.query(
        `SELECT column_name, data_type, character_maximum_length AS length, is_nullable
           FROM information_schema.columns WHERE table_name = 'billing_tax_details' ORDER BY ordinal_position`,
      );
      expect(columns).toEqual([
        {
          column_name: 'id',
          data_type: 'uuid',
          length: null,
          is_nullable: 'NO',
        },
        {
          column_name: 'billing_profile_id',
          data_type: 'uuid',
          length: null,
          is_nullable: 'NO',
        },
        {
          column_name: 'legal_name',
          data_type: 'character varying',
          length: 254,
          is_nullable: 'NO',
        },
        {
          column_name: 'tax_id',
          data_type: 'character varying',
          length: 13,
          is_nullable: 'NO',
        },
        {
          column_name: 'person_type',
          data_type: 'USER-DEFINED',
          length: null,
          is_nullable: 'NO',
        },
        {
          column_name: 'invoice_purpose',
          data_type: 'character varying',
          length: 3,
          is_nullable: 'NO',
        },
        {
          column_name: 'tax_regime_code',
          data_type: 'character varying',
          length: 3,
          is_nullable: 'NO',
        },
        {
          column_name: 'tax_postal_code',
          data_type: 'character varying',
          length: 5,
          is_nullable: 'NO',
        },
        {
          column_name: 'created_at',
          data_type: 'timestamp with time zone',
          length: null,
          is_nullable: 'NO',
        },
        {
          column_name: 'updated_at',
          data_type: 'timestamp with time zone',
          length: null,
          is_nullable: 'NO',
        },
      ]);
    });

    it('se revierte y se vuelve a aplicar', async () => {
      await undoMigrationsThrough(MIGRATION_NAME);
      const [{ exists }] = await dataSource.query(
        `SELECT to_regclass('billing_tax_details') IS NOT NULL AS exists`,
      );
      expect(exists).toBe(false);

      await dataSource.runMigrations({ transaction: 'each' });
      await expect(rawInsert(ids.organizationProfile)).resolves.toBeDefined();
    });
  });

  describe('restricciones', () => {
    it('admite un solo registro por perfil', async () => {
      await rawInsert(ids.organizationProfile);

      await expect(rawInsert(ids.organizationProfile)).rejects.toThrow(
        /UQ_billing_tax_details_billing_profile_id/,
      );
    });

    it('exige que el perfil exista', async () => {
      await expect(rawInsert(randomUUID())).rejects.toThrow(
        /FK_billing_tax_details_billing_profile_id/,
      );
    });

    it('se borra con su perfil', async () => {
      await rawInsert(ids.organizationProfile);
      await dataSource.query(`DELETE FROM billing_profiles WHERE id = $1`, [
        ids.organizationProfile,
      ]);

      const [{ count }] = await dataSource.query(
        `SELECT count(*)::int AS count FROM billing_tax_details WHERE billing_profile_id = $1`,
        [ids.organizationProfile],
      );
      expect(count).toBe(0);
    });

    it.each([
      ['nombre en blanco', { legal_name: '   ' }, /legal_name_not_blank/],
      [
        'RFC de 13 en persona moral',
        { tax_id: 'LOPA800101AB1' },
        /tax_id_matches_person_type/,
      ],
      [
        'RFC de 12 en persona física',
        { person_type: 'NATURAL_PERSON' },
        /tax_id_matches_person_type/,
      ],
      [
        'RFC en minúsculas',
        { tax_id: 'acm800101ab1' },
        /tax_id_matches_person_type/,
      ],
      [
        'código postal de cuatro dígitos',
        { tax_postal_code: '6600' },
        /tax_postal_code_format/,
      ],
      [
        'código postal con letras',
        { tax_postal_code: '06A00' },
        /tax_postal_code_format/,
      ],
      [
        'tipo de persona fuera del enum',
        { person_type: 'COMPANY' },
        /billing_tax_person_type_enum/,
      ],
      [
        'uso de cuatro caracteres',
        { invoice_purpose: 'CP01' },
        /character varying\(3\)/,
      ],
    ])('rechaza %s', async (_name, overrides, error) => {
      await expect(
        rawInsert(ids.organizationProfile, overrides),
      ).rejects.toThrow(error);
    });

    it('acepta Ñ y & en el RFC y conserva el cero inicial del código postal', async () => {
      await rawInsert(ids.organizationProfile, {
        tax_id: 'ÑA&800101AB1',
        tax_postal_code: '01000',
      });

      const [row] = await dataSource.query(
        `SELECT tax_id, tax_postal_code FROM billing_tax_details WHERE billing_profile_id = $1`,
        [ids.organizationProfile],
      );
      expect(row).toEqual({ tax_id: 'ÑA&800101AB1', tax_postal_code: '01000' });
    });
  });

  describe('casos de uso', () => {
    it('crea un registro para el perfil personal y otro para el de la organización', async () => {
      const personal = await create.execute(
        authorizationFor(ids.personalAccount, null),
        NATURAL_DETAILS,
      );
      const organization = await create.execute(
        authorizationFor(ids.organizationAccount, ids.organization),
        LEGAL_DETAILS,
      );

      expect(personal.billingProfileId).toBe(ids.personalProfile);
      expect(organization.billingProfileId).toBe(ids.organizationProfile);

      const internal = await getInternal.execute(ids.organizationProfile);
      expect(internal).toMatchObject({
        ...LEGAL_DETAILS,
        organizationId: ids.organization,
        personalAccountId: null,
      });
    });

    it('un segundo create del mismo perfil lanza 409 y no escribe', async () => {
      const auth = authorizationFor(ids.organizationAccount, ids.organization);
      await create.execute(auth, LEGAL_DETAILS);

      await expect(
        create.execute(auth, { ...LEGAL_DETAILS, taxPostalCode: '64000' }),
      ).rejects.toThrow(BillingTaxDetailsAlreadyExistsException);
    });

    it('dos create simultáneos del mismo perfil: uno crea y el otro recibe 409', async () => {
      const auth = authorizationFor(ids.organizationAccount, ids.organization);
      const results = await Promise.allSettled([
        create.execute(auth, LEGAL_DETAILS),
        create.execute(auth, { ...LEGAL_DETAILS, taxPostalCode: '64000' }),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      const rejected = results.find(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(rejected?.reason).toBeInstanceOf(
        BillingTaxDetailsAlreadyExistsException,
      );
      const [{ count }] = await dataSource.query(
        `SELECT count(*)::int AS count FROM billing_tax_details WHERE billing_profile_id = $1`,
        [ids.organizationProfile],
      );
      expect(count).toBe(1);
    });

    it('replace guarda los valores completos y renueva updated_at', async () => {
      const auth = authorizationFor(ids.organizationAccount, ids.organization);
      const first = await create.execute(auth, LEGAL_DETAILS);
      await new Promise((resolve) => setTimeout(resolve, 20));

      const second = await replace.execute(auth, {
        legalName: 'ACME SERVICIOS SA DE CV',
        taxId: 'ASE900215XY9',
        personType: TAX_PERSON_TYPE_ENUM.LEGAL_PERSON,
        invoiceUsageCode: 'S01',
        taxRegimeCode: '626',
        taxPostalCode: '64000',
      });

      expect(second.id).toBe(first.id);
      const [row] = await dataSource.query(
        `SELECT legal_name, tax_id, invoice_purpose, tax_regime_code, tax_postal_code, created_at, updated_at FROM billing_tax_details WHERE id = $1`,
        [first.id],
      );
      expect(row).toMatchObject({
        legal_name: 'ACME SERVICIOS SA DE CV',
        tax_id: 'ASE900215XY9',
        invoice_purpose: 'S01',
        tax_regime_code: '626',
        tax_postal_code: '64000',
      });
      expect(row.created_at.getTime()).toBe(first.createdAt.getTime());
      expect(row.updated_at.getTime()).toBeGreaterThan(
        first.updatedAt.getTime(),
      );
      expect(second.updatedAt.getTime()).toBe(row.updated_at.getTime());
    });

    it('replace renueva updated_at aunque los valores no cambien', async () => {
      const auth = authorizationFor(ids.personalAccount, null);
      const first = await create.execute(auth, NATURAL_DETAILS);
      await new Promise((resolve) => setTimeout(resolve, 20));

      const second = await replace.execute(auth, NATURAL_DETAILS);

      expect(second.updatedAt.getTime()).toBeGreaterThan(
        first.updatedAt.getTime(),
      );
    });

    it('replace sin registro previo lanza 404 y no crea nada', async () => {
      await expect(
        replace.execute(
          authorizationFor(ids.personalAccount, null),
          NATURAL_DETAILS,
        ),
      ).rejects.toThrow(/No existen datos fiscales/);

      const [{ count }] = await dataSource.query(
        `SELECT count(*)::int AS count FROM billing_tax_details WHERE billing_profile_id = $1`,
        [ids.personalProfile],
      );
      expect(count).toBe(0);
    });
  });

  describe('migración 114: permisos de facturación del OWNER', () => {
    it('el OWNER queda con BILLING.READ y BILLING.MANAGE', async () => {
      expect(await ownerBillingActions()).toEqual(['MANAGE', 'READ']);
    });

    it('se los devuelve si faltan, sin duplicar ni tocar a otros roles', async () => {
      const otherRolesBefore = await dataSource.query(
        `SELECT count(*)::int AS count FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.name <> 'OWNER'`,
      );
      await dataSource.query(`
        DELETE FROM role_permissions rp USING roles r, permissions p, resources rs
        WHERE rp.role_id = r.id AND rp.permission_id = p.id AND p.resource_id = rs.id
          AND r.name = 'OWNER' AND r.is_system_role AND rs.key = 'BILLING'
      `);
      expect(await ownerBillingActions()).toEqual([]);

      await undoMigrationsThrough(OWNER_PERMISSIONS_MIGRATION);
      await dataSource.runMigrations({ transaction: 'each' });
      expect(await ownerBillingActions()).toEqual(['MANAGE', 'READ']);

      // Idempotente: aplicarla otra vez no duplica nada.
      await undoMigrationsThrough(OWNER_PERMISSIONS_MIGRATION);
      await dataSource.runMigrations({ transaction: 'each' });
      expect(await ownerBillingActions()).toEqual(['MANAGE', 'READ']);

      const otherRolesAfter = await dataSource.query(
        `SELECT count(*)::int AS count FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.name <> 'OWNER'`,
      );
      expect(otherRolesAfter).toEqual(otherRolesBefore);
    });

    it('el down no le quita los permisos al OWNER', async () => {
      await undoMigrationsThrough(OWNER_PERMISSIONS_MIGRATION);
      expect(await ownerBillingActions()).toEqual(['MANAGE', 'READ']);
      await dataSource.runMigrations({ transaction: 'each' });
    });
  });
});
