import {
  DEFAULT_SIGNING_SETUP_REMINDERS_SETTINGS,
  parseSigningSetupRemindersSettings,
} from './signing-setup-reminders.config';

const parse = (env: Record<string, string>) =>
  parseSigningSetupRemindersSettings((key) => env[key]);

describe('parseSigningSetupRemindersSettings', () => {
  it('sin variables queda desactivado con lotes de 50', () => {
    expect(parse({})).toEqual(DEFAULT_SIGNING_SETUP_REMINDERS_SETTINGS);
    expect(DEFAULT_SIGNING_SETUP_REMINDERS_SETTINGS).toEqual({
      enabled: false,
      batchSize: 50,
    });
  });

  it('lee la activación y el tamaño de lote', () => {
    expect(
      parse({
        SIGNING_SETUP_REMINDERS_ENABLED: ' TRUE ',
        SIGNING_SETUP_REMINDERS_BATCH_SIZE: '20',
      }),
    ).toEqual({ enabled: true, batchSize: 20 });
  });

  it.each([
    [
      { SIGNING_SETUP_REMINDERS_ENABLED: 'yes' },
      /SIGNING_SETUP_REMINDERS_ENABLED/,
    ],
    [
      { SIGNING_SETUP_REMINDERS_BATCH_SIZE: '0' },
      /SIGNING_SETUP_REMINDERS_BATCH_SIZE/,
    ],
    [
      { SIGNING_SETUP_REMINDERS_BATCH_SIZE: '5O' },
      /SIGNING_SETUP_REMINDERS_BATCH_SIZE/,
    ],
  ])('un valor inválido detiene el arranque (%p)', (env, message) => {
    expect(() => parse(env)).toThrow(message);
  });
});
