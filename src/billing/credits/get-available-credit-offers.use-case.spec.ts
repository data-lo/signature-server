import { ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { GetAvailableCreditOffersUseCase } from './get-available-credit-offers.use-case';
import { BillingOwnerService } from '../profiles/billing-owner.service';
import { BillingCatalogService } from '../catalog/billing-catalog.service';
import { CREDIT_TYPE_ENUM } from '../enums/credit-type.enum';
import { DuplicateCreditOfferException } from '../exceptions/billing.exceptions';

const PERSONAL_OWNER = {
  personalAccountId: 'account-1',
  organizationId: null,
};

/** Un precio del catálogo local, tal como lo devuelve `findAvailableCreditOffers`. */
function precio(overrides: Record<string, unknown> = {}) {
  return {
    id: 'catalog-price-1',
    stripePriceId: 'price_extra_doc',
    amount: 3900,
    currency: 'mxn',
    catalogItemId: 'catalog-item-1',
    catalogItem: {
      name: 'Documento adicional',
      creditPack: { quantity: 1, creditType: CREDIT_TYPE_ENUM.DOCUMENT },
    },
    ...overrides,
  };
}

function precioBiometrico() {
  return precio({
    id: 'catalog-price-bio',
    stripePriceId: 'price_bio_5',
    amount: 15000,
    catalogItem: {
      name: 'Paquete de 5 firmas biométricas',
      creditPack: { quantity: 5, creditType: CREDIT_TYPE_ENUM.BIOMETRIC },
    },
  });
}

/** Lo que responde el catálogo: un precio (o `null`) por tipo. */
function porTipo(
  document: unknown = null,
  biometric: unknown = null,
): Record<CREDIT_TYPE_ENUM, unknown> {
  return {
    [CREDIT_TYPE_ENUM.DOCUMENT]: document,
    [CREDIT_TYPE_ENUM.BIOMETRIC]: biometric,
  };
}

describe('GetAvailableCreditOffersUseCase', () => {
  let useCase: GetAvailableCreditOffersUseCase;
  let billingOwnerService: {
    resolveOwner: jest.Mock;
    findProfileByOwner: jest.Mock;
  };
  let billingCatalogService: { findAvailableCreditOffers: jest.Mock };

  beforeEach(async () => {
    billingOwnerService = {
      resolveOwner: jest.fn().mockResolvedValue(PERSONAL_OWNER),
      findProfileByOwner: jest
        .fn()
        .mockResolvedValue({ id: 'perfil-1', currentPlanType: 'free' }),
    };
    billingCatalogService = {
      findAvailableCreditOffers: jest.fn().mockResolvedValue(porTipo()),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GetAvailableCreditOffersUseCase,
        { provide: BillingOwnerService, useValue: billingOwnerService },
        { provide: BillingCatalogService, useValue: billingCatalogService },
      ],
    }).compile();

    useCase = module.get(GetAvailableCreditOffersUseCase);
  });

  const consultar = () =>
    useCase.execute({ userId: 'user-1', accountId: 'account-1' });

  describe('con ofertas', () => {
    it('una cuenta con ofertas de ambos tipos recibe dos objetos', async () => {
      billingCatalogService.findAvailableCreditOffers.mockResolvedValue(
        porTipo(precio(), precioBiometrico()),
      );

      await expect(consultar()).resolves.toEqual({
        document: {
          catalogPriceId: 'catalog-price-1',
          name: 'Documento adicional',
          quantity: 1,
          amount: 3900,
          currency: 'mxn',
          stripePriceId: 'price_extra_doc',
        },
        biometric: {
          catalogPriceId: 'catalog-price-bio',
          name: 'Paquete de 5 firmas biométricas',
          quantity: 5,
          amount: 15000,
          currency: 'mxn',
          stripePriceId: 'price_bio_5',
        },
      });
    });

    it('cuando falta la oferta biométrica, su llave llega en null', async () => {
      billingCatalogService.findAvailableCreditOffers.mockResolvedValue(
        porTipo(precio(), null),
      );

      const ofertas = await consultar();

      expect(ofertas.document).toMatchObject({ quantity: 1 });
      expect(ofertas).toHaveProperty('biometric', null);
    });

    it('cuando falta la oferta de documentos, su llave llega en null', async () => {
      billingCatalogService.findAvailableCreditOffers.mockResolvedValue(
        porTipo(null, precioBiometrico()),
      );

      const ofertas = await consultar();

      expect(ofertas).toHaveProperty('document', null);
      expect(ofertas.biometric).toMatchObject({ quantity: 5 });
    });

    /**
     * El plan sale del perfil resuelto en el servidor, nunca de la petición: es lo que impide
     * que alguien pida las tarifas de Premium desde una cuenta Free.
     */
    it('consulta el catálogo con el plan del perfil y el propietario de la cuenta', async () => {
      billingOwnerService.findProfileByOwner.mockResolvedValue({
        id: 'perfil-1',
        currentPlanType: 'premium',
        cancelAtPeriodEnd: true,
      });

      await consultar();

      expect(
        billingCatalogService.findAvailableCreditOffers,
      ).toHaveBeenCalledWith('premium', PERSONAL_OWNER);
    });
  });

  describe('sin ofertas que mostrar', () => {
    /** Es un estado normal del catálogo, y la pantalla lo dibuja como tal. */
    it('un plan sin paquetes devuelve las dos llaves en null', async () => {
      await expect(consultar()).resolves.toEqual({
        document: null,
        biometric: null,
      });
    });

    /**
     * No se cae a `free` por defecto: inventar un plan ofrecería las tarifas de Free a una cuenta
     * cuyo estado real es "todavía no lo sé".
     */
    it('una cuenta sin perfil no tiene ofertas y no consulta el catálogo', async () => {
      billingOwnerService.findProfileByOwner.mockResolvedValue(null);

      await expect(consultar()).resolves.toEqual({
        document: null,
        biometric: null,
      });
      expect(
        billingCatalogService.findAvailableCreditOffers,
      ).not.toHaveBeenCalled();
    });

    it('un perfil sin plan vigente tampoco tiene ofertas', async () => {
      billingOwnerService.findProfileByOwner.mockResolvedValue({
        id: 'perfil-1',
        currentPlanType: null,
      });

      await expect(consultar()).resolves.toEqual({
        document: null,
        biometric: null,
      });
      expect(
        billingCatalogService.findAvailableCreditOffers,
      ).not.toHaveBeenCalled();
    });
  });

  describe('errores', () => {
    /** Ofertas duplicadas: el catálogo no elige una al azar y el error llega tal cual. */
    it('propaga el error de ofertas duplicadas del catálogo', async () => {
      billingCatalogService.findAvailableCreditOffers.mockRejectedValue(
        new DuplicateCreditOfferException(),
      );

      await expect(consultar()).rejects.toBeInstanceOf(
        DuplicateCreditOfferException,
      );
    });

    /** `resolveOwner` comprueba de paso la membresía: un `X-Account-Id` ajeno no ve nada. */
    it('propaga el 403 de una cuenta que no es del usuario', async () => {
      billingOwnerService.resolveOwner.mockRejectedValue(
        new ForbiddenException('No perteneces a esta cuenta'),
      );

      await expect(consultar()).rejects.toThrow(ForbiddenException);
    });
  });

  /** Es una consulta: mirar la pantalla no debe crear filas. */
  it('no crea perfil al consultar', async () => {
    await consultar();

    expect(billingOwnerService.findProfileByOwner).toHaveBeenCalledWith(
      PERSONAL_OWNER,
    );
    expect(
      (billingOwnerService as Record<string, unknown>).getOrCreateProfile,
    ).toBeUndefined();
  });
});
