import {
  CanActivate,
  ExecutionContext,
  INestApplication,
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
import { GetBillingProfileTaxDetailsUseCase } from './../src/billing/tax-details/get-billing-profile-tax-details.use-case';
import { GetBillingTaxDetailsUseCase } from './../src/billing/tax-details/get-billing-tax-details.use-case';
import { InternalBillingTaxDetailsController } from './../src/billing/tax-details/internal-billing-tax-details.controller';
import { UpsertBillingTaxDetailsUseCase } from './../src/billing/tax-details/upsert-billing-tax-details.use-case';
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

/** Usuario con cuenta personal y además OWNER de la organización. */
const OWNER_USER_ID = 'user-owner';
/** Usuario MEMBER de la misma organización. */
const MEMBER_USER_ID = 'user-member';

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
    id: 'account-member',
    userId: MEMBER_USER_ID,
    accountType: ACCOUNT_TYPE_ENUM.ORGANIZATION,
    organizationId: ORGANIZATION_ID,
    roleId: SYSTEM_ROLE_NAME_ENUM.MEMBER,
    isActive: true,
  },
];

const LEGAL_PERSON_BODY = {
  legalName: '  ACME SA DE CV  ',
  taxId: 'acm 800101 ab1',
  personType: 'LEGAL_PERSON',
  invoicePurpose: 'g03',
  taxRegimeCode: '601',
  taxPostalCode: '06600',
};

const NATURAL_PERSON_BODY = {
  legalName: 'ANA LÓPEZ PÉREZ',
  taxId: 'LOPA800101AB1',
  personType: 'NATURAL_PERSON',
  invoicePurpose: 'G03',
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
 * Sólo las tablas van en memoria; las restricciones de Postgres las cubre
 * `billing-tax-details-constraints.e2e-spec.ts`.
 */
describe('Datos fiscales de facturación (e2e)', () => {
  let app: INestApplication;
  let profiles: InMemoryRepository<BillingProfileEntity>;
  let taxDetails: InMemoryRepository<BillingTaxDetailsEntity> & {
    merge: jest.Mock;
  };

  beforeAll(async () => {
    /** Ocupa el lugar de `JwtAuthGuard`: el usuario sale del header `x-test-user`. */
    class StubAuthGuard implements CanActivate {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        req.user = { sub: req.headers['x-test-user'] ?? OWNER_USER_ID };
        return true;
      }
    }

    const accounts = createInMemoryRepository(
      ACCOUNTS as (AccountEntity & { id: string })[],
    );
    profiles = createInMemoryRepository<BillingProfileEntity>();
    taxDetails = Object.assign(
      createInMemoryRepository<BillingTaxDetailsEntity>(),
      {
        merge: jest.fn((entity: object, ...changes: object[]) =>
          Object.assign(entity, ...changes),
        ),
      },
    );

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [MetricsModule.register({ enabled: false, path: '/metrics' })],
      controllers: [
        BillingTaxDetailsController,
        InternalBillingTaxDetailsController,
      ],
      providers: [
        GetBillingTaxDetailsUseCase,
        UpsertBillingTaxDetailsUseCase,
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
   * await as('put', 'account-owner').send(body).expect(200);
   * ```
   */
  function as(
    method: 'get' | 'put',
    accountId: string,
    userId = OWNER_USER_ID,
  ): request.Test {
    return request(app.getHttpServer())
      [method](ENDPOINT)
      .set('X-Account-Id', accountId)
      .set('x-test-user', userId);
  }

  describe('captura y actualización', () => {
    it('guarda los datos de una cuenta personal, normalizados', async () => {
      const response = await as('put', 'account-personal')
        .send(NATURAL_PERSON_BODY)
        .expect(200);

      expect(response.body.message).toBe(
        'Datos fiscales guardados correctamente',
      );
      expect(response.body.data).toMatchObject({
        legalName: 'ANA LÓPEZ PÉREZ',
        taxId: 'LOPA800101AB1',
        personType: 'NATURAL_PERSON',
      });
      expect(profiles.rows).toHaveLength(1);
      expect(profiles.rows[0]).toMatchObject({
        personalAccountId: 'account-personal',
        organizationId: null,
      });
    });

    it('guarda los de una organización en su perfil, aparte del personal del mismo usuario', async () => {
      await as('put', 'account-personal').send(NATURAL_PERSON_BODY).expect(200);
      const response = await as('put', 'account-owner')
        .send(LEGAL_PERSON_BODY)
        .expect(200);

      expect(response.body.data).toMatchObject({
        legalName: 'ACME SA DE CV',
        taxId: 'ACM800101AB1',
        invoicePurpose: 'G03',
      });
      expect(profiles.rows).toHaveLength(2);
      expect(taxDetails.rows).toHaveLength(2);
      const orgProfile = profiles.rows.find(
        (p) => p.organizationId === ORGANIZATION_ID,
      );
      expect(response.body.data.billingProfileId).toBe(orgProfile?.id);
    });

    it('actualiza el registro existente en vez de crear otro', async () => {
      await as('put', 'account-owner').send(LEGAL_PERSON_BODY).expect(200);
      const response = await as('put', 'account-owner')
        .send({
          ...LEGAL_PERSON_BODY,
          taxRegimeCode: '626',
          taxPostalCode: '64000',
        })
        .expect(200);

      expect(response.body.message).toBe(
        'Datos fiscales actualizados correctamente',
      );
      expect(taxDetails.rows).toHaveLength(1);
      expect(taxDetails.rows[0]).toMatchObject({
        taxRegimeCode: '626',
        taxPostalCode: '64000',
      });
    });

    it('ignora campos que no son fiscales (id, billingProfileId)', async () => {
      const response = await as('put', 'account-personal')
        .send({ ...NATURAL_PERSON_BODY, id: 'otro', billingProfileId: 'ajeno' })
        .expect(200);

      expect(response.body.data.id).not.toBe('otro');
      expect(response.body.data.billingProfileId).toBe(profiles.rows[0].id);
    });

    it('GET responde null mientras no se capturan, y sin crear perfil', async () => {
      const response = await as('get', 'account-personal').expect(200);

      expect(response.body.data).toBeNull();
      expect(profiles.rows).toHaveLength(0);
    });

    it('GET devuelve lo capturado al OWNER; un MEMBER sin BILLING.READ recibe 403', async () => {
      await as('put', 'account-owner').send(LEGAL_PERSON_BODY).expect(200);

      const owner = await as('get', 'account-owner').expect(200);
      expect(owner.body.data.taxId).toBe('ACM800101AB1');

      await as('get', 'account-member', MEMBER_USER_ID).expect(403);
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
        'tipo de persona desconocido',
        { personType: 'COMPANY' },
        /NATURAL_PERSON o LEGAL_PERSON/,
      ],
      ['sin uso de CFDI', { invoicePurpose: '' }, /uso de CFDI es obligatorio/],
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
          invoicePurpose: 'S01',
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
        { invoicePurpose: 'Z99' },
        /uso de CFDI Z99 no existe/,
      ],
      [
        'uso de nómina (CN01) fuera del catálogo aplicable',
        { invoicePurpose: 'CN01' },
        /uso de CFDI CN01 no existe/,
      ],
      [
        'deducción personal en una moral',
        { invoicePurpose: 'D01' },
        /uso de CFDI D01 no aplica a personas morales/,
      ],
    ];

    it.each(invalidCases)(
      'rechaza %s con 400',
      async (_name, override, message) => {
        const response = await as('put', 'account-owner')
          .send({ ...LEGAL_PERSON_BODY, ...override })
          .expect(400);

        expect(JSON.stringify(response.body.message)).toMatch(message);
        expect(taxDetails.rows).toHaveLength(0);
      },
    );

    it('rechaza un uso que el régimen no admite (persona física 605 con G03)', async () => {
      const response = await as('put', 'account-personal')
        .send({ ...NATURAL_PERSON_BODY, taxRegimeCode: '605' })
        .expect(400);

      expect(response.body.message).toMatch(
        /uso de CFDI G03 no está permitido para el régimen fiscal 605/,
      );
    });

    it('no crea el perfil de facturación cuando los datos se rechazan', async () => {
      await as('put', 'account-personal')
        .send({ ...NATURAL_PERSON_BODY, taxPostalCode: '1' })
        .expect(400);

      expect(profiles.rows).toHaveLength(0);
    });
  });

  describe('permisos', () => {
    it('un MEMBER no puede capturar los datos de la organización (sin BILLING.MANAGE)', async () => {
      await as('put', 'account-member', MEMBER_USER_ID)
        .send(LEGAL_PERSON_BODY)
        .expect(403);

      expect(taxDetails.rows).toHaveLength(0);
    });

    it('nadie usa una cuenta ajena: el MEMBER con la cuenta personal del OWNER recibe 403', async () => {
      await as('put', 'account-personal', MEMBER_USER_ID)
        .send(NATURAL_PERSON_BODY)
        .expect(403);
      await as('get', 'account-personal', MEMBER_USER_ID).expect(403);
    });

    it('sin cuenta activa responde 403', async () => {
      await request(app.getHttpServer()).get(ENDPOINT).expect(403);
    });
  });

  describe('consulta interna', () => {
    /**
     * Petición del equipo interno a los datos fiscales de un perfil.
     *
     * @param billingProfileId - Perfil consultado.
     * @param key - Llave en `x-api-key`; omitirla manda la petición sin llave.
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
      const saved = await as('put', 'account-owner')
        .send(LEGAL_PERSON_BODY)
        .expect(200);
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
        organizationId: ORGANIZATION_ID,
        personalAccountId: null,
      });
      expect(response.body.data.billingProfile).toBeUndefined();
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
