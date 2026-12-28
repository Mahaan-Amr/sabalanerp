import assert from 'node:assert/strict';
import { groupDuties, visibleDutyCategory } from './dutyCategories';
import { buildDutyQueueTabs, dutyClaimFailureMessage, dutyQueueEmptyTitle } from './dutyQueuePresentation';

assert.deepEqual(
  buildDutyQueueTabs({ open: 2, available: 3, triage: 4, historyUnseen: 5, canManageTriage: false }).map(({ value, count }) => ({ value, count })),
  [
    { value: 'assigned', count: 2 },
    { value: 'available', count: 3 },
    { value: 'history', count: 5 },
  ],
);
assert.deepEqual(
  buildDutyQueueTabs({ open: 2, available: 3, triage: 4, historyUnseen: 5, canManageTriage: true }).map(({ value, label }) => ({ value, label })),
  [
    { value: 'assigned', label: 'برای اقدام من' },
    { value: 'available', label: 'پذیرش کار' },
    { value: 'triage', label: 'تعیین مسئول' },
    { value: 'history', label: 'سوابق' },
  ],
);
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
