import { SIGNATURE_TYPE_ENUM } from '../enum/signature-type.enum';
import { stampsVerificationQr } from './verification-qr-stamp.util';

describe('stampsVerificationQr', () => {
  it.each([SIGNATURE_TYPE_ENUM.FIEL, SIGNATURE_TYPE_ENUM.BIOMETRIC])(
    '%s se estampa como QR de verificación',
    (signatureType) => {
      expect(stampsVerificationQr(signatureType)).toBe(true);
    },
  );

  it('la firma simple se estampa como rúbrica', () => {
    expect(stampsVerificationQr(SIGNATURE_TYPE_ENUM.SIMPLE)).toBe(false);
  });

  it('sin tipo de firma no hay QR', () => {
    expect(stampsVerificationQr(null)).toBe(false);
    expect(stampsVerificationQr(undefined)).toBe(false);
  });
});
