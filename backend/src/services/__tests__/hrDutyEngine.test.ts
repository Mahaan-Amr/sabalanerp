import assert from 'node:assert/strict';
import { dutyAssignmentReason } from '../crossWorkspaceDutyReassignment';
import {
  HR_DUTY_DEFINITIONS,
  deriveHrDutyRoutingContext,
  evaluateHrDutyResponse,
  formatHrDutyDeadlineTehran,
  planHrDutyDeadlineEvents,
  planHrDutyReassignment,
} from '../hrDutyEngine';

const now = new Date('2026-08-09T08:00:00.000Z');

assert.equal(dutyAssignmentReason(null), null);
assert.equal(dutyAssignmentReason(null, '   '), null);
assert.equal(dutyAssignmentReason(null, '  یادداشت  '), 'یادداشت');
for (const missing of [undefined, null, '', '  ', ' اب ']) {
  assert.throws(() => dutyAssignmentReason('previous-owner', missing), /REASON_REQUIRED/);
}
assert.equal(dutyAssignmentReason('previous-owner', '  تغییر شیفت  '), 'تغییر شیفت');

assert.deepEqual(
  HR_DUTY_DEFINITIONS.LEGACY_HR_WORK_ITEM_REVIEW.allowedActionCodes,
  ['APPROVE', 'REJECT', 'RETURN', 'REQUEST_CLARIFICATION'],
  'supported actions are code-owned rather than accepted from request data',
);
assert.deepEqual(
  HR_DUTY_DEFINITIONS.FINANCE_APPROVAL.responseSchema,
  {
    type: 'object',
    properties: {
      actionCode: { type: 'string', enum: ['APPROVE', 'REJECT', 'RETURN', 'REQUEST_CLARIFICATION'] },
      reason: { type: ['string', 'null'], minLength: 3 },
    },
    required: ['actionCode', 'reason'],
    additionalProperties: false,
  },
);
assert.deepEqual(
  deriveHrDutyRoutingContext(HR_DUTY_DEFINITIONS.FINANCE_APPROVAL, { sourceKey: null }),
  { scopeType: 'GLOBAL', scopeId: null },
);
assert.deepEqual(
  deriveHrDutyRoutingContext(HR_DUTY_DEFINITIONS.COMPANY_MANAGER_REVIEW, {
    sourceKey: 'HIRING:application-42:REVIEW:user-7',
    positionId: 'position-9',
  }),
  { scopeType: 'GLOBAL', scopeId: null },
);
assert.equal(HR_DUTY_DEFINITIONS.COMPANY_MANAGER_REVIEW.destinationWorkspaceCode, null);
assert.equal(HR_DUTY_DEFINITIONS.COMPANY_MANAGER_DECISION.routingScope, 'GLOBAL');
assert.equal(HR_DUTY_DEFINITIONS.COMPANY_MANAGER_DECISION.destinationWorkspaceCode, null);
assert.throws(
  () => deriveHrDutyRoutingContext(HR_DUTY_DEFINITIONS.RESPONSIBLE_SUPERVISOR_REVIEW, {
    sourceKey: 'HIRING:application-42:REVIEW:user-7',
  }),
  /HR_DUTY_SOURCE_SCOPE_UNAVAILABLE/,
);

const validResponse = evaluateHrDutyResponse({
  duty: {
    status: 'OPEN',
    currentAssigneeUserId: 'assignee-1',
    sourceVersion: 3,
    envelopeVersion: 1,
  },
  actorUserId: 'assignee-1',
  actionCode: 'APPROVE',
  expectedSourceVersion: 3,
  expectedEnvelopeVersion: 1,
  reason: null,
  sourceIsCurrent: true,
  assigneeIsEligible: true,
  responsibilityIsCurrent: true,
  separationOfDutiesSatisfied: true,
  allowedActionCodes: HR_DUTY_DEFINITIONS.LEGACY_HR_WORK_ITEM_REVIEW.allowedActionCodes,
  sourceActorUserId: 'source-1',
});
assert.deepEqual(validResponse, { allowed: true });

for (const [name, decision] of [
  ['stale source', evaluateHrDutyResponse({
    duty: { status: 'OPEN', currentAssigneeUserId: 'assignee-1', sourceVersion: 3, envelopeVersion: 1 },
    actorUserId: 'assignee-1', actionCode: 'APPROVE', expectedSourceVersion: 2,
    expectedEnvelopeVersion: 1, reason: null, sourceIsCurrent: true, assigneeIsEligible: true,
    responsibilityIsCurrent: true, separationOfDutiesSatisfied: true,
    allowedActionCodes: HR_DUTY_DEFINITIONS.LEGACY_HR_WORK_ITEM_REVIEW.allowedActionCodes,
    sourceActorUserId: 'source-1',
  })],
  ['revoked assignee', evaluateHrDutyResponse({
    duty: { status: 'OPEN', currentAssigneeUserId: 'assignee-1', sourceVersion: 3, envelopeVersion: 1 },
    actorUserId: 'assignee-1', actionCode: 'APPROVE', expectedSourceVersion: 3,
    expectedEnvelopeVersion: 1, reason: null, sourceIsCurrent: true, assigneeIsEligible: false,
    responsibilityIsCurrent: true, separationOfDutiesSatisfied: true,
    allowedActionCodes: HR_DUTY_DEFINITIONS.LEGACY_HR_WORK_ITEM_REVIEW.allowedActionCodes,
    sourceActorUserId: 'source-1',
  })],
  ['self approval', evaluateHrDutyResponse({
    duty: { status: 'OPEN', currentAssigneeUserId: 'assignee-1', sourceVersion: 3, envelopeVersion: 1 },
    actorUserId: 'assignee-1', actionCode: 'APPROVE', expectedSourceVersion: 3,
    expectedEnvelopeVersion: 1, reason: null, sourceIsCurrent: true, assigneeIsEligible: true,
    responsibilityIsCurrent: true, separationOfDutiesSatisfied: true,
    allowedActionCodes: HR_DUTY_DEFINITIONS.LEGACY_HR_WORK_ITEM_REVIEW.allowedActionCodes,
    sourceActorUserId: 'assignee-1',
  })],
] as const) {
  assert.equal(decision.allowed, false, `${name} must fail closed`);
}

assert.deepEqual(planHrDutyDeadlineEvents({
  dueAt: new Date('2026-08-10T07:00:00.000Z'), now, existingEventCodes: [], status: 'OPEN',
}), ['NEAR_DUE']);
assert.deepEqual(planHrDutyDeadlineEvents({
  dueAt: new Date('2026-08-08T07:00:00.000Z'), now, existingEventCodes: ['OVERDUE'], status: 'OPEN',
}), ['MANAGER_ESCALATION'], 'overdue and 24-hour escalation are independently idempotent');
assert.deepEqual(planHrDutyDeadlineEvents({
  dueAt: new Date('2026-08-08T07:00:00.000Z'), now, existingEventCodes: [], status: 'WAIVED',
}), [], 'waived duties never generate deadline events');

assert.deepEqual(planHrDutyReassignment({
  status: 'OPEN', currentAssigneeUserId: 'old-user', currentEnvelopeVersion: 1,
  nextAssigneeUserId: 'new-user', nextEnvelopeVersion: 1,
  dueAt: new Date('2026-08-12T08:00:00.000Z'), resetDueAt: null,
}), { predecessorStatus: 'WAIVED', endReason: 'REASSIGNED', successorDueAt: new Date('2026-08-12T08:00:00.000Z') });
assert.deepEqual(planHrDutyReassignment({
  status: 'OPEN', currentAssigneeUserId: 'old-user', currentEnvelopeVersion: 1,
  nextAssigneeUserId: 'old-user', nextEnvelopeVersion: 2,
  dueAt: new Date('2026-08-12T08:00:00.000Z'), resetDueAt: null,
}), { predecessorStatus: 'CANCELLED', endReason: 'SOURCE_CHANGED', successorDueAt: new Date('2026-08-12T08:00:00.000Z') });

assert.match(
  formatHrDutyDeadlineTehran(new Date('2026-08-09T11:00:00.000Z')),
  /۱۴:۳۰/,
  'exact deadline instants display in Persian Jalali Tehran time',
);

console.log('HR duty engine policy tests passed.');
