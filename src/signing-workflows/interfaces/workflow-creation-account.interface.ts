import { ACCOUNT_TYPE_ENUM } from 'src/account/enums/account-type.enum';

export interface WorkflowCreationAccount {
  id: string;
  accountType: ACCOUNT_TYPE_ENUM;
  organizationId: string | null;
}
