import { IDENTITY_DOCUMENT_TYPE_ENUM } from 'src/user/enums/identity-document-type.enum';
import {
  extractIdentityDocumentImageUrls,
  toIdentityDocumentType,
} from './didit-identity-images';

const FRONT = 'https://cdn.didit.me/ine-front.jpg';
const BACK = 'https://cdn.didit.me/ine-back.jpg';
const PASSPORT = 'https://cdn.didit.me/passport.jpg';

describe('extractIdentityDocumentImageUrls', () => {
  it('lee las imágenes de la forma V3 (id_verifications es un arreglo)', () => {
    expect(
      extractIdentityDocumentImageUrls({
        id_verifications: [
          { status: 'Approved', front_image: FRONT, back_image: BACK },
        ],
      }),
    ).toEqual({ front: FRONT, back: BACK, documentType: null });
  });

  it('lee las imágenes de la forma V2 (id_verification es un objeto)', () => {
    expect(
      extractIdentityDocumentImageUrls({
        id_verification: { front_image: FRONT, back_image: BACK },
      }),
    ).toEqual({ front: FRONT, back: BACK, documentType: null });
  });

  it('prefiere la primera lectura de documento que traiga las dos imágenes', () => {
    expect(
      extractIdentityDocumentImageUrls({
        id_verifications: [
          { front_image: 'https://cdn.didit.me/solo-frente.jpg' },
          { front_image: FRONT, back_image: BACK },
        ],
      }),
    ).toEqual({ front: FRONT, back: BACK, documentType: null });
  });

  it('informa cuál falta cuando ninguna lectura trae las dos', () => {
    expect(
      extractIdentityDocumentImageUrls({
        id_verifications: [{ front_image: FRONT }],
      }),
    ).toEqual({ front: FRONT, back: null, documentType: null });
  });

  it.each([
    ['sin veredicto', null],
    ['sin bloque de documento', { face_match: { status: 'match' } }],
    [
      'con valores que no son texto',
      { id_verification: { front_image: 1, back_image: {} } },
    ],
    [
      'con cadenas vacías',
      { id_verification: { front_image: ' ', back_image: '' } },
    ],
  ])('no encuentra imágenes %s', (_caso, decision) => {
    expect(extractIdentityDocumentImageUrls(decision as never)).toEqual({
      front: null,
      back: null,
      documentType: null,
    });
  });

  it('devuelve el document_type de la misma lectura que las imágenes', () => {
    expect(
      extractIdentityDocumentImageUrls({
        id_verifications: [
          {
            document_type: 'Identity Card',
            front_image: FRONT,
            back_image: BACK,
          },
        ],
      }),
    ).toEqual({ front: FRONT, back: BACK, documentType: 'Identity Card' });
  });

  it('da por completa la lectura de un pasaporte con sólo la página de datos', () => {
    expect(
      extractIdentityDocumentImageUrls({
        id_verifications: [
          { document_type: 'Passport', front_image: PASSPORT },
          {
            document_type: 'Identity Card',
            front_image: FRONT,
            back_image: BACK,
          },
        ],
      }),
    ).toEqual({ front: PASSPORT, back: null, documentType: 'Passport' });
  });

  it('no da por completa una INE con una sola imagen', () => {
    expect(
      extractIdentityDocumentImageUrls({
        id_verifications: [
          { document_type: 'Identity Card', front_image: FRONT },
          { document_type: 'Passport', front_image: PASSPORT },
        ],
      }),
    ).toEqual({ front: PASSPORT, back: null, documentType: 'Passport' });
  });

  /** Frontera de datos personales: del veredicto sólo salen las URLs y el tipo. */
  it('no devuelve ningún otro dato del veredicto', () => {
    const result = extractIdentityDocumentImageUrls({
      id_verifications: [
        {
          first_name: 'Juan',
          document_number: 'PELJ850101HDFRNN08',
          front_image: FRONT,
          back_image: BACK,
        },
      ],
    });

    expect(Object.keys(result)).toEqual(['front', 'back', 'documentType']);
    expect(JSON.stringify(result)).not.toContain('Juan');
  });
});

describe('toIdentityDocumentType', () => {
  it.each([
    ['Passport', IDENTITY_DOCUMENT_TYPE_ENUM.PASSPORT],
    ['PASSPORT', IDENTITY_DOCUMENT_TYPE_ENUM.PASSPORT],
    ['Diplomatic Passport', IDENTITY_DOCUMENT_TYPE_ENUM.PASSPORT],
    ['Identity Card', IDENTITY_DOCUMENT_TYPE_ENUM.NATIONAL_ID],
    ['ID Card', IDENTITY_DOCUMENT_TYPE_ENUM.NATIONAL_ID],
    [' national_id ', IDENTITY_DOCUMENT_TYPE_ENUM.NATIONAL_ID],
  ])('reconoce %s', (documentType, expected) => {
    expect(toIdentityDocumentType(documentType)).toBe(expected);
  });

  it.each([
    ["Driver's License"],
    ['Residence Permit'],
    [''],
    [null],
    [undefined],
  ])('no reconoce %p', (documentType) => {
    expect(toIdentityDocumentType(documentType)).toBeNull();
  });
});
