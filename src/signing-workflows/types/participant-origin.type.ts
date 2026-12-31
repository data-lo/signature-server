export type ParticipantOrigin =
  | {
      readonly source: 'MANUAL';
      readonly addToContacts: boolean;
    }
  | {
      readonly source: 'CONTACTS';
      readonly contactId: string;
    };
