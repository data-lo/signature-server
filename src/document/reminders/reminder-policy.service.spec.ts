import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DocumentEntity } from '../entities/document.entity';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import { COLLABORATOR_STATUS_ENUM } from '../enum/collaborator-status.enum';
import { DOCUMENT_STATUS_ENUM } from '../enum/document-status.enum';
import { ReminderPolicyService } from './reminder-policy.service';

function buildDocument(overrides: Partial<DocumentEntity> = {}) {
  return {
    id: 'doc-1',
    status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
    remindersEnabled: true,
    createdViaApiKeyId: null,
    isSequential: true,
    ...overrides,
  } as DocumentEntity;
}

function buildSigner(overrides: Partial<CollaboratorEntity> = {}) {
  return {
    id: 'signer-1',
    documentId: 'doc-1',
    colaboratorType: COLABORATOR_TYPE_ENUM.SIGNER,
    status: COLLABORATOR_STATUS_ENUM.PENDING,
    email: 'firmante@correo.com',
    signingOrder: 1,
    ...overrides,
  } as CollaboratorEntity;
}

describe('ReminderPolicyService', () => {
  const policy = new ReminderPolicyService();

  describe('isDocumentEligible', () => {
    it('acepta un documento nuevo, en firma y con recordatorios', () => {
      expect(policy.isDocumentEligible(buildDocument())).toBe(true);
    });

    it('rechaza documentos sin recordatorios (los anteriores a la 118 nacieron en false)', () => {
      expect(
        policy.isDocumentEligible(buildDocument({ remindersEnabled: false })),
      ).toBe(false);
    });

    it('rechaza documentos de integración', () => {
      expect(
        policy.isDocumentEligible(
          buildDocument({ createdViaApiKeyId: 'api-key-1' }),
        ),
      ).toBe(false);
    });

    it.each(
      Object.values(DOCUMENT_STATUS_ENUM).filter(
        (status) => status !== DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
      ),
    )('rechaza el estado %s (incluida la aprobación previa)', (status) => {
      expect(policy.isDocumentEligible(buildDocument({ status }))).toBe(false);
    });
  });

  describe('isCollaboratorEligible', () => {
    it('acepta al firmante pendiente en turno con correo', () => {
      const signer = buildSigner();
      expect(policy.isCollaboratorEligible(signer, [signer], true)).toBe(true);
    });

    it.each([COLABORATOR_TYPE_ENUM.WITNESS, COLABORATOR_TYPE_ENUM.REVIEWER])(
      'excluye a %s',
      (colaboratorType) => {
        const collaborator = buildSigner({ colaboratorType });
        expect(
          policy.isCollaboratorEligible(collaborator, [collaborator], false),
        ).toBe(false);
      },
    );

    it('excluye a quien ya no está PENDING', () => {
      const signer = buildSigner({ status: COLLABORATOR_STATUS_ENUM.SIGNED });
      expect(policy.isCollaboratorEligible(signer, [signer], false)).toBe(
        false,
      );
    });

    it('excluye a quien no tiene correo', () => {
      const signer = buildSigner({ email: null as never });
      expect(policy.isCollaboratorEligible(signer, [signer], false)).toBe(
        false,
      );
    });

    it('usa el correo de la cuenta si la invitación no trae uno', () => {
      const signer = buildSigner({
        email: null as never,
        account: { user: { email: 'cuenta@correo.com' } } as never,
      });
      expect(policy.isCollaboratorEligible(signer, [signer], false)).toBe(true);
    });

    it('secuencial: sólo el próximo firmante pendiente', () => {
      const first = buildSigner({ id: 'signer-1', signingOrder: 1 });
      const second = buildSigner({ id: 'signer-2', signingOrder: 2 });
      expect(policy.isCollaboratorEligible(second, [first, second], true)).toBe(
        false,
      );
      expect(policy.isCollaboratorEligible(first, [first, second], true)).toBe(
        true,
      );
    });

    it('sin orden: cualquier firmante pendiente', () => {
      const first = buildSigner({ id: 'signer-1', signingOrder: 1 });
      const second = buildSigner({ id: 'signer-2', signingOrder: 2 });
      expect(
        policy.isCollaboratorEligible(second, [first, second], false),
      ).toBe(true);
    });
  });

  describe('canRemind', () => {
    it('exige documento y firmante elegibles', () => {
      const signer = buildSigner();
      expect(policy.canRemind(buildDocument(), signer, [signer])).toBe(true);
      expect(
        policy.canRemind(
          buildDocument({ status: DOCUMENT_STATUS_ENUM.PENDING_APPROVAL }),
          signer,
          [signer],
        ),
      ).toBe(false);
    });

    it('toma el orden de firma del documento', () => {
      const first = buildSigner({ id: 'signer-1', signingOrder: 1 });
      const second = buildSigner({ id: 'signer-2', signingOrder: 2 });
      expect(policy.canRemind(buildDocument(), second, [first, second])).toBe(
        false,
      );
      expect(
        policy.canRemind(buildDocument({ isSequential: false }), second, [
          first,
          second,
        ]),
      ).toBe(true);
    });
  });

  describe('evaluate', () => {
    const signer = buildSigner();

    it('REMIND exactamente cuando canRemind', () => {
      expect(policy.evaluate(buildDocument(), signer, [signer])).toBe('REMIND');
    });

    it('WAIT_TURN si en firma secuencial firma alguien antes', () => {
      const first = buildSigner({ id: 'signer-0', signingOrder: 0 });

      expect(policy.evaluate(buildDocument(), signer, [first, signer])).toBe(
        'WAIT_TURN',
      );
    });

    it.each([
      DOCUMENT_STATUS_ENUM.CREATED,
      DOCUMENT_STATUS_ENUM.PENDING_APPROVAL,
    ])(
      'WAIT_TURN con el documento en %s (todavía puede entrar a firma)',
      (status) => {
        expect(
          policy.evaluate(buildDocument({ status }), signer, [signer]),
        ).toBe('WAIT_TURN');
      },
    );

    it.each([
      [
        'documento cancelado',
        buildDocument({ status: DOCUMENT_STATUS_ENUM.CANCELLED }),
        signer,
      ],
      [
        'documento completado',
        buildDocument({ status: DOCUMENT_STATUS_ENUM.COMPLETED }),
        signer,
      ],
      [
        'recordatorios apagados',
        buildDocument({ remindersEnabled: false }),
        signer,
      ],
      [
        'documento de integración',
        buildDocument({ createdViaApiKeyId: 'key-1' }),
        signer,
      ],
      [
        'firmante que ya firmó',
        buildDocument(),
        buildSigner({ status: COLLABORATOR_STATUS_ENUM.SIGNED }),
      ],
      [
        'firmante que rechazó',
        buildDocument(),
        buildSigner({ status: COLLABORATOR_STATUS_ENUM.REJECTED }),
      ],
      ['sin correo', buildDocument(), buildSigner({ email: '' })],
      [
        'testigo',
        buildDocument(),
        buildSigner({ colaboratorType: COLABORATOR_TYPE_ENUM.WITNESS }),
      ],
    ])('FINISHED: %s', (_case, document, collaborator) => {
      expect(policy.evaluate(document, collaborator, [collaborator])).toBe(
        'FINISHED',
      );
    });

    it('la participación terminada gana a la espera de turno', () => {
      const first = buildSigner({ id: 'signer-0', signingOrder: 0 });
      const signed = buildSigner({ status: COLLABORATOR_STATUS_ENUM.SIGNED });

      expect(
        policy.evaluate(
          buildDocument({ status: DOCUMENT_STATUS_ENUM.PENDING_APPROVAL }),
          signed,
          [first, signed],
        ),
      ).toBe('FINISHED');
    });
  });
});
