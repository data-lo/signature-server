import { ParticipantIdentity } from '../types/participant-identity.type';
import { ParticipantRole } from '../types/participant-role.type';
import { SignaturePosition } from './signature-position.interface';

export interface SigningParticipant {
  role: ParticipantRole;
  identity: ParticipantIdentity;
  orderIndex: number;
  signerTaxId?: string;
  signatures?: SignaturePosition[];
}
