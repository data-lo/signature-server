import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import Stripe = require('stripe');
import { CatalogSyncService } from './catalog-sync.service';
import { CatalogItemEntity } from './catalog-item.entity';
import { CatalogPriceEntity } from './catalog-price.entity';
import { CreditPackEntity } from './credit-pack.entity';
import { PlanEntity } from './plan.entity';
import { CATALOG_ITEM_TYPE_ENUM } from '../enums/catalog-item-type.enum';
import { CATALOG_PRICE_BILLING_MODE_ENUM } from '../enums/catalog-price-billing-mode.enum';
import { CATALOG_SOURCE_ENUM } from '../enums/catalog-source.enum';
import { BILLING_INTERVAL_ENUM } from '../enums/billing-interval.enum';
import { CREDIT_TYPE_ENUM } from '../enums/credit-type.enum';
import {
  ConflictingCreditOfferException,
  MissingDocumentPackMetadataException,
} from './exceptions/catalog-sync.exceptions';
import { CATALOG_SCOPE_SUBJECT_TYPE_ENUM } from '../enums/catalog-scope-subject-type.enum';

function repository() {
  return {
    findOne: jest.fn(),
    find: jest.fn().mockResolvedValue([]),
    create: jest.fn((data) => ({ ...data })),
    save: jest.fn(async (data) => ({ id: data.id ?? 'generated-id', ...data })),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
}

function product(overrides: Partial<Stripe.Product> = {}): Stripe.Product {
  return {
    id: 'prod_1',
    name: 'Premium',
    active: true,
    metadata: {},
    ...overrides,
  } as Stripe.Product;
}

function planProduct(overrides: Partial<Stripe.Product> = {}): Stripe.Product {
  return product({
    metadata: {
      catalogType: 'plan',
      planType: 'premium',
      documentsIncluded: '20',
    },
    ...overrides,
  });
}

function creditProduct(
  overrides: Partial<Stripe.Product> = {},
): Stripe.Product {
  return product({
    id: 'prod_credits',
    name: '50 documentos',
    metadata: { catalogType: 'document_pack', documentsGranted: '50' },
    ...overrides,
  });
}

function price(overrides: Partial<Stripe.Price> = {}): Stripe.Price {
  return {
    id: 'price_1',
    active: true,
    currency: 'mxn',
    unit_amount: 49900,
    metadata: {},
    recurring: { interval: 'month', interval_count: 1 },
    ...overrides,
  } as Stripe.Price;
}

describe('CatalogSyncService', () => {
  let service: CatalogSyncService;
  let itemRepository: ReturnType<typeof repository>;
  let priceRepository: ReturnType<typeof repository>;
  let planRepository: ReturnType<typeof repository>;
  let packRepository: ReturnType<typeof repository>;

  beforeEach(async () => {
    itemRepository = repository();
    priceRepository = repository();
    planRepository = repository();
    packRepository = repository();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CatalogSyncService,
        {
          provide: getRepositoryToken(CatalogItemEntity),
          useValue: itemRepository,
        },
        {
          provide: getRepositoryToken(CatalogPriceEntity),
          useValue: priceRepository,
        },
        { provide: getRepositoryToken(PlanEntity), useValue: planRepository },
        {
          provide: getRepositoryToken(CreditPackEntity),
          useValue: packRepository,
        },
      ],
    }).compile();
    service = module.get(CatalogSyncService);
  });

  it('ignora productos sin metadata.catalogType', async () => {
    await service.syncProductUpserted(product());
    expect(itemRepository.save).not.toHaveBeenCalled();
  });

  it('product.created de plan crea catalog_item y plan vinculados', async () => {
    itemRepository.findOne.mockResolvedValue(null);
    planRepository.findOne.mockResolvedValue(null);

    await service.syncProductUpserted(planProduct());

    expect(itemRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        itemType: CATALOG_ITEM_TYPE_ENUM.PLAN,
        source: CATALOG_SOURCE_ENUM.STRIPE,
        stripeProductId: 'prod_1',
      }),
    );
    expect(planRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        planType: 'premium',
        catalogItemId: 'generated-id',
        documentsIncluded: 20,
      }),
    );
  });

  it('product.created de créditos crea ítem y detalle sin requerir un precio', async () => {
    itemRepository.findOne.mockResolvedValue(null);
    packRepository.findOne.mockResolvedValue(null);

    await service.syncProductUpserted(creditProduct());

    expect(itemRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        itemType: CATALOG_ITEM_TYPE_ENUM.DOCUMENT_CREDIT,
      }),
    );
    expect(packRepository.create).toHaveBeenCalledWith({
      catalogItemId: 'generated-id',
      quantity: 50,
      creditType: CREDIT_TYPE_ENUM.DOCUMENT,
    });
  });

  it('un paquete con metadata.creditType BIOMETRIC acredita créditos biométricos', async () => {
    itemRepository.findOne.mockResolvedValue(null);
    packRepository.findOne.mockResolvedValue(null);

    await service.syncProductUpserted(
      creditProduct({
        metadata: {
          catalogType: 'document_pack',
          documentsGranted: '20',
          creditType: 'biometric',
        },
      }),
    );

    expect(packRepository.create).toHaveBeenCalledWith({
      catalogItemId: 'generated-id',
      quantity: 20,
      creditType: CREDIT_TYPE_ENUM.BIOMETRIC,
    });
  });

  /**
   * Los productos dados de alta en Stripe antes de la migración 109 llevan los nombres viejos del
   * enum: tienen que seguir sincronizándose al tipo nuevo sin tocarlos en el panel.
   */
  it.each([
    ['biometric_signature', CREDIT_TYPE_ENUM.BIOMETRIC],
    ['DOCUMENT_SIGNATURE', CREDIT_TYPE_ENUM.DOCUMENT],
  ])(
    'acepta el nombre anterior %s en metadata.creditType',
    async (legacyValue, expected) => {
      itemRepository.findOne.mockResolvedValue(null);
      packRepository.findOne.mockResolvedValue(null);

      await service.syncProductUpserted(
        creditProduct({
          metadata: {
            catalogType: 'document_pack',
            documentsGranted: '20',
            creditType: legacyValue,
          },
        }),
      );

      expect(packRepository.create).toHaveBeenCalledWith({
        catalogItemId: 'generated-id',
        quantity: 20,
        creditType: expected,
      });
    },
  );

  it('rechaza un metadata.creditType desconocido en vez de acreditar el tipo equivocado', async () => {
    itemRepository.findOne.mockResolvedValue(null);
    packRepository.findOne.mockResolvedValue(null);

    await expect(
      service.syncProductUpserted(
        creditProduct({
          metadata: {
            catalogType: 'document_pack',
            documentsGranted: '20',
            creditType: 'FACIAL',
          },
        }),
      ),
    ).rejects.toBeInstanceOf(MissingDocumentPackMetadataException);
    expect(packRepository.create).not.toHaveBeenCalled();
  });

  it('no desactiva un catalog_item manual cuando se elimina su producto de Stripe', async () => {
    itemRepository.findOne.mockResolvedValue({
      id: 'manual-plan-item',
      itemType: CATALOG_ITEM_TYPE_ENUM.PLAN,
      source: CATALOG_SOURCE_ENUM.MANUAL,
      isActive: true,
      stripeProductId: 'prod_1',
    });

    await service.syncProductDeleted(planProduct());

    expect(itemRepository.save).not.toHaveBeenCalled();
  });

  it('vincula un plan manual a Stripe sin crear un segundo catalog_item', async () => {
    const manualItem = {
      id: 'manual-plan-item',
      itemType: CATALOG_ITEM_TYPE_ENUM.PLAN,
      source: CATALOG_SOURCE_ENUM.MANUAL,
      name: 'Plan configurado internamente',
      isActive: true,
      stripeProductId: null,
    };
    const manualPlan = {
      planType: 'premium',
      catalogItemId: 'manual-plan-item',
      stripeProductId: null,
      creationSource: 'MANUAL',
      name: 'Plan configurado internamente',
      isActive: true,
      documentsIncluded: 99,
    };
    planRepository.findOne.mockResolvedValue(manualPlan);
    itemRepository.findOne.mockResolvedValue(manualItem);

    await service.syncProductUpserted(planProduct());

    expect(itemRepository.create).not.toHaveBeenCalled();
    expect(itemRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'manual-plan-item',
        stripeProductId: 'prod_1',
        name: 'Plan configurado internamente',
      }),
    );
    expect(planRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        catalogItemId: 'manual-plan-item',
        stripeProductId: 'prod_1',
        documentsIncluded: 99,
      }),
    );
  });

  it('price.created de plan asegura ítem, plan y catalog_price recurrente', async () => {
    itemRepository.findOne.mockResolvedValue(null);
    planRepository.findOne.mockResolvedValue(null);
    priceRepository.findOne.mockResolvedValue(null);

    await service.syncPriceUpserted(price(), planProduct());

    expect(planRepository.save).toHaveBeenCalled();
    expect(priceRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        source: CATALOG_SOURCE_ENUM.STRIPE,
        stripePriceId: 'price_1',
        billingMode: CATALOG_PRICE_BILLING_MODE_ENUM.RECURRING,
        interval: BILLING_INTERVAL_ENUM.MONTH,
        intervalCount: 1,
      }),
    );
  });

  it('price.created de créditos completa el detalle y crea catalog_price de pago único', async () => {
    const item = {
      id: 'credit-item',
      source: CATALOG_SOURCE_ENUM.STRIPE,
      itemType: CATALOG_ITEM_TYPE_ENUM.DOCUMENT_CREDIT,
    };
    itemRepository.findOne.mockResolvedValue(item);
    packRepository.findOne.mockResolvedValue(null);
    priceRepository.findOne.mockResolvedValue(null);

    await service.syncPriceUpserted(
      price({ recurring: null } as Partial<Stripe.Price>),
      creditProduct(),
    );

    expect(packRepository.create).toHaveBeenCalledWith({
      catalogItemId: 'credit-item',
      quantity: 50,
      creditType: CREDIT_TYPE_ENUM.DOCUMENT,
    });
    expect(priceRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        catalogItemId: 'credit-item',
        billingMode: CATALOG_PRICE_BILLING_MODE_ENUM.ONE_TIME,
        interval: null,
      }),
    );
  });

  /** Regla de una oferta por tipo de crédito y cuenta, aplicada al sincronizar desde Stripe. */
  describe('unicidad de la oferta por tipo de crédito', () => {
    const creditItem = (scopes: unknown[] = []) => ({
      id: 'credit-item',
      source: CATALOG_SOURCE_ENUM.STRIPE,
      itemType: CATALOG_ITEM_TYPE_ENUM.DOCUMENT_CREDIT,
      scopes,
    });
    const premiumPackProduct = (creditType = 'DOCUMENT') =>
      creditProduct({
        metadata: {
          catalogType: 'document_pack',
          documentsGranted: '50',
          eligiblePlanType: 'premium',
          creditType,
        },
      });
    const packPrice = (overrides: Partial<Stripe.Price> = {}) =>
      price({
        id: 'price_new',
        recurring: null,
        ...overrides,
      } as Partial<Stripe.Price>);
    const scope = (subjectId: string) => ({
      subjectType: CATALOG_SCOPE_SUBJECT_TYPE_ENUM.ORGANIZATION,
      subjectId,
    });

    beforeEach(() => {
      packRepository.findOne.mockResolvedValue(null);
      priceRepository.findOne.mockResolvedValue(null);
      planRepository.findOne.mockResolvedValue({ planType: 'premium' });
    });

    it('rechaza una segunda oferta vigente del mismo tipo y plan, sin crear el precio', async () => {
      itemRepository.findOne.mockResolvedValue(creditItem());
      priceRepository.find.mockResolvedValue([
        { id: 'catalog-price-old', catalogItem: { scopes: [] } },
      ]);

      await expect(
        service.syncPriceUpserted(packPrice(), premiumPackProduct()),
      ).rejects.toBeInstanceOf(ConflictingCreditOfferException);
      expect(priceRepository.create).not.toHaveBeenCalled();
    });

    it('busca conflictos del mismo tipo, plan y vigencia, excluyendo el propio precio', async () => {
      itemRepository.findOne.mockResolvedValue(creditItem());

      await service.syncPriceUpserted(
        packPrice(),
        premiumPackProduct('BIOMETRIC'),
      );

      const { where } = priceRepository.find.mock.calls[0][0];
      expect(where).toHaveLength(2);
      for (const condition of where) {
        expect(condition).toEqual(
          expect.objectContaining({
            isActive: true,
            billingMode: CATALOG_PRICE_BILLING_MODE_ENUM.ONE_TIME,
            eligiblePlanType: 'premium',
            catalogItem: expect.objectContaining({
              isActive: true,
              itemType: CATALOG_ITEM_TYPE_ENUM.DOCUMENT_CREDIT,
              creditPack: { creditType: CREDIT_TYPE_ENUM.BIOMETRIC },
            }),
          }),
        );
        expect(condition.stripePriceId).toMatchObject({
          _type: 'not',
          _value: 'price_new',
        });
      }
      expect(priceRepository.create).toHaveBeenCalled();
    });

    it('permite la oferta si los alcances de los dos ítems no se cruzan', async () => {
      itemRepository.findOne.mockResolvedValue(creditItem([scope('org-1')]));
      priceRepository.find.mockResolvedValue([
        {
          id: 'catalog-price-other',
          catalogItem: { scopes: [scope('org-2')] },
        },
      ]);

      await service.syncPriceUpserted(packPrice(), premiumPackProduct());

      expect(priceRepository.create).toHaveBeenCalled();
    });

    it('rechaza si una de las dos ofertas es global', async () => {
      itemRepository.findOne.mockResolvedValue(creditItem([scope('org-1')]));
      priceRepository.find.mockResolvedValue([
        { id: 'catalog-price-global', catalogItem: { scopes: [] } },
      ]);

      await expect(
        service.syncPriceUpserted(packPrice(), premiumPackProduct()),
      ).rejects.toBeInstanceOf(ConflictingCreditOfferException);
    });

    it('no valida un precio archivado: desactivarlo nunca crea un duplicado', async () => {
      itemRepository.findOne.mockResolvedValue(creditItem());

      await service.syncPriceUpserted(
        packPrice({ active: false }),
        premiumPackProduct(),
      );

      expect(priceRepository.find).not.toHaveBeenCalled();
    });
  });

  it('versiona un precio de plan con el mismo stripePriceId si cambia el importe', async () => {
    const item = {
      id: 'plan-item',
      source: CATALOG_SOURCE_ENUM.STRIPE,
      itemType: CATALOG_ITEM_TYPE_ENUM.PLAN,
    };
    const plan = {
      planType: 'premium',
      catalogItemId: 'plan-item',
      stripeProductId: 'prod_1',
      creationSource: 'STRIPE',
      documentsIncluded: 20,
    };
    const currentPrice = {
      id: 'catalog-price-1',
      catalogItemId: 'plan-item',
      eligiblePlanType: null,
      amount: 49900,
      currency: 'mxn',
      billingMode: CATALOG_PRICE_BILLING_MODE_ENUM.RECURRING,
      interval: BILLING_INTERVAL_ENUM.MONTH,
      intervalCount: 1,
      isActive: true,
      effectiveTo: null,
    };
    itemRepository.findOne.mockResolvedValue(item);
    planRepository.findOne.mockResolvedValue(plan);
    priceRepository.findOne.mockResolvedValue(currentPrice);

    await service.syncPriceUpserted(
      price({ unit_amount: 59900 }),
      planProduct(),
    );

    expect(priceRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'catalog-price-1', isActive: false }),
    );
    expect(priceRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        stripePriceId: 'price_1',
        amount: 59900,
        isActive: true,
      }),
    );
  });

  it('no permite precio recurrente para créditos', async () => {
    const item = {
      id: 'credit-item',
      source: CATALOG_SOURCE_ENUM.STRIPE,
      itemType: CATALOG_ITEM_TYPE_ENUM.DOCUMENT_CREDIT,
    };
    itemRepository.findOne.mockResolvedValue(item);

    await service.syncPriceUpserted(price(), creditProduct());

    expect(priceRepository.create).not.toHaveBeenCalled();
  });
});
