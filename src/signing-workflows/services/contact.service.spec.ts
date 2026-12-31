import { BadRequestException } from '@nestjs/common';

import { ACCOUNT_TYPE_ENUM } from 'src/account/enums/account-type.enum';
import { CONTACT_NOT_IN_ACTIVE_ACCOUNT_MESSAGE } from 'src/directory/directory-collaborators.service';
import { ResolvedContact } from 'src/directory/interfaces/resolved-contact.interface';

import {
  WORKFLOW_CREATION_ERROR_CODE_ENUM,
  WorkflowContactNotFoundException,
} from '../exceptions/workflow-creation.exceptions';
import { SignaturePosition } from '../interfaces/signature-position.interface';
import { SigningParticipant } from '../interfaces/signing-participant.interface';
import { WorkflowCreationAccount } from '../interfaces/workflow-creation-account.interface';
import { ContactService } from './contact.service';

const ACCOUNT: WorkflowCreationAccount = {
  id: 'account-org',
  accountType: ACCOUNT_TYPE_ENUM.ORGANIZATION,
  organizationId: 'org-1',
};

const REGISTERED_CONTACT: ResolvedContact = {
  contactId: '550e8400-e29b-41d4-a716-446655440001',
  firstName: 'Ana',
  lastName: 'Pérez',
  email: 'ana@example.com',
  userId: 'user-ana',
  accountId: 'account-ana',
};

const EXTERNAL_CONTACT: ResolvedContact = {
  contactId: '550e8400-e29b-41d4-a716-446655440002',
  firstName: 'Luis',
  lastName: 'Soto',
  email: 'luis@example.com',
  userId: null,
  accountId: null,
};

const EXTERNAL = { status: 'EXTERNAL', userId: null, accountId: null };

function position(signatureId = 'sig-001', page = 1): SignaturePosition {
  return {
    signatureId,
    page,
    xRatio: 0.1,
    yRatio: 0.75,
    widthRatio: 0.25,
    heightRatio: 0.08,
  };
}

function manual(
  overrides: Partial<SigningParticipant> = {},
  email = 'carlos@example.com',
  addToContacts = false,
): SigningParticipant {
  return {
    role: 'WITNESS',
    identity: {
      source: 'MANUAL',
      firstName: 'Carlos',
      lastName: 'García',
      email,
      addToContacts,
    },
    orderIndex: 1,
    ...overrides,
  };
}

function contact(
  { contactId }: ResolvedContact,
  overrides: Partial<SigningParticipant> = {},
): SigningParticipant {
  return {
    role: 'SIGNER',
    identity: { source: 'CONTACTS', contactId },
    orderIndex: 0,
    signatures: [position()],
    ...overrides,
  };
}

describe('ContactService', () => {
  let directoryCollaborators: { resolveContactsByIds: jest.Mock };
  let accountMemberService: { findAccountsByEmails: jest.Mock };
  let service: ContactService;

  beforeEach(() => {
    directoryCollaborators = {
      resolveContactsByIds: jest.fn().mockResolvedValue(
        new Map([
          [REGISTERED_CONTACT.contactId, REGISTERED_CONTACT],
          [EXTERNAL_CONTACT.contactId, EXTERNAL_CONTACT],
        ]),
      ),
    };
    accountMemberService = {
      findAccountsByEmails: jest.fn().mockResolvedValue(new Map()),
    };
    service = new ContactService(
      directoryCollaborators as never,
      accountMemberService as never,
    );
  });

  const withAccount = (email: string) =>
    accountMemberService.findAccountsByEmails.mockResolvedValue(
      new Map([[email, { userId: 'user-found', accountId: 'account-found' }]]),
    );

  it('resuelve el ejemplo de la historia: contacto con cuenta y manual externo', async () => {
    await expect(
      service.resolveParticipants(
        [contact(REGISTERED_CONTACT), manual({}, 'carlos@example.com', true)],
        ACCOUNT,
      ),
    ).resolves.toEqual([
      {
        role: 'SIGNER',
        origin: {
          source: 'CONTACTS',
          contactId: REGISTERED_CONTACT.contactId,
        },
        identity: {
          firstName: 'Ana',
          lastName: 'Pérez',
          email: 'ana@example.com',
        },
        registration: {
          status: 'REGISTERED',
          userId: 'user-ana',
          accountId: 'account-ana',
        },
        orderIndex: 0,
        signerTaxId: null,
        signatures: [position()],
      },
      {
        role: 'WITNESS',
        origin: { source: 'MANUAL', addToContacts: true },
        identity: {
          firstName: 'Carlos',
          lastName: 'García',
          email: 'carlos@example.com',
        },
        registration: EXTERNAL,
        orderIndex: 1,
        signerTaxId: null,
        signatures: [],
      },
    ]);
  });

  describe('participantes manuales', () => {
    it('con cuenta: conserva la identidad capturada y queda REGISTERED', async () => {
      withAccount('carlos@example.com');

      const [participant] = await service.resolveParticipants(
        [manual()],
        ACCOUNT,
      );

      expect(participant).toMatchObject({
        origin: { source: 'MANUAL', addToContacts: false },
        identity: { firstName: 'Carlos', lastName: 'García' },
        registration: {
          status: 'REGISTERED',
          userId: 'user-found',
          accountId: 'account-found',
        },
      });
    });

    it('sin cuenta: queda EXTERNAL', async () => {
      const [participant] = await service.resolveParticipants(
        [manual()],
        ACCOUNT,
      );

      expect(participant.origin.source).toBe('MANUAL');
      expect(participant.registration).toEqual(EXTERNAL);
    });

    it('no consulta contactos si todos son manuales', async () => {
      await service.resolveParticipants(
        [manual(), manual({ orderIndex: 2 }, 'eva@example.com')],
        ACCOUNT,
      );

      expect(
        directoryCollaborators.resolveContactsByIds,
      ).not.toHaveBeenCalled();
      expect(accountMemberService.findAccountsByEmails).toHaveBeenCalledTimes(
        1,
      );
    });

    it('normaliza la identidad y busca la cuenta con el correo normalizado', async () => {
      withAccount('carlos@example.com');

      const [participant] = await service.resolveParticipants(
        [
          manual({
            identity: {
              source: 'MANUAL',
              firstName: ' Carlos ',
              lastName: ' García ',
              email: '  Carlos@Example.COM ',
              addToContacts: false,
            },
          }),
        ],
        ACCOUNT,
      );

      expect(accountMemberService.findAccountsByEmails).toHaveBeenCalledWith([
        'carlos@example.com',
      ]);
      expect(participant.identity).toEqual({
        firstName: 'Carlos',
        lastName: 'García',
        email: 'carlos@example.com',
      });
      expect(participant.registration.status).toBe('REGISTERED');
    });
  });

  describe('participantes de contactos', () => {
    it('con cuenta vinculada: usa la del contacto sin buscarla por correo', async () => {
      const [participant] = await service.resolveParticipants(
        [contact(REGISTERED_CONTACT)],
        ACCOUNT,
      );

      expect(directoryCollaborators.resolveContactsByIds).toHaveBeenCalledWith(
        ACCOUNT,
        [REGISTERED_CONTACT.contactId],
      );
      expect(participant.registration).toEqual({
        status: 'REGISTERED',
        userId: 'user-ana',
        accountId: 'account-ana',
      });
      expect(accountMemberService.findAccountsByEmails).not.toHaveBeenCalled();
    });

    it('sin cuenta: conserva el origen CONTACTS y queda EXTERNAL', async () => {
      const [participant] = await service.resolveParticipants(
        [contact(EXTERNAL_CONTACT)],
        ACCOUNT,
      );

      expect(participant).toMatchObject({
        origin: { source: 'CONTACTS', contactId: EXTERNAL_CONTACT.contactId },
        identity: {
          firstName: 'Luis',
          lastName: 'Soto',
          email: 'luis@example.com',
        },
        registration: EXTERNAL,
      });
    });

    it('sin vínculo pero con cuenta posterior: la identifica por correo', async () => {
      withAccount('luis@example.com');

      const [participant] = await service.resolveParticipants(
        [contact(EXTERNAL_CONTACT)],
        ACCOUNT,
      );

      expect(accountMemberService.findAccountsByEmails).toHaveBeenCalledWith([
        'luis@example.com',
      ]);
      expect(participant).toMatchObject({
        origin: { source: 'CONTACTS' },
        identity: { firstName: 'Luis', lastName: 'Soto' },
        registration: {
          status: 'REGISTERED',
          userId: 'user-found',
          accountId: 'account-found',
        },
      });
    });

    it.each(['inexistente', 'archivado', 'de otra cuenta'])(
      'contacto %s: rechaza con el mensaje genérico y no busca cuentas',
      async () => {
        directoryCollaborators.resolveContactsByIds.mockRejectedValue(
          new BadRequestException(CONTACT_NOT_IN_ACTIVE_ACCOUNT_MESSAGE),
        );

        const error = await service
          .resolveParticipants([contact(EXTERNAL_CONTACT), manual()], ACCOUNT)
          .catch((reason: unknown) => reason);

        expect(error).toBeInstanceOf(WorkflowContactNotFoundException);
        expect(error).toMatchObject({
          code: WORKFLOW_CREATION_ERROR_CODE_ENUM.WORKFLOW_CONTACT_NOT_FOUND,
          message: CONTACT_NOT_IN_ACTIVE_ACCOUNT_MESSAGE,
        });
        expect(
          accountMemberService.findAccountsByEmails,
        ).not.toHaveBeenCalled();
      },
    );

    it('rechaza si el contacto no viene en el resultado', async () => {
      directoryCollaborators.resolveContactsByIds.mockResolvedValue(new Map());

      await expect(
        service.resolveParticipants([contact(EXTERNAL_CONTACT)], ACCOUNT),
      ).rejects.toThrow(WorkflowContactNotFoundException);
    });

    it('propaga sin cambios un error que no es de validación', async () => {
      const error = new Error('conexión perdida');
      directoryCollaborators.resolveContactsByIds.mockRejectedValue(error);

      await expect(
        service.resolveParticipants([contact(EXTERNAL_CONTACT)], ACCOUNT),
      ).rejects.toBe(error);
    });
  });

  it('participantes mixtos: una consulta por servicio, en el orden original', async () => {
    withAccount('carlos@example.com');

    const participants = await service.resolveParticipants(
      [
        manual({ orderIndex: 3 }),
        contact(EXTERNAL_CONTACT, { orderIndex: 0 }),
        contact(REGISTERED_CONTACT, { orderIndex: 2 }),
        manual({ orderIndex: 1 }, 'eva@example.com'),
      ],
      ACCOUNT,
    );

    expect(
      participants.map(({ orderIndex, origin, registration }) => [
        orderIndex,
        origin.source,
        registration.status,
      ]),
    ).toEqual([
      [3, 'MANUAL', 'REGISTERED'],
      [0, 'CONTACTS', 'EXTERNAL'],
      [2, 'CONTACTS', 'REGISTERED'],
      [1, 'MANUAL', 'EXTERNAL'],
    ]);
    expect(directoryCollaborators.resolveContactsByIds).toHaveBeenCalledTimes(
      1,
    );
    expect(accountMemberService.findAccountsByEmails).toHaveBeenCalledTimes(1);
    expect(accountMemberService.findAccountsByEmails).toHaveBeenCalledWith([
      'carlos@example.com',
      'luis@example.com',
      'eva@example.com',
    ]);
  });

  it('los repetidos se consultan una vez y todos los participantes se conservan', async () => {
    const participants = await service.resolveParticipants(
      [
        contact(EXTERNAL_CONTACT),
        contact(EXTERNAL_CONTACT, { role: 'WITNESS', orderIndex: 1 }),
        manual({ orderIndex: 2 }, 'LUIS@example.com'),
      ],
      ACCOUNT,
    );

    expect(participants.map(({ orderIndex }) => orderIndex)).toEqual([0, 1, 2]);
    expect(directoryCollaborators.resolveContactsByIds).toHaveBeenCalledWith(
      ACCOUNT,
      [EXTERNAL_CONTACT.contactId],
    );
    expect(accountMemberService.findAccountsByEmails).toHaveBeenCalledWith([
      'luis@example.com',
    ]);
  });

  it('conserva todas las posiciones de firma', async () => {
    const signatures = [position('sig-001', 1), position('sig-002', 3)];

    const [participant] = await service.resolveParticipants(
      [contact(REGISTERED_CONTACT, { signatures })],
      ACCOUNT,
    );

    expect(participant.signatures).toEqual(signatures);
  });

  it.each([
    [' pepj 900101abc ', 'PEPJ900101ABC'],
    ['   ', null],
    [undefined, null],
  ])('RFC %p se resuelve como %p', async (signerTaxId, expected) => {
    const [participant] = await service.resolveParticipants(
      [contact(REGISTERED_CONTACT, { signerTaxId })],
      ACCOUNT,
    );

    expect(participant.signerTaxId).toBe(expected);
  });

  it('no modifica ni comparte los participantes del comando', async () => {
    const participants = [
      contact(REGISTERED_CONTACT, { signerTaxId: ' pepj 900101abc ' }),
      manual({}, ' Carlos@Example.com ', true),
    ];
    const snapshot = structuredClone(participants);

    const [resolved] = await service.resolveParticipants(participants, ACCOUNT);

    expect(participants).toEqual(snapshot);
    expect(resolved.signatures[0]).not.toBe(participants[0].signatures![0]);
  });
});
