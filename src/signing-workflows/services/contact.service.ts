import { BadRequestException, Injectable } from '@nestjs/common';

import { AccountMemberService } from 'src/account/account-member.service';
import { AccountMatch } from 'src/account/interfaces/account-match.interface';
import { DirectoryCollaboratorsService } from 'src/directory/directory-collaborators.service';
import { ResolvedContact } from 'src/directory/interfaces/resolved-contact.interface';
import { normalizeContactEmail } from 'src/directory/utils/directory-contact.utils';
import { normalizeTaxId } from 'src/document/utils/tax-id.util';

import { WorkflowContactNotFoundException } from '../exceptions/workflow-creation.exceptions';
import { ResolvedParticipantIdentity } from '../interfaces/resolved-participant-identity.interface';
import { ResolvedSigningParticipant } from '../interfaces/resolved-signing-participant.interface';
import { SigningParticipant } from '../interfaces/signing-participant.interface';
import { WorkflowCreationAccount } from '../interfaces/workflow-creation-account.interface';
import { ParticipantIdentity } from '../types/participant-identity.type';
import { ParticipantOrigin } from '../types/participant-origin.type';
import { ParticipantRegistration } from '../types/participant-registration.type';

interface IdentifiedParticipant {
  participant: SigningParticipant;
  identity: ResolvedParticipantIdentity;
  linkedAccount: AccountMatch | null;
}

@Injectable()
export class ContactService {
  constructor(
    private readonly directoryCollaborators: DirectoryCollaboratorsService,
    private readonly accountMemberService: AccountMemberService,
  ) {}

  async resolveParticipants(
    participants: readonly SigningParticipant[],
    account: WorkflowCreationAccount,
  ): Promise<readonly ResolvedSigningParticipant[]> {
    const contacts = await this.resolveContacts(participants, account);
    const identified = participants.map((participant) =>
      this.identifyParticipant(participant, contacts),
    );
    const accountsByEmail = await this.resolveAccounts(identified);

    return identified.map(({ participant, identity, linkedAccount }) => ({
      role: participant.role,
      origin: this.resolveOrigin(participant.identity),
      identity,
      registration: this.resolveRegistration(
        linkedAccount ?? accountsByEmail.get(identity.email),
      ),
      orderIndex: participant.orderIndex,
      signerTaxId: participant.signerTaxId
        ? normalizeTaxId(participant.signerTaxId) || null
        : null,
      signatures: (participant.signatures ?? []).map((position) => ({
        ...position,
      })),
    }));
  }

  private async resolveContacts(
    participants: readonly SigningParticipant[],
    account: WorkflowCreationAccount,
  ): Promise<ReadonlyMap<string, ResolvedContact>> {
    const contactIds = [
      ...new Set(
        participants.flatMap(({ identity }) =>
          identity.source === 'CONTACTS' ? [identity.contactId] : [],
        ),
      ),
    ];
    if (contactIds.length === 0) return new Map();

    try {
      return await this.directoryCollaborators.resolveContactsByIds(
        account,
        contactIds,
      );
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw new WorkflowContactNotFoundException();
      }
      throw error;
    }
  }

  private identifyParticipant(
    participant: SigningParticipant,
    contacts: ReadonlyMap<string, ResolvedContact>,
  ): IdentifiedParticipant {
    if (participant.identity.source === 'MANUAL') {
      return {
        participant,
        identity: this.resolveIdentity(participant.identity),
        linkedAccount: null,
      };
    }

    const contact = contacts.get(participant.identity.contactId);
    if (!contact) {
      throw new WorkflowContactNotFoundException();
    }

    return {
      participant,
      identity: this.resolveIdentity(contact),
      linkedAccount:
        contact.userId && contact.accountId
          ? { userId: contact.userId, accountId: contact.accountId }
          : null,
    };
  }

  private resolveIdentity(
    source: ResolvedParticipantIdentity,
  ): ResolvedParticipantIdentity {
    return {
      firstName: source.firstName.trim(),
      lastName: source.lastName.trim(),
      email: normalizeContactEmail(source.email),
    };
  }

  private async resolveAccounts(
    identified: readonly IdentifiedParticipant[],
  ): Promise<ReadonlyMap<string, AccountMatch>> {
    const emails = identified
      .filter(({ linkedAccount }) => !linkedAccount)
      .map(({ identity }) => identity.email);
    if (emails.length === 0) return new Map();

    return this.accountMemberService.findAccountsByEmails([...new Set(emails)]);
  }

  private resolveOrigin(identity: ParticipantIdentity): ParticipantOrigin {
    return identity.source === 'CONTACTS'
      ? { source: 'CONTACTS', contactId: identity.contactId }
      : { source: 'MANUAL', addToContacts: identity.addToContacts };
  }

  private resolveRegistration(
    match: AccountMatch | undefined,
  ): ParticipantRegistration {
    return match
      ? {
          status: 'REGISTERED',
          userId: match.userId,
          accountId: match.accountId,
        }
      : { status: 'EXTERNAL', userId: null, accountId: null };
  }
}
