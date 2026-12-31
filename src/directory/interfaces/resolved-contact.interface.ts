export interface ResolvedContact {
  readonly contactId: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly userId: string | null;
  readonly accountId: string | null;
}
