import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateDirectoryContactDto } from './create-directory-contact.dto';
import {
  MAX_CONTACT_SEARCH_LENGTH,
  SearchDirectoryContactsDto,
} from './search-directory-contacts.dto';
import { UpdateDirectoryContactDto } from './update-directory-contact.dto';

async function errorsOf<T extends object>(
  cls: new () => T,
  payload: Record<string, unknown>,
): Promise<{ dto: T; fields: string[] }> {
  const dto = plainToInstance(cls, payload);
  const errors = await validate(dto);
  return { dto, fields: errors.map((error) => error.property) };
}

describe('CreateDirectoryContactDto', () => {
  const valid = {
    firstName: ' Ana ',
    lastName: 'García',
    email: ' ana@example.com ',
  };

  it('acepta el alta mínima y recorta los textos', async () => {
    const { dto, fields } = await errorsOf(CreateDirectoryContactDto, valid);

    expect(fields).toEqual([]);
    expect(dto.firstName).toBe('Ana');
    expect(dto.email).toBe('ana@example.com');
  });

  it('exige nombre, apellido y un correo válido', async () => {
    const { fields } = await errorsOf(CreateDirectoryContactDto, {
      firstName: '   ',
      email: 'no-es-correo',
    });

    expect(fields.sort()).toEqual(['email', 'firstName', 'lastName']);
  });

  it('convierte RFC y teléfono vacíos en null', async () => {
    const { dto, fields } = await errorsOf(CreateDirectoryContactDto, {
      ...valid,
      taxId: '  ',
      phone: '',
    });

    expect(fields).toEqual([]);
    expect(dto.taxId).toBeNull();
    expect(dto.phone).toBeNull();
  });

  it('rechaza un RFC de más de 13 caracteres', async () => {
    const { fields } = await errorsOf(CreateDirectoryContactDto, {
      ...valid,
      taxId: 'GAAA900101XXXX',
    });

    expect(fields).toEqual(['taxId']);
  });
});

describe('UpdateDirectoryContactDto', () => {
  it('acepta el cuerpo vacío', async () => {
    expect((await errorsOf(UpdateDirectoryContactDto, {})).fields).toEqual([]);
  });

  /** Con `@IsOptional`, un `null` llegaría hasta una columna NOT NULL y respondería 500. */
  it('no deja vaciar nombre, apellido ni correo con null', async () => {
    const { fields } = await errorsOf(UpdateDirectoryContactDto, {
      firstName: null,
      lastName: null,
      email: null,
    });

    expect(fields.sort()).toEqual(['email', 'firstName', 'lastName']);
  });

  it('deja vaciar RFC y teléfono con null', async () => {
    const { dto, fields } = await errorsOf(UpdateDirectoryContactDto, {
      taxId: null,
      phone: null,
    });

    expect(fields).toEqual([]);
    expect(dto.taxId).toBeNull();
    expect(dto.phone).toBeNull();
  });
});

describe('SearchDirectoryContactsDto', () => {
  it('acepta `search` recortado, con espacios internos y con texto que no es un correo', async () => {
    const { dto, fields } = await errorsOf(SearchDirectoryContactsDto, {
      search: '  Ana García ',
    });

    expect(fields).toEqual([]);
    expect(dto.search).toBe('Ana García');
  });

  it('acepta el alias obsoleto `email` sin `search`', async () => {
    const { dto, fields } = await errorsOf(SearchDirectoryContactsDto, {
      email: ' garcia ',
    });

    expect(fields).toEqual([]);
    expect(dto.email).toBe('garcia');
  });

  it.each([
    ['sin texto', {}],
    ['con `search` vacío', { search: '   ' }],
    ['con `email` vacío', { email: '' }],
    ['con sólo `limit`', { limit: '15' }],
  ])(
    'acepta la consulta %s: es el listado de recientes',
    async (_case, payload) => {
      const { fields } = await errorsOf(SearchDirectoryContactsDto, payload);

      expect(fields).toEqual([]);
    },
  );

  it.each([
    [
      'con `search` demasiado largo',
      { search: 'a'.repeat(MAX_CONTACT_SEARCH_LENGTH + 1) },
      ['search'],
    ],
    ['con `limit` sobre el tope', { search: 'ana', limit: '101' }, ['limit']],
  ])('rechaza la búsqueda %s', async (_case, payload, expected) => {
    const { fields } = await errorsOf(SearchDirectoryContactsDto, payload);

    expect(fields).toEqual(expected);
  });
});
