import { InternalServerErrorException, Logger } from '@nestjs/common';

import {
  alertUncertainDelivery,
  classifyEmailError,
  ReminderDeliveryError,
  UNCERTAIN_DELIVERY_ALERT,
} from './reminder-delivery';

/** Lo que lanza `EmailService.sendEmail`: su propio 500 con el error de SendGrid como causa. */
const wrapped = (cause: unknown) =>
  new InternalServerErrorException('Failed to send email', { cause });

describe('classifyEmailError', () => {
  it.each([400, 401, 403, 413, 429, 500, 503])(
    'SendGrid respondió HTTP %i: confirmado',
    (status) => {
      expect(
        classifyEmailError(
          wrapped(
            Object.assign(new Error('x'), { code: status, response: {} }),
          ),
        ),
      ).toEqual({ certainty: 'CONFIRMED', reason: `HTTP ${status}` });
    },
  );

  it('una respuesta con statusCode (sin code numérico) también es confirmada', () => {
    expect(
      classifyEmailError(wrapped({ response: { statusCode: 502 } })),
    ).toEqual({ certainty: 'CONFIRMED', reason: 'HTTP 502' });
  });

  it('el 500 del envoltorio de Nest no cuenta como respuesta de SendGrid', () => {
    expect(classifyEmailError(wrapped(new Error('sin forma')))).toEqual({
      certainty: 'UNCERTAIN',
      reason: 'InternalServerErrorException',
    });
  });

  it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'])(
    'sin conexión (%s): confirmado, la petición no salió',
    (code) => {
      expect(
        classifyEmailError(wrapped(Object.assign(new Error(), { code }))),
      ).toEqual({ certainty: 'CONFIRMED', reason: code });
    },
  );

  it.each(['ETIMEDOUT', 'ECONNRESET', 'ECONNABORTED', 'EPIPE'])(
    'cortada a medias (%s): incierto',
    (code) => {
      expect(
        classifyEmailError(wrapped(Object.assign(new Error(), { code }))),
      ).toEqual({ certainty: 'UNCERTAIN', reason: code });
    },
  );

  it('recorre varias causas anidadas', () => {
    const deep = new Error('a', {
      cause: new Error('b', { cause: { code: 400, response: {} } }),
    });

    expect(classifyEmailError(wrapped(deep)).certainty).toBe('CONFIRMED');
  });

  it('valores que no son errores: incierto', () => {
    expect(classifyEmailError('texto').certainty).toBe('UNCERTAIN');
    expect(classifyEmailError(undefined).certainty).toBe('UNCERTAIN');
  });
});

describe('ReminderDeliveryError', () => {
  it('conserva certeza, causa resumida y el error original', () => {
    const cause = new Error('socket hang up');
    const error = new ReminderDeliveryError('UNCERTAIN', 'ECONNRESET', cause);

    expect(error).toBeInstanceOf(Error);
    expect(error.certainty).toBe('UNCERTAIN');
    expect(error.reason).toBe('ECONNRESET');
    expect(error.cause).toBe(cause);
  });
});

describe('alertUncertainDelivery', () => {
  it('registra un warn con un JSON de evento fijo y sólo identificadores', () => {
    const logger = new Logger('test');
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    alertUncertainDelivery(logger, {
      collaboratorId: 'c-1',
      source: 'consumer',
      reason: 'ETIMEDOUT',
    });

    expect(JSON.parse(String(warn.mock.calls[0][0]))).toEqual({
      event: UNCERTAIN_DELIVERY_ALERT,
      collaboratorId: 'c-1',
      source: 'consumer',
      reason: 'ETIMEDOUT',
    });
  });
});
