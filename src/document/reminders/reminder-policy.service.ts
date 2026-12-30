import { Injectable } from '@nestjs/common';

import { CollaboratorEntity } from '../entities/collaborator.entity';
import { DocumentEntity } from '../entities/document.entity';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import { COLLABORATOR_STATUS_ENUM } from '../enum/collaborator-status.enum';
import { DOCUMENT_STATUS_ENUM } from '../enum/document-status.enum';
import { collaboratorEmail } from '../utils/collaborator-display.util';
import { isSignerTurn } from '../utils/next-signer.util';

/**
 * Qué hacer con un recordatorio:
 * - `REMIND`: enviarlo.
 * - `WAIT_TURN`: todavía no le toca (firma secuencial con alguien antes, o documento que aún no
 *   entra a firma). Se aplaza: puede volver a aplicar.
 * - `FINISHED`: la participación terminó (firmó, rechazó, el documento salió de firma, se apagaron
 *   los recordatorios, sin correo). No vuelve a aplicar.
 */
export type ReminderDecision = 'REMIND' | 'WAIT_TURN' | 'FINISHED';

/**
 * Estados previos a la firma: el documento todavía puede llegar a `PENDING_SIGNATURE`, así que un
 * recordatorio en uno de ellos espera en vez de terminar.
 */
const PRE_SIGNATURE_DOCUMENT_STATUSES: readonly DOCUMENT_STATUS_ENUM[] = [
  DOCUMENT_STATUS_ENUM.CREATED,
  DOCUMENT_STATUS_ENUM.PENDING_APPROVAL,
];

/**
 * Reglas de negocio que deciden si un firmante puede recibir recordatorios de firma.
 *
 * No consulta la base: recibe el documento y los colaboradores ya leídos, así que la misma regla
 * sirve para programar el primer recordatorio (`ReminderScheduleService.scheduleAfterInvitation`)
 * y, más adelante, para que el proceso de envío vuelva a evaluarla antes de cada correo.
 */
@Injectable()
export class ReminderPolicyService {
  /**
   * Evalúa todas las condiciones de elegibilidad: las del documento y las del firmante.
   *
   * @param document - Documento al que pertenece el firmante.
   * @param collaborator - Colaborador evaluado, con `account.user` cargado si tiene cuenta (de ahí
   *   sale su correo).
   * @param signers - Todos los colaboradores SIGNER del documento; definen el turno.
   * @returns `true` si el firmante debe recibir recordatorios.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * if (policy.canRemind(document, signer, signers)) {
   *   await scheduleService.createScheduleIfMissing(signer.id, new Date());
   * }
   * ```
   */
  canRemind(
    document: DocumentEntity,
    collaborator: CollaboratorEntity,
    signers: CollaboratorEntity[],
  ): boolean {
    return (
      this.isDocumentEligible(document) &&
      this.isCollaboratorEligible(collaborator, signers, document.isSequential)
    );
  }

  /**
   * Decide qué hacer con un recordatorio: enviarlo, esperar el turno o terminar la programación.
   *
   * `REMIND` coincide exactamente con `canRemind`. Lo que no se envía se separa en lo que puede
   * volver a aplicar (`WAIT_TURN`: no es su turno, o el documento aún no entra a firma) y lo que
   * no (`FINISHED`: cualquier otra condición incumplida).
   *
   * @param document - Documento del firmante.
   * @param collaborator - Colaborador evaluado, con `account.user` cargado si tiene cuenta.
   * @param signers - Todos los colaboradores SIGNER del documento.
   * @returns La decisión.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * policy.evaluate(document, signer, signers); // 'WAIT_TURN' si firma alguien antes
   * ```
   */
  evaluate(
    document: DocumentEntity,
    collaborator: CollaboratorEntity,
    signers: CollaboratorEntity[],
  ): ReminderDecision {
    if (this.canRemind(document, collaborator, signers)) return 'REMIND';

    const documentConfigured =
      document.remindersEnabled === true && !document.createdViaApiKeyId;
    const participationOpen =
      collaborator.colaboratorType === COLABORATOR_TYPE_ENUM.SIGNER &&
      collaborator.status === COLLABORATOR_STATUS_ENUM.PENDING &&
      collaboratorEmail(collaborator).trim() !== '';
    if (!documentConfigured || !participationOpen) return 'FINISHED';

    if (PRE_SIGNATURE_DOCUMENT_STATUSES.includes(document.status)) {
      return 'WAIT_TURN';
    }
    if (document.status !== DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE) {
      return 'FINISHED';
    }
    // Documento en firma y participación abierta: lo único que falta es el turno.
    return 'WAIT_TURN';
  }

  /**
   * Valida estado, origen y configuración del documento.
   *
   * - Configuración: `remindersEnabled` en `true`. Los documentos anteriores a la migración 118
   *   nacieron en `false`, así que siguen sin recordatorios.
   * - Origen: nada creado por la API de integración (`createdViaApiKeyId`); esos firmantes los
   *   avisa el integrador.
   * - Estado: sólo `PENDING_SIGNATURE`. En `PENDING_APPROVAL` todavía no se invitó a nadie (la
   *   aprobación previa va primero) y cualquier otro estado ya no acepta firmas.
   *
   * @param document - Documento a evaluar.
   * @returns `true` si el documento admite recordatorios.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * policy.isDocumentEligible(document); // false si viene de una API key
   * ```
   */
  isDocumentEligible(document: DocumentEntity): boolean {
    return (
      document.remindersEnabled === true &&
      !document.createdViaApiKeyId &&
      document.status === DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE
    );
  }

  /**
   * Valida rol, estado, correo y turno del firmante.
   *
   * - Rol: sólo `SIGNER`; testigos y revisores quedan fuera.
   * - Estado: `PENDING` (aún no firma ni rechaza).
   * - Correo: el de su cuenta o el de la invitación (`collaboratorEmail`); sin correo no hay a
   *   dónde enviar.
   * - Turno: `isSignerTurn`. En un documento secuencial sólo el próximo firmante pendiente; sin
   *   orden, cualquiera pendiente.
   *
   * @param collaborator - Colaborador a evaluar.
   * @param signers - Todos los colaboradores SIGNER del documento.
   * @param isSequential - Si el documento tiene orden de firma.
   * @returns `true` si el firmante admite recordatorios.
   *
   * @throws Nada.
   *
   * @example
   * ```ts
   * policy.isCollaboratorEligible(signer, signers, document.isSequential);
   * ```
   */
  isCollaboratorEligible(
    collaborator: CollaboratorEntity,
    signers: CollaboratorEntity[],
    isSequential: boolean,
  ): boolean {
    return (
      collaborator.colaboratorType === COLABORATOR_TYPE_ENUM.SIGNER &&
      collaborator.status === COLLABORATOR_STATUS_ENUM.PENDING &&
      collaboratorEmail(collaborator).trim() !== '' &&
      isSignerTurn(collaborator, signers, isSequential)
    );
  }
}
