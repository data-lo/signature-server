import { ConfigService } from '@nestjs/config';

import {
  DEFAULT_SIGNATURE_REMINDERS_SETTINGS,
  parseSignatureRemindersSettings,
  SignatureRemindersConfig,
} from './signature-reminders.config';

const reader =
  (env: Record<string, string | undefined>) =>
  (key: string): string | undefined =>
    env[key];

describe('signature-reminders.config', () => {
  it('sin variables usa los valores por omisión (desactivado)', () => {
    expect(parseSignatureRemindersSettings(reader({}))).toEqual({
      enabled: false,
      batchSize: 100,
      intervalHours: 24,
      leaseMinutes: 15,
      retryMinutes: 60,
    });
    expect(DEFAULT_SIGNATURE_REMINDERS_SETTINGS.enabled).toBe(false);
  });

  it('lee todas las variables', () => {
    expect(
      parseSignatureRemindersSettings(
        reader({
          DOCUMENT_SIGNATURE_REMINDERS_ENABLED: 'TRUE',
          DOCUMENT_SIGNATURE_REMINDERS_BATCH_SIZE: '20',
          DOCUMENT_SIGNATURE_REMINDERS_INTERVAL_HOURS: '48',
          DOCUMENT_SIGNATURE_REMINDERS_LEASE_MINUTES: '5',
          DOCUMENT_SIGNATURE_REMINDERS_RETRY_MINUTES: '30',
        }),
      ),
    ).toEqual({
      enabled: true,
      batchSize: 20,
      intervalHours: 48,
      leaseMinutes: 5,
      retryMinutes: 30,
    });
  });

  it('una variable vacía cae al valor por omisión', () => {
    expect(
      parseSignatureRemindersSettings(
        reader({ DOCUMENT_SIGNATURE_REMINDERS_BATCH_SIZE: '  ' }),
      ).batchSize,
    ).toBe(100);
  });

  it.each(['0', '-1', '1.5', 'abc'])(
    'rechaza BATCH_SIZE=%s en vez de caer al valor por omisión',
    (value) => {
      expect(() =>
        parseSignatureRemindersSettings(
          reader({ DOCUMENT_SIGNATURE_REMINDERS_BATCH_SIZE: value }),
        ),
      ).toThrow('DOCUMENT_SIGNATURE_REMINDERS_BATCH_SIZE');
    },
  );

  it.each([
    'DOCUMENT_SIGNATURE_REMINDERS_INTERVAL_HOURS',
    'DOCUMENT_SIGNATURE_REMINDERS_LEASE_MINUTES',
    'DOCUMENT_SIGNATURE_REMINDERS_RETRY_MINUTES',
  ])('rechaza %s no positivo', (name) => {
    expect(() =>
      parseSignatureRemindersSettings(reader({ [name]: '0' })),
    ).toThrow(name);
  });

  it('rechaza ENABLED que no sea true/false', () => {
    expect(() =>
      parseSignatureRemindersSettings(
        reader({ DOCUMENT_SIGNATURE_REMINDERS_ENABLED: 'yes' }),
      ),
    ).toThrow('DOCUMENT_SIGNATURE_REMINDERS_ENABLED');
  });

  it('SignatureRemindersConfig expone getSettings e isEnabled', () => {
    const configService = {
      get: (key: string) =>
        key === 'DOCUMENT_SIGNATURE_REMINDERS_ENABLED' ? 'true' : undefined,
    } as unknown as ConfigService;

    const config = new SignatureRemindersConfig(configService);

    expect(config.isEnabled()).toBe(true);
    expect(config.getSettings().batchSize).toBe(100);
    expect(Object.isFrozen(config.getSettings())).toBe(true);
  });
});
