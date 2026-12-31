import { Injectable } from '@nestjs/common';
import { isEmail, isUUID } from 'class-validator';

import { ACCOUNT_TYPE_ENUM } from 'src/account/enums/account-type.enum';
import { COLABORATOR_TYPE_ENUM } from 'src/document/enum/colaborator-type.enum';
import { SIGNATURE_TYPE_ENUM } from 'src/document/enum/signature-type.enum';
import { findOverlappingSignaturePositions } from 'src/document/utils/signature-collision.util';
import {
  isSignaturePositionWithinPageBounds,
  RATIO_EPSILON,
} from 'src/document/utils/signature-position.util';
import { normalizeTaxId, RFC_FORMAT } from 'src/document/utils/tax-id.util';

import { CreateSigningWorkflowCommand } from '../commands/create-signing-workflow.command';
import {
  InvalidApprovalConfigurationException,
  InvalidParticipantConfigurationException,
  InvalidSignaturePositionException,
  InvalidSignerTaxIdException,
  InvalidWorkflowSignatureTypeException,
  MissingSignaturePositionException,
  OverlappingSignaturePositionsException,
  WorkflowApprovalNotAllowedException,
  WorkflowRequiresSignerException,
} from '../exceptions/workflow-creation.exceptions';
import { SignaturePosition } from '../interfaces/signature-position.interface';
import { SigningParticipant } from '../interfaces/signing-participant.interface';
import { SigningWorkflowConfiguration } from '../interfaces/signing-workflow-configuration.interface';
import { WorkflowCreationAccount } from '../interfaces/workflow-creation-account.interface';
import { ParticipantIdentity } from '../types/participant-identity.type';

const SIGNATURE_TYPES: ReadonlySet<string> = new Set(
  Object.values(SIGNATURE_TYPE_ENUM),
);

const PARTICIPANT_ROLES: ReadonlySet<string> = new Set([
  COLABORATOR_TYPE_ENUM.SIGNER,
  COLABORATOR_TYPE_ENUM.WITNESS,
]);

const IDENTITY_FIELDS_BY_SOURCE: Readonly<
  Record<ParticipantIdentity['source'], readonly string[]>
> = {
  MANUAL: ['firstName', 'lastName', 'email', 'addToContacts'],
  CONTACTS: ['contactId'],
};

const PARTICIPANT_SOURCES: ReadonlySet<string> = new Set(
  Object.keys(IDENTITY_FIELDS_BY_SOURCE),
);

const INDIVIDUAL_SIGNATURE_SETTINGS = [
  'signatureType',
  'requiresDifferentSignatures',
] as const;

type ManualParticipantIdentity = Extract<
  ParticipantIdentity,
  { source: 'MANUAL' }
>;

type ContactParticipantIdentity = Extract<
  ParticipantIdentity,
  { source: 'CONTACTS' }
>;

interface IndexedPosition extends SignaturePosition {
  participantIndex: number;
}

@Injectable()
export class WorkflowCreationPolicy {
  assertCanCreate(
    command: CreateSigningWorkflowCommand,
    account: WorkflowCreationAccount,
  ): void {
    this.assertHasSigners(command);
    this.assertSignatureType(command);
    this.assertParticipantConfiguration(command);
    this.assertApprovalConfiguration(command, account);
    this.assertSignaturePositions(command);
  }

  requiresVerification(configuration: SigningWorkflowConfiguration): boolean {
    return (
      configuration.signatureType === SIGNATURE_TYPE_ENUM.SIMPLE ||
      configuration.requiresTwoFactorAuth === true
    );
  }

  countSigners(participants: readonly SigningParticipant[]): number {
    return participants.filter((participant) => this.isSigner(participant))
      .length;
  }

  countBiometricSigners(command: CreateSigningWorkflowCommand): number {
    return command.configuration.signatureType === SIGNATURE_TYPE_ENUM.BIOMETRIC
      ? this.countSigners(command.participants)
      : 0;
  }

  private assertHasSigners(command: CreateSigningWorkflowCommand): void {
    if (this.countSigners(command.participants ?? []) === 0) {
      throw new WorkflowRequiresSignerException();
    }
  }

  private assertSignatureType(command: CreateSigningWorkflowCommand): void {
    const { signatureType } = command.configuration;
    if (!SIGNATURE_TYPES.has(signatureType)) {
      throw new InvalidWorkflowSignatureTypeException(
        'El tipo de firma del flujo debe ser SIMPLE, FIEL o BIOMETRIC',
      );
    }

    if ('requiresDifferentSignatures' in command.configuration) {
      throw new InvalidWorkflowSignatureTypeException(
        'El tipo de firma se define solo con configuration.signatureType',
      );
    }

    const participantWithOwnType = command.participants.findIndex(
      (participant) =>
        INDIVIDUAL_SIGNATURE_SETTINGS.some((setting) => setting in participant),
    );
    if (participantWithOwnType !== -1) {
      throw new InvalidWorkflowSignatureTypeException(
        `El tipo de firma es general para todo el flujo; el participante ${participantWithOwnType + 1} no puede definir uno propio`,
      );
    }
  }

  private assertParticipantConfiguration(
    command: CreateSigningWorkflowCommand,
  ): void {
    const { signatureType } = command.configuration;

    command.participants.forEach((participant, index) => {
      if (!PARTICIPANT_ROLES.has(participant.role)) {
        throw new InvalidParticipantConfigurationException(
          index,
          'el rol debe ser SIGNER o WITNESS',
        );
      }

      if ('requiresTwoFactorAuth' in participant) {
        throw new InvalidParticipantConfigurationException(
          index,
          'el doble factor se configura para todo el flujo',
        );
      }

      if (
        !Number.isInteger(participant.orderIndex) ||
        participant.orderIndex < 0
      ) {
        throw new InvalidParticipantConfigurationException(
          index,
          'orderIndex debe ser un entero mayor o igual a cero',
        );
      }

      this.assertIdentity(participant, index);

      const taxId = this.normalizedTaxId(participant);
      if (this.isSigner(participant)) {
        this.assertSignerTaxId(taxId, signatureType, index);
        return;
      }

      if (taxId !== null) {
        throw new InvalidParticipantConfigurationException(
          index,
          'un testigo no puede registrar RFC de firmante',
        );
      }
      if (participant.signatures?.length) {
        throw new InvalidParticipantConfigurationException(
          index,
          'un testigo no lleva ubicaciones de firma',
        );
      }
    });
  }

  private assertIdentity(participant: SigningParticipant, index: number): void {
    const { identity } = participant;
    if (!identity || !PARTICIPANT_SOURCES.has(identity.source)) {
      throw new InvalidParticipantConfigurationException(
        index,
        'la identidad debe tener origen MANUAL o CONTACTS',
      );
    }

    this.assertIdentityFields(identity, index);

    if (identity.source === 'CONTACTS') {
      this.assertContactIdentity(identity, index);
      return;
    }
    this.assertManualIdentity(identity, index);
  }

  private assertIdentityFields(
    identity: ParticipantIdentity,
    index: number,
  ): void {
    const allowedFields = IDENTITY_FIELDS_BY_SOURCE[identity.source];
    const unexpectedFields = Object.entries(identity)
      .filter(
        ([field, value]) =>
          field !== 'source' &&
          value !== undefined &&
          !allowedFields.includes(field),
      )
      .map(([field]) => field);

    if (unexpectedFields.length > 0) {
      throw new InvalidParticipantConfigurationException(
        index,
        `una identidad con origen ${identity.source} no admite: ${unexpectedFields.join(', ')}`,
      );
    }
  }

  private assertContactIdentity(
    identity: ContactParticipantIdentity,
    index: number,
  ): void {
    if (!isUUID(identity.contactId)) {
      throw new InvalidParticipantConfigurationException(
        index,
        'una identidad con origen CONTACTS requiere un contactId con formato UUID',
      );
    }
  }

  private assertManualIdentity(
    identity: ManualParticipantIdentity,
    index: number,
  ): void {
    if (!this.hasText(identity.firstName) || !this.hasText(identity.lastName)) {
      throw new InvalidParticipantConfigurationException(
        index,
        'una identidad con origen MANUAL requiere firstName y lastName',
      );
    }

    if (!this.hasText(identity.email) || !isEmail(identity.email.trim())) {
      throw new InvalidParticipantConfigurationException(
        index,
        'una identidad con origen MANUAL requiere un email válido',
      );
    }

    if (typeof identity.addToContacts !== 'boolean') {
      throw new InvalidParticipantConfigurationException(
        index,
        'una identidad con origen MANUAL debe indicar addToContacts',
      );
    }
  }

  private hasText(value: unknown): value is string {
    return typeof value === 'string' && value.trim() !== '';
  }

  private assertSignerTaxId(
    taxId: string | null,
    signatureType: SigningWorkflowConfiguration['signatureType'],
    index: number,
  ): void {
    if (taxId === null) {
      return;
    }

    if (signatureType !== SIGNATURE_TYPE_ENUM.FIEL) {
      throw new InvalidSignerTaxIdException(
        index,
        'el RFC del firmante solo se admite en documentos con firma avanzada',
      );
    }

    if (!RFC_FORMAT.test(taxId)) {
      throw new InvalidSignerTaxIdException(
        index,
        'debe tener 12 o 13 caracteres con formato de RFC',
      );
    }
  }

  private assertApprovalConfiguration(
    command: CreateSigningWorkflowCommand,
    account: WorkflowCreationAccount,
  ): void {
    const { approval } = command.configuration;
    if (!approval || typeof approval.required !== 'boolean') {
      throw new InvalidApprovalConfigurationException(
        'La configuración de aprobación debe indicar si es requerida',
      );
    }

    if (!approval.required) {
      if (approval.reviewerUserId !== undefined) {
        throw new InvalidApprovalConfigurationException(
          'reviewerUserId solo puede enviarse cuando la aprobación es requerida',
        );
      }
      return;
    }

    if (account.accountType !== ACCOUNT_TYPE_ENUM.ORGANIZATION) {
      throw new WorkflowApprovalNotAllowedException();
    }

    if (!approval.reviewerUserId?.trim()) {
      throw new InvalidApprovalConfigurationException(
        'Debe indicarse el usuario aprobador cuando la aprobación es requerida',
      );
    }
  }

  private assertSignaturePositions(
    command: CreateSigningWorkflowCommand,
  ): void {
    const positionsByPage = new Map<number, IndexedPosition[]>();

    command.participants.forEach((participant, participantIndex) => {
      if (!this.isSigner(participant)) {
        return;
      }

      const signatures = participant.signatures ?? [];
      if (signatures.length === 0) {
        throw new MissingSignaturePositionException(participantIndex);
      }

      signatures.forEach((position, positionIndex) => {
        const reason = this.findPositionViolation(position);
        if (reason) {
          throw new InvalidSignaturePositionException(
            participantIndex,
            positionIndex,
            reason,
          );
        }

        const positionsOnPage = positionsByPage.get(position.page) ?? [];
        positionsOnPage.push({ ...position, participantIndex });
        positionsByPage.set(position.page, positionsOnPage);
      });
    });

    const overlap = findOverlappingSignaturePositions(
      positionsByPage,
      RATIO_EPSILON,
    );
    if (overlap) {
      throw new OverlappingSignaturePositionsException(overlap[0].page);
    }
  }

  private findPositionViolation(position: SignaturePosition): string | null {
    if (!Number.isInteger(position.page) || position.page < 1) {
      return 'la página debe ser un entero mayor o igual a 1';
    }

    const coordinates = [position.xRatio, position.yRatio];
    if (
      coordinates.some(
        (value) => !Number.isFinite(value) || value < 0 || value > 1,
      )
    ) {
      return 'las coordenadas deben estar entre 0 y 1';
    }

    const dimensions = [position.widthRatio, position.heightRatio];
    if (
      dimensions.some(
        (value) => !Number.isFinite(value) || value <= 0 || value > 1,
      )
    ) {
      return 'el ancho y el alto deben ser mayores que 0 y no superar 1';
    }

    if (!isSignaturePositionWithinPageBounds(position)) {
      return 'se sale de los límites de la página';
    }

    return null;
  }

  private normalizedTaxId(participant: SigningParticipant): string | null {
    if (
      participant.signerTaxId === undefined ||
      participant.signerTaxId === null
    ) {
      return null;
    }
    return normalizeTaxId(participant.signerTaxId) || null;
  }

  private isSigner(participant: SigningParticipant): boolean {
    return participant.role === COLABORATOR_TYPE_ENUM.SIGNER;
  }
}
