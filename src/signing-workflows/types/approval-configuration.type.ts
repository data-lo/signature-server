export type ApprovalConfiguration =
  | {
      required: false;
      reviewerUserId?: never;
    }
  | {
      required: true;
      reviewerUserId: string;
    };
