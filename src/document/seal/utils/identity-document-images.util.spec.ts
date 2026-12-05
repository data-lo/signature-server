import { IDENTITY_DOCUMENT_TYPE_ENUM } from 'src/user/enums/identity-document-type.enum';

import {
  IncompleteSimpleSignatureDataException,
  UnsupportedIdentityDocumentTypeException,
} from '../exceptions/seal.exceptions';
import { resolveSignerIdentityDocumentKeys } from './identity-document-images.util';

const COLLABORATOR_ID = 'collaborator-1';

describe('resolveSignerIdentityDocumentKeys', () => {
  describe('NATIONAL_ID', () => {
    it('acepta las dos caras', () => {
      expect(
        resolveSignerIdentityDocumentKeys(
          'NATIONAL_ID',
          'v/front.jpg',
          'v/back.jpg',
          COLLABORATOR_ID,
        ),
      ).toEqual({
        documentType: IDENTITY_DOCUMENT_TYPE_ENUM.NATIONAL_ID,
        frontImageKey: 'v/front.jpg',
        backImageKey: 'v/back.jpg',
      });
    });

    it.each([
      ['frontal', null, 'v/back.jpg'],
      ['trasera', 'v/front.jpg', null],
      ['trasera', 'v/front.jpg', ''],
    ])('exige la imagen %s', (side, front, back) => {
      expect(() =>
        resolveSignerIdentityDocumentKeys(
          'NATIONAL_ID',
          front,
          back,
          COLLABORATOR_ID,
        ),
      ).toThrow(
        new IncompleteSimpleSignatureDataException(
          `la imagen ${side} de la INE verificada`,
          COLLABORATOR_ID,
        ),
      );
    });
  });

  describe('PASSPORT', () => {
    it('acepta sólo la página de datos, con la trasera ausente', () => {
      expect(
        resolveSignerIdentityDocumentKeys(
          'PASSPORT',
          'v/front.jpg',
          undefined,
          COLLABORATOR_ID,
        ),
      ).toEqual({
        documentType: IDENTITY_DOCUMENT_TYPE_ENUM.PASSPORT,
        frontImageKey: 'v/front.jpg',
        backImageKey: null,
      });
    });

    it('conserva la trasera si existe', () => {
      expect(
        resolveSignerIdentityDocumentKeys(
          'PASSPORT',
          'v/front.jpg',
          'v/back.jpg',
          COLLABORATOR_ID,
        ).backImageKey,
      ).toBe('v/back.jpg');
    });

    it('exige la página de datos', () => {
      expect(() =>
        resolveSignerIdentityDocumentKeys(
          'PASSPORT',
          null,
          'v/back.jpg',
          COLLABORATOR_ID,
        ),
      ).toThrow(
        new IncompleteSimpleSignatureDataException(
          'la imagen de la página de datos del pasaporte verificado',
          COLLABORATOR_ID,
        ),
      );
    });
  });

  it.each([
    [null, 'no está registrado'],
    [undefined, 'no está registrado'],
    ['', 'no está registrado'],
    ['DRIVER_LICENSE', '(DRIVER_LICENSE) no se reconoce'],
    ['passport', '(passport) no se reconoce'],
  ])('rechaza el tipo %p con un error claro', (documentType, detail) => {
    const call = () =>
      resolveSignerIdentityDocumentKeys(
        documentType,
        'v/front.jpg',
        'v/back.jpg',
        COLLABORATOR_ID,
      );

    expect(call).toThrow(UnsupportedIdentityDocumentTypeException);
    expect(call).toThrow(
      `el tipo de documento de identidad del firmante ${COLLABORATOR_ID} ${detail}; se admite NATIONAL_ID o PASSPORT.`,
    );
  });
});
