import { ACCOUNT_TYPE_ENUM } from 'src/account/enums/account-type.enum';

import { CreateSigningWorkflowCommand } from '../commands/create-signing-workflow.command';
import {
  InvalidApprovalConfigurationException,
  InvalidParticipantConfigurationException,
  InvalidSignaturePositionException,
  InvalidSignerTaxIdException,
  InvalidWorkflowSignatureTypeException,
  MissingSignaturePositionException,
  OverlappingSignaturePositionsException,
  WORKFLOW_CREATION_ERROR_CODE_ENUM,
  WorkflowApprovalNotAllowedException,
  WorkflowRequiresSignerException,
} from '../exceptions/workflow-creation.exceptions';
import { SignaturePosition } from '../interfaces/signature-position.interface';
import { SigningParticipant } from '../interfaces/signing-participant.interface';
import { SigningWorkflowConfiguration } from '../interfaces/signing-workflow-configuration.interface';
import { WorkflowCreationAccount } from '../interfaces/workflow-creation-account.interface';
import { WorkflowCreationPolicy } from './workflow-creation.policy';

const ORGANIZATION_ACCOUNT: WorkflowCreationAccount = {
  id: 'account-org',
  accountType: ACCOUNT_TYPE_ENUM.ORGANIZATION,
  organizationId: 'org-1',
};

const PERSONAL_ACCOUNT: WorkflowCreationAccount = {
  id: 'account-personal',
  accountType: ACCOUNT_TYPE_ENUM.PERSONAL,
  organizationId: null,
};

const CONTACT_ID = '550e8400-e29b-41d4-a716-446655440002';

const MANUAL_IDENTITY = {
  source: 'MANUAL',
  firstName: 'Juan',
  lastName: 'Pérez',
  email: 'juan@example.com',
  addToContacts: false,
} as const;

const CONTACT_IDENTITY = {
  source: 'CONTACTS',
  contactId: CONTACT_ID,
} as const;

function position(
  overrides: Partial<SignaturePosition> = {},
): SignaturePosition {
  return {
    signatureId: 'sig-1',
    page: 1,
    xRatio: 0.1,
    yRatio: 0.1,
    widthRatio: 0.2,
    heightRatio: 0.1,
    ...overrides,
  };
}

function signer(
  overrides: Partial<SigningParticipant> = {},
): SigningParticipant {
  return {
    role: 'SIGNER',
    identity: { ...MANUAL_IDENTITY },
    orderIndex: 0,
    signatures: [position()],
    ...overrides,
  };
}

function witness(
  overrides: Partial<SigningParticipant> = {},
): SigningParticipant {
  return {
    role: 'WITNESS',
    identity: { ...CONTACT_IDENTITY },
    orderIndex: 1,
    ...overrides,
  };
}

function buildCommand(
  overrides: {
    configuration?: Partial<SigningWorkflowConfiguration>;
    participants?: SigningParticipant[];
  } = {},
): CreateSigningWorkflowCommand {
  return {
    actor: { userId: 'user-1', accountId: 'account-org', ip: '127.0.0.1' },
    document: { fileName: 'contrato.pdf', isIndexable: false },
    configuration: {
      signatureType: 'FIEL',
      isSequential: true,
      requiresTwoFactorAuth: false,
      approval: { required: false },
      remindersEnabled: false,
      ...overrides.configuration,
    } as SigningWorkflowConfiguration,
    participants: overrides.participants ?? [signer()],
    file: {
      originalName: 'contrato.pdf',
      mimeType: 'application/pdf',
      size: 10,
      buffer: Buffer.from('%PDF'),
    },
  };
}

describe('WorkflowCreationPolicy', () => {
  const policy = new WorkflowCreationPolicy();
  const assertCanCreate =
    (
      command: CreateSigningWorkflowCommand,
      account: WorkflowCreationAccount = ORGANIZATION_ACCOUNT,
    ) =>
    () =>
      policy.assertCanCreate(command, account);

  it('acepta el comando de referencia', () => {
    expect(assertCanCreate(buildCommand())).not.toThrow();
  });

  it('no modifica el comando recibido', () => {
    const command = buildCommand({
      participants: [signer({ signerTaxId: ' pepj 900101abc ' })],
    });
    const snapshot = structuredClone({ ...command, file: undefined });

    policy.assertCanCreate(command, ORGANIZATION_ACCOUNT);

    expect({ ...command, file: undefined }).toEqual(snapshot);
  });

  describe('existencia de firmantes', () => {
    it.each([
      ['un firmante', [signer()]],
      [
        'un firmante y dos testigos',
        [signer(), witness(), witness({ orderIndex: 2 })],
      ],
      [
        'múltiples firmantes',
        [
          signer(),
          signer({
            orderIndex: 1,
            signatures: [position({ xRatio: 0.5 })],
          }),
        ],
      ],
    ])('%s: permitido', (_case, participants) => {
      expect(assertCanCreate(buildCommand({ participants }))).not.toThrow();
    });

    it.each([
      ['sin participantes', []],
      ['únicamente testigos', [witness(), witness({ orderIndex: 2 })]],
    ])('%s: rechazado', (_case, participants) => {
      expect(assertCanCreate(buildCommand({ participants }))).toThrow(
        WorkflowRequiresSignerException,
      );
    });

    it('cuenta sólo los participantes SIGNER', () => {
      expect(
        policy.countSigners([signer(), witness(), signer({ orderIndex: 2 })]),
      ).toBe(2);
    });

    it('los créditos biométricos son uno por firmante y sólo en firma biométrica', () => {
      const participants = [
        signer(),
        signer({ orderIndex: 1, signatures: [position({ xRatio: 0.5 })] }),
        signer({ orderIndex: 2, signatures: [position({ xRatio: 0.7 })] }),
        witness({ orderIndex: 3 }),
        witness({ orderIndex: 4 }),
      ];

      expect(
        policy.countBiometricSigners(
          buildCommand({
            configuration: { signatureType: 'BIOMETRIC' },
            participants,
          }),
        ),
      ).toBe(3);
      expect(
        policy.countBiometricSigners(
          buildCommand({
            configuration: { signatureType: 'FIEL' },
            participants,
          }),
        ),
      ).toBe(0);
    });
  });

  describe('tipo de firma', () => {
    it.each(['SIMPLE', 'FIEL', 'BIOMETRIC'] as const)(
      '%s: permitido',
      (signatureType) => {
        expect(
          assertCanCreate(buildCommand({ configuration: { signatureType } })),
        ).not.toThrow();
      },
    );

    it.each(['ADVANCED', 'simple', '', undefined])(
      'valor fuera del contrato (%p): rechazado',
      (signatureType) => {
        expect(
          assertCanCreate(
            buildCommand({
              configuration: {
                signatureType: signatureType as never,
              },
            }),
          ),
        ).toThrow(InvalidWorkflowSignatureTypeException);
      },
    );

    it('rechaza requiresDifferentSignatures en la configuración', () => {
      const command = buildCommand();
      Object.assign(command.configuration, {
        requiresDifferentSignatures: 'SIMPLE',
      });

      expect(assertCanCreate(command)).toThrow(
        InvalidWorkflowSignatureTypeException,
      );
    });

    it.each(['signatureType', 'requiresDifferentSignatures'])(
      'rechaza un %s individual en un participante',
      (setting) => {
        const command = buildCommand();
        Object.assign(command.participants[0], { [setting]: 'SIMPLE' });

        expect(assertCanCreate(command)).toThrow(
          InvalidWorkflowSignatureTypeException,
        );
      },
    );
  });

  describe('configuración de participantes', () => {
    it('el firmante puede tener varias posiciones', () => {
      expect(
        assertCanCreate(
          buildCommand({
            participants: [
              signer({
                signatures: [
                  position(),
                  position({ signatureId: 'sig-2', page: 2 }),
                ],
              }),
            ],
          }),
        ),
      ).not.toThrow();
    });

    it('el firmante puede venir de contactos', () => {
      expect(
        assertCanCreate(
          buildCommand({
            participants: [signer({ identity: { ...CONTACT_IDENTITY } })],
          }),
        ),
      ).not.toThrow();
    });

    it.each([
      ['rol desconocido', { role: 'REVIEWER' as never }],
      ['doble factor individual', { requiresTwoFactorAuth: true } as never],
      ['orderIndex negativo', { orderIndex: -1 }],
      ['orderIndex no entero', { orderIndex: 0.5 }],
    ])('%s: rechazado', (_case, overrides) => {
      expect(
        assertCanCreate(
          buildCommand({
            participants: [signer(), witness(overrides as never)],
          }),
        ),
      ).toThrow(InvalidParticipantConfigurationException);
    });

    it('el testigo no requiere posiciones', () => {
      expect(
        assertCanCreate(buildCommand({ participants: [signer(), witness()] })),
      ).not.toThrow();
    });

    it('el testigo con lista de posiciones vacía es válido', () => {
      expect(
        assertCanCreate(
          buildCommand({
            participants: [signer(), witness({ signatures: [] })],
          }),
        ),
      ).not.toThrow();
    });

    it.each([
      ['RFC de firmante', { signerTaxId: 'PEPJ900101ABC' }],
      ['posiciones de firma', { signatures: [position({ xRatio: 0.6 })] }],
    ])('el testigo con %s: rechazado', (_case, overrides) => {
      expect(
        assertCanCreate(
          buildCommand({ participants: [signer(), witness(overrides)] }),
        ),
      ).toThrow(InvalidParticipantConfigurationException);
    });
  });

  describe('identidad de participantes', () => {
    const withIdentity = (identity: unknown) =>
      buildCommand({
        participants: [signer({ identity: identity as never })],
      });

    it.each([
      ['MANUAL sin agregar a contactos', MANUAL_IDENTITY],
      [
        'MANUAL agregando a contactos',
        { ...MANUAL_IDENTITY, addToContacts: true },
      ],
      [
        'MANUAL con espacios alrededor del correo',
        { ...MANUAL_IDENTITY, email: ' juan@example.com ' },
      ],
      [
        'MANUAL con contactId undefined',
        { ...MANUAL_IDENTITY, contactId: undefined },
      ],
      ['CONTACTS con contactId', CONTACT_IDENTITY],
      [
        'CONTACTS con email undefined',
        { ...CONTACT_IDENTITY, email: undefined },
      ],
    ])('%s: permitido', (_case, identity) => {
      expect(assertCanCreate(withIdentity(identity))).not.toThrow();
    });

    it.each([
      ['sin identidad', undefined],
      ['sin origen', { contactId: CONTACT_ID }],
      ['origen desconocido', { ...CONTACT_IDENTITY, source: 'OTHER' }],
      ['origen heredado de Object', { source: 'constructor' }],
      [
        'origen DIRECTORY del flujo anterior',
        { source: 'DIRECTORY', linkedUserId: CONTACT_ID },
      ],
    ])('%s: rechazado', (_case, identity) => {
      const check = assertCanCreate(withIdentity(identity));

      expect(check).toThrow(InvalidParticipantConfigurationException);
      expect(check).toThrow(/origen MANUAL o CONTACTS/);
    });

    it.each([undefined, null, '', ' ', 'contact-1', 123, ` ${CONTACT_ID} `])(
      'CONTACTS con contactId %p: rechazado',
      (contactId) => {
        const check = assertCanCreate(
          withIdentity({ source: 'CONTACTS', contactId }),
        );

        expect(check).toThrow(InvalidParticipantConfigurationException);
        expect(check).toThrow(/contactId con formato UUID/);
      },
    );

    it.each([
      ['firstName', undefined, /firstName y lastName/],
      ['firstName', '  ', /firstName y lastName/],
      ['lastName', null, /firstName y lastName/],
      ['lastName', 5, /firstName y lastName/],
      ['email', undefined, /email válido/],
      ['email', 'juan@', /email válido/],
      ['addToContacts', undefined, /addToContacts/],
      ['addToContacts', 'true', /addToContacts/],
    ])('MANUAL con %s=%p: rechazado', (field, value, message) => {
      const check = assertCanCreate(
        withIdentity({ ...MANUAL_IDENTITY, [field]: value }),
      );

      expect(check).toThrow(InvalidParticipantConfigurationException);
      expect(check).toThrow(message);
    });

    it.each([
      ['MANUAL', 'contactId', CONTACT_ID],
      ['MANUAL', 'userId', CONTACT_ID],
      ['MANUAL', 'accountId', CONTACT_ID],
      ['MANUAL', 'linkedUserId', CONTACT_ID],
      ['MANUAL', 'addToDirectory', true],
      ['MANUAL', 'contactId', null],
      ['CONTACTS', 'firstName', 'Juan'],
      ['CONTACTS', 'lastName', 'Pérez'],
      ['CONTACTS', 'email', 'juan@example.com'],
      ['CONTACTS', 'addToContacts', false],
      ['CONTACTS', 'userId', CONTACT_ID],
      ['CONTACTS', 'accountId', CONTACT_ID],
      ['CONTACTS', 'linkedUserId', CONTACT_ID],
    ])('%s con %s=%p: rechazado', (source, field, value) => {
      const identity = source === 'MANUAL' ? MANUAL_IDENTITY : CONTACT_IDENTITY;
      const check = assertCanCreate(
        withIdentity({ ...identity, [field]: value }),
      );

      expect(check).toThrow(InvalidParticipantConfigurationException);
      expect(check).toThrow(`origen ${source} no admite: ${field}`);
    });

    it('valida también la identidad de los testigos', () => {
      expect(
        assertCanCreate(
          buildCommand({
            participants: [
              signer(),
              witness({ identity: { source: 'CONTACTS', contactId: 'x' } }),
            ],
          }),
        ),
      ).toThrow(/participante 2 .*contactId/);
    });
  });

  describe('RFC del firmante', () => {
    it.each([
      ['SIMPLE', undefined, true],
      ['SIMPLE', 'PEPJ900101ABC', false],
      ['FIEL', undefined, true],
      ['FIEL', 'PEPJ900101ABC', true],
      ['BIOMETRIC', undefined, true],
      ['BIOMETRIC', 'PEPJ900101ABC', false],
    ] as const)(
      '%s con RFC %p: permitido=%p',
      (signatureType, signerTaxId, allowed) => {
        const check = assertCanCreate(
          buildCommand({
            configuration: { signatureType },
            participants: [signer({ signerTaxId })],
          }),
        );

        if (allowed) {
          expect(check).not.toThrow();
        } else {
          expect(check).toThrow(InvalidSignerTaxIdException);
        }
      },
    );

    it('normaliza espacios y minúsculas con la utilidad existente', () => {
      expect(
        assertCanCreate(
          buildCommand({
            participants: [signer({ signerTaxId: ' pepj 900101abc ' })],
          }),
        ),
      ).not.toThrow();
    });

    it('vacío equivale a no registrarlo, incluso fuera de firma avanzada', () => {
      expect(
        assertCanCreate(
          buildCommand({
            configuration: { signatureType: 'SIMPLE' },
            participants: [signer({ signerTaxId: '   ' })],
          }),
        ),
      ).not.toThrow();
    });

    it('formato inválido en firma avanzada: rechazado sin repetir el RFC en el mensaje', () => {
      const check = assertCanCreate(
        buildCommand({ participants: [signer({ signerTaxId: 'XYZ123' })] }),
      );

      expect(check).toThrow(InvalidSignerTaxIdException);
      expect(check).not.toThrow(/XYZ123/);
    });
  });

  describe('aprobación', () => {
    it.each([
      ['Personal', PERSONAL_ACCOUNT, { required: false }, true, null],
      [
        'Personal',
        PERSONAL_ACCOUNT,
        { required: true, reviewerUserId: 'user-reviewer' },
        false,
        WorkflowApprovalNotAllowedException,
      ],
      ['Organización', ORGANIZATION_ACCOUNT, { required: false }, true, null],
      [
        'Organización',
        ORGANIZATION_ACCOUNT,
        { required: false, reviewerUserId: 'user-reviewer' },
        false,
        InvalidApprovalConfigurationException,
      ],
      [
        'Organización',
        ORGANIZATION_ACCOUNT,
        { required: true },
        false,
        InvalidApprovalConfigurationException,
      ],
      [
        'Organización',
        ORGANIZATION_ACCOUNT,
        { required: true, reviewerUserId: '  ' },
        false,
        InvalidApprovalConfigurationException,
      ],
      [
        'Organización',
        ORGANIZATION_ACCOUNT,
        { required: true, reviewerUserId: 'user-reviewer' },
        true,
        null,
      ],
    ])(
      '%s con aprobación %j: permitido=%p',
      (_type, account, approval, allowed, exception) => {
        const check = assertCanCreate(
          buildCommand({ configuration: { approval: approval as never } }),
          account,
        );

        if (allowed) {
          expect(check).not.toThrow();
        } else {
          expect(check).toThrow(exception as never);
        }
      },
    );

    it('sin configuración de aprobación: rechazado', () => {
      expect(
        assertCanCreate(
          buildCommand({ configuration: { approval: undefined as never } }),
        ),
      ).toThrow(InvalidApprovalConfigurationException);
    });
  });

  describe('posiciones de firma', () => {
    const withPositions = (...signatures: SignaturePosition[]) =>
      buildCommand({ participants: [signer({ signatures })] });

    it.each([[undefined], [[]]])(
      'firmante sin posiciones (%p): rechazado',
      (signatures) => {
        expect(
          assertCanCreate(
            buildCommand({ participants: [signer({ signatures })] }),
          ),
        ).toThrow(MissingSignaturePositionException);
      },
    );

    it.each([
      ['página 0', { page: 0 }],
      ['página no entera', { page: 1.5 }],
      ['x negativa', { xRatio: -0.01 }],
      ['y mayor que 1', { yRatio: 1.01 }],
      ['ancho cero', { widthRatio: 0 }],
      ['alto negativo', { heightRatio: -0.1 }],
      ['ancho mayor que 1', { widthRatio: 1.5, xRatio: 0 }],
      ['coordenada no numérica', { xRatio: Number.NaN }],
      ['se sale por la derecha', { xRatio: 0.9, widthRatio: 0.2 }],
      ['se sale por abajo', { yRatio: 0.95, heightRatio: 0.1 }],
    ])('%s: rechazado', (_case, overrides) => {
      expect(assertCanCreate(withPositions(position(overrides)))).toThrow(
        InvalidSignaturePositionException,
      );
    });

    it('acepta una posición que llega al borde con error de punto flotante', () => {
      expect(
        assertCanCreate(
          withPositions(position({ xRatio: 0.7, widthRatio: 0.3 + 1e-12 })),
        ),
      ).not.toThrow();
    });

    it('rechaza posiciones superpuestas de un mismo firmante', () => {
      expect(
        assertCanCreate(
          withPositions(
            position(),
            position({ signatureId: 'sig-2', xRatio: 0.2 }),
          ),
        ),
      ).toThrow(OverlappingSignaturePositionsException);
    });

    it('rechaza posiciones superpuestas de firmantes distintos', () => {
      expect(
        assertCanCreate(
          buildCommand({
            participants: [
              signer(),
              signer({
                orderIndex: 1,
                signatures: [position({ signatureId: 'sig-2', yRatio: 0.15 })],
              }),
            ],
          }),
        ),
      ).toThrow(OverlappingSignaturePositionsException);
    });

    it('la misma caja en páginas distintas no se superpone', () => {
      expect(
        assertCanCreate(
          withPositions(
            position(),
            position({ signatureId: 'sig-2', page: 2 }),
          ),
        ),
      ).not.toThrow();
    });

    it('dos posiciones que comparten un borde no se superponen', () => {
      expect(
        assertCanCreate(
          withPositions(
            position({ xRatio: 0.1, widthRatio: 0.2 }),
            position({ signatureId: 'sig-2', xRatio: 0.3, widthRatio: 0.2 }),
          ),
        ),
      ).not.toThrow();
    });

    it('un borde compartido con error de punto flotante no se considera superposición', () => {
      expect(0.1 + 0.2).not.toBe(0.3);
      expect(
        assertCanCreate(
          withPositions(
            position({ xRatio: 0.1, widthRatio: 0.2 }),
            position({ signatureId: 'sig-2', xRatio: 0.3 - 1e-12 }),
          ),
        ),
      ).not.toThrow();
    });
  });

  describe('doble factor efectivo', () => {
    it.each([
      ['SIMPLE', false, true],
      ['SIMPLE', true, true],
      ['FIEL', false, false],
      ['FIEL', true, true],
      ['BIOMETRIC', false, false],
      ['BIOMETRIC', true, true],
    ] as const)(
      '%s con requiresTwoFactorAuth=%p: %p',
      (signatureType, requiresTwoFactorAuth, expected) => {
        const configuration = buildCommand({
          configuration: { signatureType, requiresTwoFactorAuth },
        }).configuration;

        expect(policy.requiresVerification(configuration)).toBe(expected);
        expect(configuration.requiresTwoFactorAuth).toBe(requiresTwoFactorAuth);
      },
    );
  });

  describe('excepciones', () => {
    it('llevan código de error y estado 400', () => {
      try {
        policy.assertCanCreate(
          buildCommand({ participants: [] }),
          ORGANIZATION_ACCOUNT,
        );
        fail('debía lanzar');
      } catch (error) {
        const exception = error as WorkflowRequiresSignerException;
        expect(exception.getStatus()).toBe(400);
        expect(exception.code).toBe(
          WORKFLOW_CREATION_ERROR_CODE_ENUM.WORKFLOW_REQUIRES_SIGNER,
        );
        expect(exception.getResponse()).toMatchObject({
          code: 'WORKFLOW_REQUIRES_SIGNER',
          statusCode: 400,
        });
      }
    });
  });
});
