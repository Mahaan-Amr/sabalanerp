import { Prisma, type PrismaClient, type CrossWorkspaceDuty } from '@prisma/client';
import type { ReassignCrossWorkspaceDutyInput } from './crossWorkspaceDutyAdapters/types';
import { lockCrossWorkspaceDuty } from './crossWorkspaceDutyLock';

type Database = PrismaClient | Prisma.TransactionClient;
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));

// Use the locked duty after the expected assignee check, never the client's snapshot alone.
export function dutyAssignmentReason(currentAssigneeUserId: string | null, value?: string | null) {
  const reason = value?.trim() || null;
  if (currentAssigneeUserId !== null && (!reason || reason.length < 3)) throw new Error('REASON_REQUIRED');
  return reason;
}

// A legacy routing failure must not make restricted work available for self-claim.
export async function wasReleasedByManager(db: Database, dutyId: string) {
  const last = await db.crossWorkspaceDutyAuditVersion.findFirst({
    where: { dutyId, eventCode: { in: ['ASSIGNED', 'REASSIGNED', 'CLAIMED', 'UNASSIGNED_TRIAGE', 'UNASSIGNED'] } },
    orderBy: { version: 'desc' }, select: { eventCode: true },
  });
  return last?.eventCode === 'UNASSIGNED';
}

export async function nextAssignmentSequence(db: Database, dutyId: string) {
  const latest = await db.crossWorkspaceDutyAssignmentHistory.aggregate({
    where: { dutyId }, _max: { sequence: true },
  });
  return (latest._max.sequence ?? 0) + 1;
}

export const reassignIndividualDuty = async (
  database: Database,
  input: ReassignCrossWorkspaceDutyInput,
  authorize: (duty: CrossWorkspaceDuty) => Promise<void>,
  event: 'REASSIGNED' | 'CLAIMED' = 'REASSIGNED',
) => {
  const now = input.now ?? new Date();
  await lockCrossWorkspaceDuty(database, input.dutyId);
  const duty = await database.crossWorkspaceDuty.findUnique({ where: { id: input.dutyId } });
  if (!duty || duty.status !== 'OPEN') throw new Error('DUTY_NOT_OPEN');
  if (duty.currentAssigneeUserId !== input.expectedAssigneeUserId) throw new Error('ASSIGNEE_CHANGED');
  if (input.targetUserId === null && !duty.currentAssigneeUserId) throw new Error('DUTY_REASSIGN_CONFLICT');
  const reason = dutyAssignmentReason(duty.currentAssigneeUserId, input.reason);
  await authorize(duty);
  const changed = await database.crossWorkspaceDuty.updateMany({
    where: { id: duty.id, status: 'OPEN', currentAssigneeUserId: input.expectedAssigneeUserId },
    data: { currentAssigneeUserId: input.targetUserId, responsibilityId: null },
  });
  if (!changed.count) throw new Error('DUTY_REASSIGN_CONFLICT');
  await database.crossWorkspaceDutyAssignmentHistory.updateMany({
    where: { dutyId: duty.id, endedAt: null },
    data: { endedAt: now, endReason: 'REASSIGNED', changedByUserId: input.actorUserId },
  });
  await database.crossWorkspaceDutyAssignmentHistory.create({ data: {
    dutyId: duty.id, sequence: await nextAssignmentSequence(database, duty.id),
    assignedUserId: input.targetUserId, responsibilityId: null,
    destinationWorkspaceCode: duty.destinationWorkspaceCode,
    destinationQueueCode: duty.destinationQueueCode, startedAt: now,
    changedByUserId: input.actorUserId, policyVersion: input.policyVersion,
  } });
  const audit = await database.crossWorkspaceDutyAuditVersion.aggregate({
    where: { dutyId: duty.id }, _max: { version: true },
  });
  await database.crossWorkspaceDutyAuditVersion.create({ data: {
    dutyId: duty.id, version: (audit._max.version ?? 0) + 1, eventCode: input.targetUserId === null ? 'UNASSIGNED' : event,
    actorUserId: input.actorUserId, sourceVersion: duty.sourceVersion,
    envelopeVersion: duty.envelopeVersion, policyVersion: input.policyVersion, reason,
    beforeJson: json({ currentAssigneeUserId: input.expectedAssigneeUserId }),
    afterJson: json({ currentAssigneeUserId: input.targetUserId }),
  } });
  return database.crossWorkspaceDuty.findUniqueOrThrow({ where: { id: duty.id } });
};
