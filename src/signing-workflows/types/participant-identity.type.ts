export type ParticipantIdentity =
  | {
      source: 'MANUAL';
      firstName: string;
      lastName: string;
      email: string;
      addToDirectory: boolean;
      linkedUserId?: never;
    }
  | {
      source: 'DIRECTORY';
      linkedUserId: string;
      firstName?: never;
      lastName?: never;
      email?: never;
      addToDirectory?: never;
    };
