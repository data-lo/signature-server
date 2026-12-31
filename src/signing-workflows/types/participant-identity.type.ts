export type ParticipantIdentity =
  | {
      source: 'MANUAL';
      firstName: string;
      lastName: string;
      email: string;
      addToContacts: boolean;
      contactId?: never;
    }
  | {
      source: 'CONTACTS';
      contactId: string;
      firstName?: never;
      lastName?: never;
      email?: never;
      addToContacts?: never;
    };
