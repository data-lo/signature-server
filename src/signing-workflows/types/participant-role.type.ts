import { COLABORATOR_TYPE_ENUM } from 'src/document/enum/colaborator-type.enum';

export type ParticipantRole = `${Exclude<
  COLABORATOR_TYPE_ENUM,
  COLABORATOR_TYPE_ENUM.REVIEWER
>}`;
