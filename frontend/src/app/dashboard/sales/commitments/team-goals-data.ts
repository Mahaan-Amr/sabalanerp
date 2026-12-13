import type { Goal, GoalRange } from './configurable-goals-data';

export const teamGoalsPath = '/sales/commitments/team-goals';

export type TeamGoalMember = {
  sellerId: string; sellerName: string; target: string | null; actual: string | null; share: number | null;
  percentage: number | null;
};

export type TeamGoal = GoalRange & Pick<Goal, 'id' | 'label' | 'templateKey' | 'unit' | 'direction' |
  'target' | 'actual' | 'remaining' | 'percentage' | 'archived' | 'editable' | 'version'> & {
  name: string; month: string | null; members: TeamGoalMember[];
};

export type TeamGoalList = {goals: TeamGoal[]; page: number; pages: number};
export type TeamGoalRevision = {
  version: number; target: string; createdAt: string; actorName: string | null; archived: boolean;
  members: Pick<TeamGoalMember, 'sellerId' | 'sellerName' | 'target'>[];
};
