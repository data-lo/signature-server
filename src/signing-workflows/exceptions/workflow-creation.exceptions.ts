import { BadRequestException, HttpStatus } from '@nestjs/common';

import { CONTACT_NOT_IN_ACTIVE_ACCOUNT_MESSAGE } from 'src/directory/directory-collaborators.service';

export enum WORKFLOW_CREATION_ERROR_CODE_ENUM {
  WORKFLOW_REQUIRES_SIGNER = 'WORKFLOW_REQUIRES_SIGNER',
  INVALID_WORKFLOW_SIGNATURE_TYPE = 'INVALID_WORKFLOW_SIGNATURE_TYPE',
  INVALID_PARTICIPANT_CONFIGURATION = 'INVALID_PARTICIPANT_CONFIGURATION',
  INVALID_SIGNER_TAX_ID = 'INVALID_SIGNER_TAX_ID',
  WORKFLOW_APPROVAL_NOT_ALLOWED = 'WORKFLOW_APPROVAL_NOT_ALLOWED',
  INVALID_APPROVAL_CONFIGURATION = 'INVALID_APPROVAL_CONFIGURATION',
  MISSING_SIGNATURE_POSITION = 'MISSING_SIGNATURE_POSITION',
  INVALID_SIGNATURE_POSITION = 'INVALID_SIGNATURE_POSITION',
  OVERLAPPING_SIGNATURE_POSITIONS = 'OVERLAPPING_SIGNATURE_POSITIONS',
  WORKFLOW_CONTACT_NOT_FOUND = 'WORKFLOW_CONTACT_NOT_FOUND',
}

export abstract class WorkflowCreationException extends BadRequestException {
  protected constructor(
    readonly code: WORKFLOW_CREATION_ERROR_CODE_ENUM,
    message: string,
  ) {
    super({
      statusCode: HttpStatus.BAD_REQUEST,
      error: 'Bad Request',
      message,
      code,
    });
  }
}

export class WorkflowRequiresSignerException extends WorkflowCreationException {
  constructor() {
    super(
      WORKFLOW_CREATION_ERROR_CODE_ENUM.WORKFLOW_REQUIRES_SIGNER,
      'El flujo de firma debe tener al menos un participante con rol SIGNER',
    );
  }
}

export class InvalidWorkflowSignatureTypeException extends WorkflowCreationException {
  constructor(reason: string) {
    super(
      WORKFLOW_CREATION_ERROR_CODE_ENUM.INVALID_WORKFLOW_SIGNATURE_TYPE,
      reason,
    );
  }
}

export class InvalidParticipantConfigurationException extends WorkflowCreationException {
  constructor(participantIndex: number, reason: string) {
    super(
      WORKFLOW_CREATION_ERROR_CODE_ENUM.INVALID_PARTICIPANT_CONFIGURATION,
      `El participante ${participantIndex + 1} tiene una configuración inválida: ${reason}`,
    );
  }
}

export class InvalidSignerTaxIdException extends WorkflowCreationException {
  constructor(participantIndex: number, reason: string) {
    super(
      WORKFLOW_CREATION_ERROR_CODE_ENUM.INVALID_SIGNER_TAX_ID,
      `El RFC del participante ${participantIndex + 1} no es válido: ${reason}`,
    );
  }
}

export class WorkflowApprovalNotAllowedException extends WorkflowCreationException {
  constructor() {
    super(
      WORKFLOW_CREATION_ERROR_CODE_ENUM.WORKFLOW_APPROVAL_NOT_ALLOWED,
      'Solo las cuentas de tipo ORGANIZATION pueden requerir aprobación en un documento',
    );
  }
}

export class InvalidApprovalConfigurationException extends WorkflowCreationException {
  constructor(reason: string) {
    super(
      WORKFLOW_CREATION_ERROR_CODE_ENUM.INVALID_APPROVAL_CONFIGURATION,
      reason,
    );
  }
}

export class MissingSignaturePositionException extends WorkflowCreationException {
  constructor(participantIndex: number) {
    super(
      WORKFLOW_CREATION_ERROR_CODE_ENUM.MISSING_SIGNATURE_POSITION,
      `Es obligatorio indicar la ubicación de la firma de cada firmante: falta la del participante ${participantIndex + 1}`,
    );
  }
}

export class InvalidSignaturePositionException extends WorkflowCreationException {
  constructor(participantIndex: number, positionIndex: number, reason: string) {
    super(
      WORKFLOW_CREATION_ERROR_CODE_ENUM.INVALID_SIGNATURE_POSITION,
      `La ubicación de firma ${positionIndex + 1} del participante ${participantIndex + 1} no es válida: ${reason}`,
    );
  }
}

export class OverlappingSignaturePositionsException extends WorkflowCreationException {
  constructor(page: number) {
    super(
      WORKFLOW_CREATION_ERROR_CODE_ENUM.OVERLAPPING_SIGNATURE_POSITIONS,
      `Las firmas no pueden solaparse: hay ubicaciones superpuestas en la página ${page}`,
    );
  }
}

export class WorkflowContactNotFoundException extends WorkflowCreationException {
  constructor() {
    super(
      WORKFLOW_CREATION_ERROR_CODE_ENUM.WORKFLOW_CONTACT_NOT_FOUND,
      CONTACT_NOT_IN_ACTIVE_ACCOUNT_MESSAGE,
    );
  }
}
