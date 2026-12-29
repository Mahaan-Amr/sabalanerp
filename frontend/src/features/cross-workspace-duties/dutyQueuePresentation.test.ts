import assert from 'node:assert/strict';
import { groupDuties, visibleDutyCategory } from './dutyCategories';
import { buildDutyQueueTabs, dutyClaimFailureMessage, dutyQueueEmptyTitle, dutyReceiptCutoff, unitDutyView } from './dutyQueuePresentation';

assert.deepEqual(
  buildDutyQueueTabs({ open: 2, available: 3, triage: 4, historyUnseen: 5, canManageTriage: false }).map(({ value, count }) => ({ value, count })),
  [
    { value: 'assigned', count: 2 },
    { value: 'unit', count: 3 },
    { value: 'history', count: 5 },
  ],
);
assert.deepEqual(
  buildDutyQueueTabs({ open: 2, available: 3, triage: 4, historyUnseen: 5, canManageTriage: true }).map(({ value, label, count }) => ({ value, label, count })),
  [
    { value: 'assigned', label: 'وظایف من', count: 2 },
    { value: 'unit', label: 'وظایف واحد', count: 4 },
    { value: 'history', label: 'سوابق', count: 5 },
  ],
);
assert.equal(unitDutyView(), 'available');
assert.equal(unitDutyView(false), 'available');
assert.equal(unitDutyView(true), 'triage');
const rows = [
  { access: 'AVAILABLE' as const, updatedAt: '2026-12-01T10:00:00Z' },
  { access: 'MANAGER_TRIAGE' as const, updatedAt: '2026-12-02T10:00:00Z' },
  { access: 'ASSIGNEE' as const, updatedAt: '2026-12-03T10:00:00Z' },
];
assert.equal(dutyReceiptCutoff('triage', rows), rows[0].updatedAt);
assert.equal(dutyReceiptCutoff('triage', rows.slice(1)), undefined);
assert.equal(dutyReceiptCutoff('history', rows), rows[2].updatedAt);
assert.equal(dutyReceiptCutoff('assigned', rows), undefined);
assert.equal(buildDutyQueueTabs().find(tab => tab.value === 'history')?.countSuffix, 'جدید');
assert.equal(dutyQueueEmptyTitle('available'), 'کاری برای پذیرش وجود ندارد');
assert.equal(
  dutyClaimFailureMessage({ response: { status: 403, data: { error: 'این درخواست را شما ثبت کرده‌اید؛ مدیر حسابداری دیگری باید آن را دریافت کند.' } } }),
  'این درخواست را شما ثبت کرده‌اید؛ مدیر حسابداری دیگری باید آن را دریافت کند.',
);
assert.match(dutyClaimFailureMessage({ response: { status: 500, data: {} } }), /پذیرش وظیفه انجام نشد/);
const groups = groupDuties([
  { id: 'a', status: 'OPEN', sourceActionCode: 'ACCOUNTING_PROCESS_CONTRACT_CORRECTION', overdue: true },
  { id: 'b', status: 'OPEN', sourceActionCode: 'LOADING_CANCELLATION_REVIEW', overdue: false },
  { id: 'c', status: 'OPEN', sourceActionCode: 'ACCOUNTING_VERIFY_CONTRACT_CORRECTION', overdue: false },
  { id: 'd', status: 'COMPLETED', sourceActionCode: 'UNKNOWN_ACTION', overdue: true },
]);
assert.deepEqual(groups.map(group => [group.label, group.overdue, group.duties.map(row => row.id)]), [
  ['اصلاح قرارداد', 1, ['a', 'c']],
  ['لغو بارگیری', 0, ['b']],
  ['سایر وظایف', 0, ['d']],
]);
assert.equal(visibleDutyCategory(groups, null), 'correction');
assert.equal(visibleDutyCategory(groups, 'cancellation'), 'cancellation');
assert.equal(visibleDutyCategory(groups, 'missing'), 'correction');
assert.equal(visibleDutyCategory(groups, ''), null);
assert.equal(visibleDutyCategory([], 'correction'), null);

console.log('Cross-workspace duty queue presentation tests passed.');
