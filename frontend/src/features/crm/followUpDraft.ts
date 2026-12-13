import { draftRecord } from '@/lib/modelDraft';

const followUpDraftFields = [
  'customerId', 'potentialProjectId', 'communicationType', 'workType', 'happenedAt', 'summary', 'outcome',
  'noNextActionReason', 'nextTitle', 'nextCommunicationType', 'nextDueAt', 'nextInstructions',
] as const;

export type FollowUpDraft = Record<typeof followUpDraftFields[number], string> & {
  hasNextAction: boolean;
  mode: 'quick' | 'full';
};

export function parseFollowUpDraft(value: unknown): FollowUpDraft {
  if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'mode')) {
    const draft = draftRecord(value, [...followUpDraftFields, 'mode'], ['hasNextAction']);
    if (draft.mode !== 'quick' && draft.mode !== 'full') throw Error('DRAFT_MODEL_INVALID');
    return draft as FollowUpDraft;
  }
  const draft = draftRecord(value, followUpDraftFields, ['hasNextAction']) as Omit<FollowUpDraft, 'mode'>;
  const mode = draft.outcome || draft.nextTitle || draft.nextCommunicationType || draft.noNextActionReason ? 'full' : 'quick';
  return { ...draft, mode };
}
