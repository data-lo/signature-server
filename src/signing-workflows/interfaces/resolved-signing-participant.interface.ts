import { ParticipantOrigin } from '../types/participant-origin.type';
import { ParticipantRegistration } from '../types/participant-registration.type';
import { ParticipantRole } from '../types/participant-role.type';
import { ResolvedParticipantIdentity } from './resolved-participant-identity.interface';
import { SignaturePosition } from './signature-position.interface';

export interface ResolvedSigningParticipant {
  readonly role: ParticipantRole;
  readonly origin: ParticipantOrigin;
  readonly identity: ResolvedParticipantIdentity;
  readonly registration: ParticipantRegistration;
  readonly orderIndex: number;
  readonly signerTaxId: string | null;
  readonly signatures: readonly SignaturePosition[];
}
