import { test } from 'node:test';
import assert from 'node:assert/strict';
import { customerCheckAt } from '../accountingCustomerReceiptBalance';

test('customer cheque history follows custody and partial settlements at the reporting date', () => {
  const at = (day: number) => new Date(Date.UTC(2026, 9, day));
  const events = ['RECEIVED', 'ENDORSED', 'RECIPIENT_RETURNED', 'DEPOSITED', 'PARTIAL_BANK_OUTCOME', 'PARTIAL_SETTLED']
    .map((eventType, i) => ({ sequence: i + 1, occurredAt: at(i + 1), eventType,
      evidence: i >= 4 ? { kind: 'CHECK_SETTLE', amountRials: '40', unpaidRials: '10' } : {} }));
  const read = (day: number) => customerCheckAt({ amountRials: '100', events: [...events].reverse() }, at(day));
  assert.equal(read(0), null);
  assert.equal(read(2)?.status, 'ENDORSED');
  assert.equal(read(3)?.status, 'RECEIVED');
  assert.deepEqual(read(4), { status: 'DEPOSITED', sequence: 4, clearedRials: 0n, replacedRials: 0n, unpaidRials: 0n });
  assert.deepEqual(read(5), { status: 'DEPOSITED', sequence: 5, clearedRials: 40n, replacedRials: 0n, unpaidRials: 10n });
  assert.deepEqual(read(6), { status: 'PARTIAL_SETTLED', sequence: 6, clearedRials: 80n, replacedRials: 0n, unpaidRials: 20n });
});
