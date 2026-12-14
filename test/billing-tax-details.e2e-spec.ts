import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as request from 'supertest';

import { applyGlobalApiPrefix } from './../src/common/constants/api-prefix.constants';
import { AccountEntity } from './../src/account/entities/account.entity';
import { ACCOUNT_TYPE_ENUM } from './../src/account/enums/account-type.enum';
import { PermissionsGuard } from './../src/authorization/guards/permissions.guard';
import { AuthorizationService } from './../src/authorization/services/authorization.service';
import { BillingOwnerService } from './../src/billing/profiles/billing-owner.service';
import { BillingProfileEntity } from './../src/billing/profiles/billing-profile.entity';
import { BillingTaxDetailsController } from './../src/billing/tax-details/billing-tax-details.controller';
import { BillingTaxDetailsEntity } from './../src/billing/tax-details/billing-tax-details.entity';
import { CreateBillingTaxDetailsUseCase } from './../src/billing/tax-details/create-billing-tax-details.use-case';
import { GetBillingProfileTaxDetailsUseCase } from './../src/billing/tax-details/get-billing-profile-tax-details.use-case';
import { GetBillingTaxDetailsUseCase } from './../src/billing/tax-details/get-billing-tax-details.use-case';
import { InternalBillingTaxDetailsController } from './../src/billing/tax-details/internal-billing-tax-details.controller';
import { ReplaceBillingTaxDetailsUseCase } from './../src/billing/tax-details/replace-billing-tax-details.use-case';
import { MetricsModule } from './../src/metrics/metrics.module';
import { ACTION_KEY_ENUM } from './../src/roles/enums/action-key.enum';
import { PERMISSION_SCOPE_ENUM } from './../src/roles/enums/permission-scope.enum';
import { RESOURCE_KEY_ENUM } from './../src/roles/enums/resource-key.enum';
import { SYSTEM_ROLE_NAME_ENUM } from './../src/roles/enums/system-role-name.enum';
import { RolesService } from './../src/roles/roles.service';
import {
  STATIC_PERMISSION_CATALOG,
  STATIC_ROLE_PERMISSION_MATRIX,
} from './../src/roles/static-permission-catalog';
import {
  createInMemoryRepository,
  InMemoryRepository,
} from './billing-e2e-fixtures';

const ENDPOINT = '/api/v1/billing/tax-details';
const INTERNAL_KEY = 'clave-interna-de-plataforma-de-prueba-0123456789';
const ORGANIZATION_ID = 'org-1';
const OTHER_ORGANIZATION_ID = 'org-2';

/** Dueño de `org-1`, con cuenta personal propia. */
const OWNER_USER_ID = 'user-owner';
/** ADMIN de `org-1`. */
const ADMIN_USER_ID = 'user-admin';
/** MEMBER de `org-1`. */
const MEMBER_USER_ID = 'user-member';
/** Dueño de `org-2`, con cuenta personal propia: la "otra" cuenta. */
const OTHER_USER_ID = 'user-other';

const ACCOUNTS: Partial<AccountEntity>[] = [
  {
    id: 'account-personal',
    userId: OWNER_USER_ID,
    accountType: ACCOUNT_TYPE_ENUM.PERSONAL,
    organizationId: null,
    roleId: null,
    isActive: true,
  },
  {
    id: 'account-owner',
    userId: OWNER_USER_ID,
    accountType: ACCOUNT_TYPE_ENUM.ORGANIZATION,
    organizationId: ORGANIZATION_ID,
    roleId: SYSTEM_ROLE_NAME_ENUM.OWNER,
    isActive: true,
  },
  {
    id: 'account-admin',
    userId: ADMIN_USER_ID,
    accountType: ACCOUNT_TYPE_ENUM.ORGANIZATION,
    organizationId: ORGANIZATION_ID,
    roleId: SYSTEM_ROLE_NAME_ENUM.ADMIN,
    isActive: true,
  },
  {
    id: 'account-member',
    userId: MEMBER_USER_ID,
    accountType: ACCOUNT_TYPE_ENUM.ORGANIZATION,
    organizationId: ORGANIZATION_ID,
    roleId: SYSTEM_ROLE_NAME_ENUM.MEMBER,
    isActive: true,
  },
  {
    id: 'account-owner-inactive',
    userId: MEMBER_USER_ID,
    accountType: ACCOUNT_TYPE_ENUM.ORGANIZATION,
    organizationId: OTHER_ORGANIZATION_ID,
    roleId: SYSTEM_ROLE_NAME_ENUM.OWNER,
    isActive: false,
  },
  {
    id: 'account-other-personal',
    userId: OTHER_USER_ID,
    accountType: ACCOUNT_TYPE_ENUM.PERSONAL,
    organizationId: null,
    roleId: null,
    isActive: true,
  },
  {
    id: 'account-other-owner',
    userId: OTHER_USER_ID,
    accountType: ACCOUNT_TYPE_ENUM.ORGANIZATION,
    organizationId: OTHER_ORGANIZATION_ID,
    roleId: SYSTEM_ROLE_NAME_ENUM.OWNER,
    isActive: true,
  },
];

const LEGAL_PERSON_BODY = {
  legalName: '  ACME SA DE CV  ',
  taxId: 'acm 800101 ab1',
  personType: 'LEGAL_PERSON',
  invoiceUsageCode: 'g03',
  taxRegimeCode: '601',
  taxPostalCode: '06600',
};

const NATURAL_PERSON_BODY = {
  legalName: 'ANA LÓPEZ PÉREZ',
  taxId: 'LOPA800101AB1',
  personType: 'NATURAL_PERSON',
  invoiceUsageCode: 'G03',
  taxRegimeCode: '612',
  taxPostalCode: '01000',
};

/**
 * Los scopes que el catálogo estático le concede a un rol para `resource + action`, igual que
 * `RolesService.getPermissionScopes` contra la base sembrada.
 *
 * @param roleName - Rol de sistema de la membresía.
 * @param resource - Recurso del endpoint.
 * @param action - Acción del endpoint.
 * @returns Los alcances concedidos; vacío si el rol no tiene el permiso.
 *
 * @example
 * ```ts
 * scopesFromCatalog(SYSTEM_ROLE_NAME_ENUM.MEMBER, RESOURCE_KEY_ENUM.BILLING, ACTION_KEY_ENUM.MANAGE); // []
 * ```
 */
function scopesFromCatalog(
  roleName: SYSTEM_ROLE_NAME_ENUM,
  resource: RESOURCE_KEY_ENUM,
  action: ACTION_KEY_ENUM,
): PERMISSION_SCOPE_ENUM[] {
  return STATIC_ROLE_PERMISSION_MATRIX[roleName]
    .map((key) => STATIC_PERMISSION_CATALOG[key])
    .filter(
      (definition) =>
        definition.resource === resource && definition.action === action,
    )
    .map((definition) => definition.scope);
}

/**
 * Datos fiscales de punta a punta por HTTP: prefijo, `ValidationPipe` global, permisos REALES
 * (`PermissionsGuard` → `AuthorizationService` → catálogo estático) y `BillingOwnerService` real.
 * Sólo las tablas van en memoria; las restricciones de Postgres y el `updated_at` real los cubre
 * `billing-tax-details-constraints.e2e-spec.ts`.
 */
describe('Datos fiscales de facturación (e2e)', () => {
  let app: INestApplication;
  let profiles: InMemoryRepository<BillingProfileEntity>;
  let taxDetails: InMemoryRepository<BillingTaxDetailsEntity>;

  beforeAll(async () => {
    /**
     * Ocupa el lugar de `JwtAuthGuard`: sin header `x-test-user` responde 401, como sin token; con
     * él, deja ese usuario en la petición. Las rutas `/platform/` no usan JWT.
     */
    class StubAuthGuard implements CanActivate {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        if (req.url.includes('/platform/')) {
          return true;
        }
        const userId = req.headers['x-test-user'];
        if (!userId) {
          throw new UnauthorizedException();
        }
        req.user = { sub: userId };
        return true;
      }
    }

    const accounts = createInMemoryRepository(
      ACCOUNTS as (AccountEntity & { id: string })[],
    );
    profiles = createInMemoryRepository<BillingProfileEntity>();
    taxDetails = createInMemoryRepository<BillingTaxDetailsEntity>();
    // El `UPDATE` real fija `updated_at = CURRENT_TIMESTAMP`; en memoria, la hora actual.
    taxDetails.update.mockImplementation(
      async (where: { id: string }, changes: Record<string, unknown>) => {
        const row = taxDetails.rows.find((r) => r.id === where.id);
        if (row) {
          Object.assign(row, changes, { updatedAt: new Date() });
        }
        return { affected: row ? 1 : 0 };
      },
    );
    // El `INSERT` real llena las fechas por omisión.
    const save = taxDetails.save.getMockImplementation()!;
    taxDetails.save.mockImplementation(async (data: BillingTaxDetailsEntity) =>
      save({ createdAt: new Date(), updatedAt: new Date(), ...data }),
    );

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [MetricsModule.register({ enabled: false, path: '/metrics' })],
      controllers: [
        BillingTaxDetailsController,
        InternalBillingTaxDetailsController,
      ],
      providers: [
        GetBillingTaxDetailsUseCase,
        CreateBillingTaxDetailsUseCase,
        ReplaceBillingTaxDetailsUseCase,
        GetBillingProfileTaxDetailsUseCase,
        BillingOwnerService,
        AuthorizationService,
        { provide: getRepositoryToken(AccountEntity), useValue: accounts },
        {
          provide: getRepositoryToken(BillingProfileEntity),
          useValue: profiles,
        },
        {
          provide: getRepositoryToken(BillingTaxDetailsEntity),
          useValue: taxDetails,
        },
        {
          provide: RolesService,
          useValue: {
            getPermissionScopes: jest.fn(
              async (
                roleId: SYSTEM_ROLE_NAME_ENUM,
                resource: RESOURCE_KEY_ENUM,
                action: ACTION_KEY_ENUM,
              ) => scopesFromCatalog(roleId, resource, action),
            ),
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => INTERNAL_KEY) },
        },
        { provide: APP_GUARD, useClass: StubAuthGuard },
        { provide: APP_GUARD, useClass: PermissionsGuard },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    applyGlobalApiPrefix(app);
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    profiles.rows.length = 0;
    taxDetails.rows.length = 0;
  });

  /**
   * Petición de un usuario desde una de sus cuentas.
   *
   * @param method - Verbo HTTP.
   * @param accountId - Cuenta activa (`X-Account-Id`).
   * @param userId - Usuario autenticado.
   * @returns La petición de supertest, lista para `.send()`/`.expect()`.
   *
   * @example
   * ```ts
   * await as('post', 'account-owner').send(body).expect(201);
   * ```
   */
  function as(
    method: 'get' | 'post' | 'put',
    accountId: string,
    userId = OWNER_USER_ID,
  ): request.Test {
    return request(app.getHttpServer())
      [method](ENDPOINT)
      .set('X-Account-Id', accountId)
      .set('x-test-user', userId);
  }

  /**
   * Crea los datos fiscales de una cuenta como su dueño.
   *
   * @param accountId - Cuenta activa.
   * @param body - Cuerpo del `POST`.
   * @param userId - Usuario dueño de la cuenta.
   * @returns La respuesta del `POST` (201).
   *
   * @example
   * ```ts
   * await seed('account-owner', LEGAL_PERSON_BODY);
   * ```
   */
  async function seed(
    accountId: string,
    body: Record<string, unknown>,
    userId = OWNER_USER_ID,
  ): Promise<request.Response> {
    return as('post', accountId, userId).send(body).expect(201);
  }

  describe('respuestas principales', () => {
    it('POST crea los datos de una cuenta personal, normalizados (201)', async () => {
      const response = await seed('account-personal', NATURAL_PERSON_BODY);

      expect(response.body.message).toBe(
        'Datos fiscales guardados correctamente',
      );
      expect(response.body.data).toMatchObject({
        legalName: 'ANA LÓPEZ PÉREZ',
        taxId: 'LOPA800101AB1',
        personType: 'NATURAL_PERSON',
        invoiceUsageCode: 'G03',
      });
      expect(profiles.rows[0]).toMatchObject({
        personalAccountId: 'account-personal',
        organizationId: null,
      });
    });

    it('POST normaliza nombre, RFC y clave de uso', async () => {
      const response = await seed('account-owner', LEGAL_PERSON_BODY);

      expect(response.body.data).toMatchObject({
        legalName: 'ACME SA DE CV',
        taxId: 'ACM800101AB1',
        invoiceUsageCode: 'G03',
      });
    });

    it('GET devuelve lo capturado (200)', async () => {
      const created = await seed('account-owner', LEGAL_PERSON_BODY);

      const response = await as('get', 'account-owner').expect(200);

      expect(response.body.data).toEqual(
        expect.objectContaining({
          id: created.body.data.id,
          taxId: 'ACM800101AB1',
        }),
      );
    });

    it('GET responde 404 si no se han capturado, sin crear perfil', async () => {
      await as('get', 'account-personal').expect(404);

      expect(profiles.rows).toHaveLength(0);
    });

    it('GET responde 404 si el perfil existe pero no tiene datos fiscales', async () => {
      profiles.rows.push({
        id: 'profile-personal',
        personalAccountId: 'account-personal',
        organizationId: null,
      } as BillingProfileEntity);

      await as('get', 'account-personal').expect(404);
    });

    it('un segundo POST para el mismo perfil responde 409 y no toca el registro', async () => {
      await seed('account-owner', LEGAL_PERSON_BODY);

      const response = await as('post', 'account-owner')
        .send({ ...LEGAL_PERSON_BODY, taxPostalCode: '64000' })
        .expect(409);

      expect(response.body.message).toMatch(/usa PUT/);
      expect(taxDetails.rows).toHaveLength(1);
      expect(taxDetails.rows[0].taxPostalCode).toBe('06600');
    });

    it('PUT reemplaza todos los campos y renueva updatedAt (200)', async () => {
      const created = await seed('account-owner', LEGAL_PERSON_BODY);
      await new Promise((resolve) => setTimeout(resolve, 5));

      const response = await as('put', 'account-owner')
        .send({
          legalName: 'ACME SERVICIOS SA DE CV',
          taxId: 'ASE900215XY9',
          personType: 'LEGAL_PERSON',
          invoiceUsageCode: 'S01',
          taxRegimeCode: '626',
          taxPostalCode: '64000',
        })
        .expect(200);

      expect(response.body.message).toBe(
        'Datos fiscales actualizados correctamente',
      );
      expect(response.body.data).toMatchObject({
        id: created.body.data.id,
        legalName: 'ACME SERVICIOS SA DE CV',
        taxId: 'ASE900215XY9',
        invoiceUsageCode: 'S01',
        taxRegimeCode: '626',
        taxPostalCode: '64000',
      });
      expect(new Date(response.body.data.updatedAt).getTime()).toBeGreaterThan(
        new Date(created.body.data.updatedAt).getTime(),
      );
      expect(taxDetails.rows).toHaveLength(1);
    });

    it('PUT responde 404 si no hay datos que reemplazar, y no los crea', async () => {
      await as('put', 'account-personal').send(NATURAL_PERSON_BODY).expect(404);

      expect(taxDetails.rows).toHaveLength(0);
      expect(profiles.rows).toHaveLength(0);
    });

    it('sin sesión responde 401', async () => {
      await request(app.getHttpServer())
        .get(ENDPOINT)
        .set('X-Account-Id', 'account-owner')
        .expect(401);
      await request(app.getHttpServer())
        .post(ENDPOINT)
        .send(LEGAL_PERSON_BODY)
        .expect(401);
    });
  });

  describe('autorización', () => {
    it.each([
      ['OWNER', 'account-owner', OWNER_USER_ID],
      ['ADMIN', 'account-admin', ADMIN_USER_ID],
    ])(
      'un %s (con BILLING.MANAGE y BILLING.READ) crea, consulta y reemplaza',
      async (_role, accountId, userId) => {
        await as('post', accountId, userId).send(LEGAL_PERSON_BODY).expect(201);
        await as('get', accountId, userId).expect(200);
        await as('put', accountId, userId).send(LEGAL_PERSON_BODY).expect(200);
      },
    );

    it('el dueño de una cuenta personal tiene los dos permisos sobre ella', async () => {
      await seed('account-personal', NATURAL_PERSON_BODY);
      await as('get', 'account-personal').expect(200);
      await as('put', 'account-personal').send(NATURAL_PERSON_BODY).expect(200);
    });

    it('un MEMBER (sin BILLING.*) recibe 403 en los tres métodos, aunque haya datos', async () => {
      await seed('account-owner', LEGAL_PERSON_BODY);

      await as('get', 'account-member', MEMBER_USER_ID).expect(403);
      await as('post', 'account-member', MEMBER_USER_ID)
        .send(LEGAL_PERSON_BODY)
        .expect(403);
      await as('put', 'account-member', MEMBER_USER_ID)
        .send({ ...LEGAL_PERSON_BODY, taxPostalCode: '64000' })
        .expect(403);

      expect(taxDetails.rows[0].taxPostalCode).toBe('06600');
    });

    it('una membresía inactiva recibe 403, aunque su rol sea OWNER', async () => {
      await as('get', 'account-owner-inactive', MEMBER_USER_ID).expect(403);
      await as('post', 'account-owner-inactive', MEMBER_USER_ID)
        .send(LEGAL_PERSON_BODY)
        .expect(403);
    });

    it('sin X-Account-Id responde 403', async () => {
      await request(app.getHttpServer())
        .get(ENDPOINT)
        .set('x-test-user', OWNER_USER_ID)
        .expect(403);
    });

    it('la autorización va antes que el 404: una cuenta inexistente recibe 403, no 404', async () => {
      await as('get', 'account-que-no-existe').expect(403);
      await as('put', 'account-que-no-existe')
        .send(LEGAL_PERSON_BODY)
        .expect(403);
    });
  });

  describe('aislamiento entre cuentas', () => {
    it('la cuenta personal y la organización del mismo usuario tienen registros separados', async () => {
      await seed('account-personal', NATURAL_PERSON_BODY);
      await seed('account-owner', LEGAL_PERSON_BODY);

      const personal = await as('get', 'account-personal').expect(200);
      const organization = await as('get', 'account-owner').expect(200);

      expect(personal.body.data.taxId).toBe('LOPA800101AB1');
      expect(organization.body.data.taxId).toBe('ACM800101AB1');
      expect(personal.body.data.billingProfileId).not.toBe(
        organization.body.data.billingProfileId,
      );
    });

    it('los miembros de una organización comparten el mismo registro', async () => {
      const created = await seed('account-owner', LEGAL_PERSON_BODY);

      const admin = await as('get', 'account-admin', ADMIN_USER_ID).expect(200);

      expect(admin.body.data.id).toBe(created.body.data.id);
    });

    it('nadie puede usar la cuenta de otro usuario: 403 para leer, crear o reemplazar', async () => {
      await seed('account-other-personal', NATURAL_PERSON_BODY, OTHER_USER_ID);
      await seed('account-other-owner', LEGAL_PERSON_BODY, OTHER_USER_ID);

      for (const accountId of [
        'account-other-personal',
        'account-other-owner',
      ]) {
        await as('get', accountId).expect(403);
        await as('post', accountId).send(LEGAL_PERSON_BODY).expect(403);
        await as('put', accountId).send(LEGAL_PERSON_BODY).expect(403);
      }
      expect(taxDetails.rows).toHaveLength(2);
    });

    it('los datos de otra organización no se ven desde la propia, que sigue en 404', async () => {
      await seed('account-other-owner', LEGAL_PERSON_BODY, OTHER_USER_ID);

      await as('get', 'account-owner').expect(404);
    });

    it('billingProfileId, accountId u organizationId en el cuerpo se ignoran', async () => {
      const other = await seed(
        'account-other-owner',
        LEGAL_PERSON_BODY,
        OTHER_USER_ID,
      );

      const response = await as('post', 'account-personal')
        .send({
          ...NATURAL_PERSON_BODY,
          billingProfileId: other.body.data.billingProfileId,
          accountId: 'account-other-owner',
          organizationId: OTHER_ORGANIZATION_ID,
        })
        .expect(201);

      expect(response.body.data.billingProfileId).not.toBe(
        other.body.data.billingProfileId,
      );

      await as('put', 'account-personal')
        .send({
          ...NATURAL_PERSON_BODY,
          taxPostalCode: '64000',
          billingProfileId: other.body.data.billingProfileId,
        })
        .expect(200);

      const otherAfter = await as(
        'get',
        'account-other-owner',
        OTHER_USER_ID,
      ).expect(200);
      expect(otherAfter.body.data).toMatchObject({
        taxId: 'ACM800101AB1',
        taxPostalCode: '06600',
      });
    });
  });

  describe('validaciones', () => {
    const invalidCases: Array<[string, Record<string, unknown>, RegExp]> = [
      [
        'nombre vacío',
        { legalName: '   ' },
        /nombre o razón social es obligatorio/,
      ],
      ['sin RFC', { taxId: undefined }, /RFC es obligatorio/],
      [
        'sin tipo de persona',
        { personType: undefined },
        /NATURAL_PERSON o LEGAL_PERSON/,
      ],
      [
        'tipo de persona desconocido',
        { personType: 'COMPANY' },
        /NATURAL_PERSON o LEGAL_PERSON/,
      ],
      [
        'sin uso de CFDI',
        { invoiceUsageCode: '' },
        /uso de CFDI es obligatorio/,
      ],
      [
        'sin régimen',
        { taxRegimeCode: undefined },
        /régimen fiscal es obligatorio/,
      ],
      [
        'sin código postal',
        { taxPostalCode: '' },
        /código postal fiscal es obligatorio/,
      ],
      [
        'RFC de persona física declarado como moral',
        { taxId: 'LOPA800101AB1' },
        /persona moral debe tener 12/,
      ],
      [
        'RFC con fecha imposible',
        { taxId: 'ACM801301AB1' },
        /fecha contenida en el RFC/,
      ],
      [
        'RFC genérico',
        {
          taxId: 'XAXX010101000',
          personType: 'NATURAL_PERSON',
          taxRegimeCode: '616',
          invoiceUsageCode: 'S01',
        },
        /RFC genéricos/,
      ],
      [
        'código postal de cuatro dígitos',
        { taxPostalCode: '6600' },
        /cinco dígitos/,
      ],
      ['código postal con letras', { taxPostalCode: '06A00' }, /cinco dígitos/],
      [
        'régimen inexistente',
        { taxRegimeCode: '999' },
        /régimen fiscal 999 no existe/,
      ],
      [
        'régimen de persona física en una moral',
        { taxRegimeCode: '612' },
        /régimen fiscal 612 no aplica a personas morales/,
      ],
      [
        'uso inexistente',
        { invoiceUsageCode: 'Z99' },
        /uso de CFDI Z99 no existe/,
      ],
      [
        'uso de nómina (CN01)',
        { invoiceUsageCode: 'CN01' },
        /uso de CFDI CN01 no existe/,
      ],
      [
        'deducción personal en una moral',
        { invoiceUsageCode: 'D01' },
        /uso de CFDI D01 no aplica a personas morales/,
      ],
    ];

    it.each(invalidCases)(
      'POST rechaza %s con 400, sin crear perfil',
      async (_name, override, message) => {
        const response = await as('post', 'account-owner')
          .send({ ...LEGAL_PERSON_BODY, ...override })
          .expect(400);

        expect(JSON.stringify(response.body.message)).toMatch(message);
        expect(taxDetails.rows).toHaveLength(0);
        expect(profiles.rows).toHaveLength(0);
      },
    );

    it.each(invalidCases)(
      'PUT rechaza %s con 400 y conserva lo guardado',
      async (_name, override, message) => {
        await seed('account-owner', LEGAL_PERSON_BODY);

        const response = await as('put', 'account-owner')
          .send({ ...LEGAL_PERSON_BODY, ...override })
          .expect(400);

        expect(JSON.stringify(response.body.message)).toMatch(message);
        expect(taxDetails.rows[0]).toMatchObject({
          taxId: 'ACM800101AB1',
          taxRegimeCode: '601',
        });
      },
    );

    it('rechaza un uso que el régimen no admite (persona física 605 con G03)', async () => {
      const response = await as('post', 'account-personal')
        .send({ ...NATURAL_PERSON_BODY, taxRegimeCode: '605' })
        .expect(400);

      expect(response.body.message).toMatch(
        /uso de CFDI G03 no está permitido para el régimen fiscal 605/,
      );
    });
  });

  describe('consulta interna', () => {
    /**
     * Petición del equipo interno a los datos fiscales de un perfil.
     *
     * @param billingProfileId - Perfil consultado.
     * @param key - Llave en `x-api-key`; `null` manda la petición sin llave.
     * @returns La petición de supertest.
     *
     * @example
     * ```ts
     * await internal(profileId).expect(200);
     * ```
     */
    function internal(
      billingProfileId: string,
      key: string | null = INTERNAL_KEY,
    ) {
      const req = request(app.getHttpServer()).get(
        `/api/v1/platform/billing-profiles/${billingProfileId}/tax-details`,
      );
      return key ? req.set('x-api-key', key) : req;
    }

    it('devuelve los datos y el propietario del perfil con la llave interna', async () => {
      const saved = await seed('account-owner', LEGAL_PERSON_BODY);
      const profileId = '0b8f4c2a-91d3-4f6e-8a57-3c2e1d9b7f10';
      // El repositorio en memoria no hace JOIN: se embebe el perfil como lo traería TypeORM.
      Object.assign(taxDetails.rows[0], {
        billingProfileId: profileId,
        billingProfile: {
          personalAccountId: null,
          organizationId: ORGANIZATION_ID,
        },
      });

      const response = await internal(profileId).expect(200);

      expect(response.body.data).toMatchObject({
        id: saved.body.data.id,
        taxId: 'ACM800101AB1',
        invoiceUsageCode: 'G03',
        organizationId: ORGANIZATION_ID,
        personalAccountId: null,
      });
    });

    it('404 si el perfil no tiene datos fiscales', async () => {
      await internal('0b8f4c2a-91d3-4f6e-8a57-3c2e1d9b7f10').expect(404);
    });

    it('400 si el id no es un uuid', async () => {
      await internal('no-es-uuid').expect(400);
    });

    it('401 sin la llave interna o con otra', async () => {
      await internal('0b8f4c2a-91d3-4f6e-8a57-3c2e1d9b7f10', null).expect(401);
      await internal(
        '0b8f4c2a-91d3-4f6e-8a57-3c2e1d9b7f10',
        'otra-llave',
      ).expect(401);
    });
  });
});
