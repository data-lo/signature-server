import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as request from 'supertest';
import { applyGlobalApiPrefix } from './../src/common/constants/api-prefix.constants';
import { GetAvailableCreditOffersUseCase } from './../src/billing/credits/get-available-credit-offers.use-case';
import { CreateDocumentCreditCheckoutUseCase } from './../src/billing/checkout/create-document-credit-checkout.use-case';
import { PaymentsController } from './../src/payments/payments.controller';
import { GetPublicStripePlansUseCase } from './../src/payments/applications/get-public-stripe-plans.use-case';
import { CreateSubscriptionCheckoutUseCase } from './../src/billing/checkout/create-subscription-checkout.use-case';
import { GetBillingAccessUseCase } from './../src/billing/entitlements/get-billing-access.use-case';
import { BillingOwnerService } from './../src/billing/profiles/billing-owner.service';
import { CancelSubscriptionUseCase } from './../src/billing/subscriptions/cancel-subscription.use-case';
import { ResumeSubscriptionUseCase } from './../src/billing/subscriptions/resume-subscription.use-case';
import { BillingCatalogService } from './../src/billing/catalog/billing-catalog.service';
import { BillingProfileEntity } from './../src/billing/profiles/billing-profile.entity';
import { CatalogPriceEntity } from './../src/billing/catalog/catalog-price.entity';
import { AccountEntity } from './../src/account/entities/account.entity';
import { ACCOUNT_TYPE_ENUM } from './../src/account/enums/account-type.enum';
import { CATALOG_PRICE_BILLING_MODE_ENUM } from './../src/billing/enums/catalog-price-billing-mode.enum';
import { CATALOG_ITEM_TYPE_ENUM } from './../src/billing/enums/catalog-item-type.enum';
import { CATALOG_SCOPE_SUBJECT_TYPE_ENUM } from './../src/billing/enums/catalog-scope-subject-type.enum';
import { CREDIT_TYPE_ENUM } from './../src/billing/enums/credit-type.enum';
import {
  createInMemoryRepository,
  InMemoryRepository,
} from './billing-e2e-fixtures';

const OFFERS_ENDPOINT = '/api/v1/payments/credit-offers';
const LEGACY_OFFERS_ENDPOINT = '/api/v1/payments/document-credit-offers';

const USER_ID = 'usuario-1';
const PERSONAL_ACCOUNT_ID = 'cuenta-personal-1';
const AJENA_ACCOUNT_ID = 'cuenta-de-otro';
const PLAN_TYPE = 'pro';

/** Sustituye al `JwtAuthGuard` global, que vive en `AuthModule` y no se importa acá. */
class FakeAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    context.switchToHttp().getRequest().user = {
      sub: USER_ID,
      email: 'comprador@ejemplo.com',
    };
    return true;
  }
}

/**
 * Un precio de paquete de créditos vendible, con su ítem, paquete y alcances ya cargados como los
 * devolvería el JOIN de `findAvailableCreditPrices`.
 */
function packPrice(options: {
  id: string;
  creditType: CREDIT_TYPE_ENUM;
  quantity: number;
  amount: number;
  planType?: string;
  stripePriceId?: string | null;
  scopes?: unknown[];
}) {
  return {
    id: options.id,
    stripePriceId:
      options.stripePriceId === undefined
        ? `price_${options.id}`
        : options.stripePriceId,
    amount: options.amount,
    currency: 'mxn',
    billingMode: CATALOG_PRICE_BILLING_MODE_ENUM.ONE_TIME,
    interval: null,
    intervalCount: null,
    eligiblePlanType: options.planType ?? PLAN_TYPE,
    isActive: true,
    effectiveFrom: null,
    effectiveTo: null,
    catalogItem: {
      name: `Paquete ${options.id}`,
      isActive: true,
      itemType: CATALOG_ITEM_TYPE_ENUM.DOCUMENT_CREDIT,
      creditPack: {
        quantity: options.quantity,
        creditType: options.creditType,
      },
      scopes: options.scopes ?? [],
    },
  };
}

const DOCUMENT_PRICE = packPrice({
  id: 'doc-pro',
  creditType: CREDIT_TYPE_ENUM.DOCUMENT,
  quantity: 1,
  amount: 10000,
});
const BIOMETRIC_PRICE = packPrice({
  id: 'bio-pro',
  creditType: CREDIT_TYPE_ENUM.BIOMETRIC,
  quantity: 5,
  amount: 25000,
});
/** Ruido que NO debe aparecer: otro plan, otro alcance y sin publicar en Stripe. */
const NOT_FOR_THIS_ACCOUNT = [
  packPrice({
    id: 'doc-premium',
    creditType: CREDIT_TYPE_ENUM.DOCUMENT,
    quantity: 10,
    amount: 50000,
    planType: 'premium',
  }),
  packPrice({
    id: 'bio-otra-org',
    creditType: CREDIT_TYPE_ENUM.BIOMETRIC,
    quantity: 50,
    amount: 90000,
    scopes: [
      {
        subjectType: CATALOG_SCOPE_SUBJECT_TYPE_ENUM.ORGANIZATION,
        subjectId: 'otra-organizacion',
      },
    ],
  }),
  packPrice({
    id: 'doc-sin-stripe',
    creditType: CREDIT_TYPE_ENUM.DOCUMENT,
    quantity: 3,
    amount: 20000,
    stripePriceId: null,
  }),
];

/**
 * Consulta de ofertas de créditos vista desde fuera: `GET /api/v1/payments/credit-offers`.
 *
 * Controlador, resolución del propietario, catálogo y caso de uso son el código real; sólo la base
 * es en memoria. Cubre la forma `{ document, biometric }` con las dos llaves siempre presentes, las
 * reglas de plan/alcance/Stripe y que un catálogo con dos ofertas del mismo tipo no elige ninguna.
 */
describe('Ofertas de créditos (e2e)', () => {
  let app: INestApplication;
  let catalogPrices: InMemoryRepository<never>;
  let billingProfiles: InMemoryRepository<never>;

  async function start(prices: unknown[], planType = PLAN_TYPE) {
    const accounts = createInMemoryRepository([
      {
        id: PERSONAL_ACCOUNT_ID,
        userId: USER_ID,
        accountType: ACCOUNT_TYPE_ENUM.PERSONAL,
        organizationId: null,
        isActive: true,
      },
      {
        id: AJENA_ACCOUNT_ID,
        userId: 'otro-usuario',
        accountType: ACCOUNT_TYPE_ENUM.PERSONAL,
        organizationId: null,
        isActive: true,
      },
    ] as never[]);
    billingProfiles = createInMemoryRepository([
      {
        id: 'perfil-1',
        personalAccountId: PERSONAL_ACCOUNT_ID,
        organizationId: null,
        currentPlanType: planType,
      },
    ] as never[]);
    catalogPrices = createInMemoryRepository(prices as never[]);

    const mocked = [
      CancelSubscriptionUseCase,
      ResumeSubscriptionUseCase,
      CreateDocumentCreditCheckoutUseCase,
      CreateSubscriptionCheckoutUseCase,
      GetBillingAccessUseCase,
      GetPublicStripePlansUseCase,
    ].map((provide) => ({ provide, useValue: { execute: jest.fn() } }));

    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [PaymentsController],
      providers: [
        ...mocked,
        GetAvailableCreditOffersUseCase,
        BillingOwnerService,
        BillingCatalogService,
        { provide: APP_GUARD, useClass: FakeAuthGuard },
        { provide: getRepositoryToken(AccountEntity), useValue: accounts },
        {
          provide: getRepositoryToken(BillingProfileEntity),
          useValue: billingProfiles,
        },
        {
          provide: getRepositoryToken(CatalogPriceEntity),
          useValue: catalogPrices,
        },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    applyGlobalApiPrefix(app);
    await app.init();
  }

  const getOffers = (path = OFFERS_ENDPOINT, accountId = PERSONAL_ACCOUNT_ID) =>
    request(app.getHttpServer()).get(path).set('X-Account-Id', accountId);

  afterEach(async () => {
    await app?.close();
  });

  it('una cuenta con ofertas de ambos tipos recibe dos objetos', async () => {
    await start([DOCUMENT_PRICE, BIOMETRIC_PRICE, ...NOT_FOR_THIS_ACCOUNT]);

    const response = await getOffers().expect(200);

    expect(response.body.data).toEqual({
      document: {
        catalogPriceId: 'doc-pro',
        name: 'Paquete doc-pro',
        quantity: 1,
        amount: 10000,
        currency: 'mxn',
        stripePriceId: 'price_doc-pro',
      },
      biometric: {
        catalogPriceId: 'bio-pro',
        name: 'Paquete bio-pro',
        quantity: 5,
        amount: 25000,
        currency: 'mxn',
        stripePriceId: 'price_bio-pro',
      },
    });
  });

  it('cuando falta una oferta, su llave llega en null', async () => {
    await start([DOCUMENT_PRICE, ...NOT_FOR_THIS_ACCOUNT]);

    const response = await getOffers().expect(200);

    expect(response.body.data.document).toMatchObject({
      catalogPriceId: 'doc-pro',
    });
    expect(response.body.data).toHaveProperty('biometric', null);
  });

  it('sin ofertas responde { document: null, biometric: null }', async () => {
    await start(NOT_FOR_THIS_ACCOUNT);

    const response = await getOffers().expect(200);

    expect(response.body.data).toEqual({ document: null, biometric: null });
  });

  it('las ofertas corresponden al plan vigente de la cuenta', async () => {
    await start([DOCUMENT_PRICE, ...NOT_FOR_THIS_ACCOUNT], 'premium');

    const response = await getOffers().expect(200);

    expect(response.body.data).toEqual({
      document: expect.objectContaining({ catalogPriceId: 'doc-premium' }),
      biometric: null,
    });
  });

  it('con dos ofertas vendibles del mismo tipo no elige ninguna y responde 500 sin exponer ids', async () => {
    await start([
      DOCUMENT_PRICE,
      packPrice({
        id: 'doc-pro-2',
        creditType: CREDIT_TYPE_ENUM.DOCUMENT,
        quantity: 10,
        amount: 80000,
      }),
      BIOMETRIC_PRICE,
    ]);

    const response = await getOffers().expect(500);

    expect(JSON.stringify(response.body)).not.toContain('doc-pro');
  });

  it('una cuenta ajena responde 403', async () => {
    await start([DOCUMENT_PRICE]);

    await getOffers(OFFERS_ENDPOINT, AJENA_ACCOUNT_ID).expect(403);
  });

  /** Ruta obsoleta: la usa la versión anterior de la app mientras se despliega la nueva. */
  it('el endpoint obsoleto devuelve las mismas ofertas como arreglo', async () => {
    await start([DOCUMENT_PRICE, BIOMETRIC_PRICE]);

    const response = await getOffers(LEGACY_OFFERS_ENDPOINT).expect(200);

    expect(response.body.data).toEqual([
      expect.objectContaining({
        catalogPriceId: 'doc-pro',
        creditType: CREDIT_TYPE_ENUM.DOCUMENT,
        quantity: 1,
        documentsGranted: 1,
      }),
      expect.objectContaining({
        catalogPriceId: 'bio-pro',
        creditType: CREDIT_TYPE_ENUM.BIOMETRIC,
        quantity: 5,
        documentsGranted: 5,
      }),
    ]);
  });
});
