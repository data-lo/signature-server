export type ParticipantRegistration =
  | {
      readonly status: 'REGISTERED';
      readonly userId: string;
      readonly accountId: string;
    }
  | {
      readonly status: 'EXTERNAL';
      readonly userId: null;
      readonly accountId: null;
    };
