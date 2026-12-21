import assert from 'node:assert/strict';
import test from 'node:test';
import { customerCheckAt } from '../accountingCustomerReceiptBalance';

test('partial replacement reduces exposure without recording a bank outcome or ending supplier custody', () => {
  const occurredAt = new Date();
  const events = [
    { sequence: 1, eventType: 'ENDORSED', occurredAt, evidence: {} },
    { sequence: 2, eventType: 'PARTIAL_REPLACEMENT', occurredAt, evidence: { kind: 'CHECK_REPLACE', amountRials: '1234' } },
  ];
  const value = customerCheckAt({ amountRials: 5000n, events }, occurredAt)!;
  assert.equal(value.status, 'ENDORSED');
  assert.equal(value.replacedRials, 1234n);
  assert.equal(value.unpaidRials + value.clearedRials, 0n);
});
