import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { RegisterDto } from './register.dto';
import { TERMS_NOT_ACCEPTED_MESSAGE } from '../terms-acceptance.service';

/**
 * Historia "Agregar aceptación de términos al formulario de creación de cuenta": el registro
 * exige `acceptedTerms: true` y nada más del lado del cliente. `main.ts` monta el
 * `ValidationPipe` con `whitelist: true`, así que una fecha o versión que mande el cliente se
 * descarta antes de llegar al caso de uso.
 */
describe('RegisterDto.acceptedTerms', () => {
  const base = {
    firstName: 'Ana',
    lastName: 'Gómez',
    email: 'ana@empresa.com',
    nationalId: 'GOMA900101MDFRNN01',
    rfc: 'GOMA900101XYZ',
    password: 'mi gato duerme en la azotea',
    confirmPassword: 'mi gato duerme en la azotea',
    turnstileToken: '0.token-del-widget',
  };

  async function errorsFor(body: Record<string, unknown>) {
    const errors = await validate(plainToInstance(RegisterDto, body), {
      whitelist: true,
    });
    return errors.filter((error) => error.property === 'acceptedTerms');
  }

  it('acepta acceptedTerms=true', async () => {
    expect(await errorsFor({ ...base, acceptedTerms: true })).toEqual([]);
  });

  it.each([false, 'true', 1, null])(
    'rechaza acceptedTerms=%p con el mensaje de términos',
    async (acceptedTerms) => {
      const [error] = await errorsFor({ ...base, acceptedTerms });

      expect(Object.values(error.constraints ?? {})).toEqual([
        TERMS_NOT_ACCEPTED_MESSAGE,
      ]);
    },
  );

  it('rechaza el registro sin acceptedTerms', async () => {
    expect(await errorsFor(base)).toHaveLength(1);
  });

  it('descarta termsAcceptedAt y termsVersion que mande el cliente', async () => {
    const dto = plainToInstance(RegisterDto, {
      ...base,
      acceptedTerms: true,
      termsAcceptedAt: '2000-01-01T00:00:00.000Z',
      termsVersion: 'inventada',
    });

    await validate(dto, { whitelist: true });

    expect(dto).not.toHaveProperty('termsAcceptedAt');
    expect(dto).not.toHaveProperty('termsVersion');
  });
});
