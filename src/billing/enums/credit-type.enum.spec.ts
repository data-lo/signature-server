import { CREDIT_TYPE_ENUM, parseCreditType } from './credit-type.enum';

describe('parseCreditType', () => {
  it.each([
    ['DOCUMENT', CREDIT_TYPE_ENUM.DOCUMENT],
    ['biometric', CREDIT_TYPE_ENUM.BIOMETRIC],
    ['  Biometric  ', CREDIT_TYPE_ENUM.BIOMETRIC],
  ])('reconoce el valor vigente %p', (raw, expected) => {
    expect(parseCreditType(raw)).toBe(expected);
  });

  /** Nombres anteriores a la migración 109, que pueden seguir en la metadata de Stripe. */
  it.each([
    ['DOCUMENT_SIGNATURE', CREDIT_TYPE_ENUM.DOCUMENT],
    ['biometric_signature', CREDIT_TYPE_ENUM.BIOMETRIC],
  ])('traduce el nombre anterior %p al vigente', (raw, expected) => {
    expect(parseCreditType(raw)).toBe(expected);
  });

  it.each(['FACIAL', '', 'SIGNATURE'])(
    'devuelve null para el valor desconocido %p',
    (raw) => {
      expect(parseCreditType(raw)).toBeNull();
    },
  );
});
