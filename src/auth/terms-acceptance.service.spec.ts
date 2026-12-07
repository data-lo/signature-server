import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  TERMS_NOT_ACCEPTED_MESSAGE,
  TERMS_UNAVAILABLE_MESSAGE,
  TermsAcceptanceService,
} from './terms-acceptance.service';

describe('TermsAcceptanceService', () => {
  const now = new Date('2026-12-02T15:30:00.000Z');

  function serviceWith(values: Record<string, string | undefined>) {
    return new TermsAcceptanceService({
      get: (key: string) => values[key],
    } as unknown as ConfigService);
  }

  it('devuelve la fecha de la petición y la versión vigente de TERMS_VERSION', () => {
    expect(
      serviceWith({ TERMS_VERSION: ' 2026-12 ' }).accept(true, now),
    ).toEqual({ acceptedAt: now, version: '2026-12' });
  });

  it.each([false, undefined, 'true', 1])(
    'rechaza con 400 una confirmación %p',
    (accepted) => {
      expect(() =>
        serviceWith({ TERMS_VERSION: '2026-12' }).accept(accepted, now),
      ).toThrow(new BadRequestException(TERMS_NOT_ACCEPTED_MESSAGE));
    },
  );

  it.each([undefined, '', '   '])(
    'falla cerrado con 503 si TERMS_VERSION es %p',
    (version) => {
      expect(() =>
        serviceWith({ TERMS_VERSION: version }).accept(true, now),
      ).toThrow(new ServiceUnavailableException(TERMS_UNAVAILABLE_MESSAGE));
    },
  );
});
