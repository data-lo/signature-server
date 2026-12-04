import { toLegacyDocumentCreditOffers } from './credit-offer.interface';
import { CREDIT_TYPE_ENUM } from '../enums/credit-type.enum';

const offer = (catalogPriceId: string, quantity: number) => ({
  catalogPriceId,
  name: 'Paquete',
  quantity,
  amount: 3900,
  currency: 'mxn',
  stripePriceId: `price_${catalogPriceId}`,
});

describe('toLegacyDocumentCreditOffers', () => {
  it('aplana las ofertas presentes con creditType y documentsGranted, documentos primero', () => {
    expect(
      toLegacyDocumentCreditOffers({
        document: offer('doc', 1),
        biometric: offer('bio', 5),
      }),
    ).toEqual([
      {
        ...offer('doc', 1),
        creditType: CREDIT_TYPE_ENUM.DOCUMENT,
        documentsGranted: 1,
      },
      {
        ...offer('bio', 5),
        creditType: CREDIT_TYPE_ENUM.BIOMETRIC,
        documentsGranted: 5,
      },
    ]);
  });

  it('omite los tipos sin oferta', () => {
    expect(
      toLegacyDocumentCreditOffers({ document: null, biometric: null }),
    ).toEqual([]);
    expect(
      toLegacyDocumentCreditOffers({
        document: null,
        biometric: offer('bio', 5),
      }),
    ).toHaveLength(1);
  });
});
