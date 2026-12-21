import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileCustomer } from '../customerReconciliation';

const account = {
  debitOpenRials: 60n, standaloneCreditRials: 0n, unallocatedCreditRials: 10n,
  activityItems: [{ id: 'invoice', kind: 'RECEIVABLE', originalRials: 100n, remainingRials: 60n }],
  receipts: [{ id: 'cash', componentKind: 'BANK', source: { type: 'BANK', id: 'source' },
    financialAccountId: 'bank', postedVoucherId: 'receipt', sourceParentId: null, checkInstrumentId: null,
    amountRials: 55n, effectiveAmountRials: 55n, remainingRials: 10n, refundableRials: 10n,
    allocations: [{ reversedAt: null, lines: [{ openItemId: 'invoice', amountRials: 40n }] }], adjustments: [] }],
  refunds: [{ id: 'refund', amountRials: 5n, refundOfId: 'cash', postedVoucherId: 'return', financialAccountId: 'bank' }],
  creditAllocations: [],
};
const ledger = {
  netRials: 50n, flows: [
    { voucherId: 'receipt', financialAccountId: 'bank', amountRials: 55n },
    { voucherId: 'return', financialAccountId: 'bank', amountRials: -5n },
  ],
};

test('a refund reduces free credit without reversing the allocation and ledger drift is explicit', () => {
  const clean = reconcileCustomer(account, ledger, []);
  assert.deepEqual(clean.issues, []);
  assert.equal(clean.appliedRials, 40n);
  assert.equal(clean.allocatableRials, 10n);
  assert.equal(clean.refundedRials, 5n);
  const mismatch = reconcileCustomer(account, { ...ledger, netRials: 45n }, []);
  assert.deepEqual(mismatch.issues, [{ code: 'LEDGER', recordId: null, expectedRials: 50n, actualRials: 45n }]);
});

test('only active lines settle debt, credit refunds consume free credit and missing targets are identified', () => {
  const allocations = [{ reversedAt: new Date(), lines: [{ openItemId: 'invoice', amountRials: 50n }] },
    { reversedAt: null, lines: [{ openItemId: 'missing', amountRials: 40n }] }];
  const result = reconcileCustomer({ ...account, receipts: [{ ...account.receipts[0], allocations }],
    activityItems: [...account.activityItems, { id: 'credit', kind: 'CREDIT', originalRials: 20n, remainingRials: 10n }],
    refunds: [...account.refunds, { ...account.refunds[0], id: 'other', refundOfId: null, amountRials: 10n, postedVoucherId: 'other' }],
    standaloneCreditRials: 10n }, { netRials: 40n, flows: [...ledger.flows,
      { voucherId: 'other', financialAccountId: 'bank', amountRials: -10n }] }, []);
  assert.equal(result.appliedRials, 40n);
  assert.deepEqual(result.issues.map(row => [row.code, row.recordId]), [['DEBT', 'invoice'], ['TARGET', 'cash']]);
});

test('partial cheque collection is the only bank inflow and limits refundability after allocations', () => {
  const receipt = { ...account.receipts[0], componentKind: 'CHECK', checkInstrumentId: 'check',
    amountRials: 70n, refundableRials: 5n };
  const input = { ...account, receipts: [receipt] };
  const checks = [{ id: 'check', amountRials: 70n, clearedRials: 50n, unpaidRials: 15n, status: 'PARTIAL_SETTLED',
    settlementIds: ['collection'] }];
  const posted = { ...ledger, flows: [{ ...ledger.flows[0], voucherId: 'collection', amountRials: 50n }, ledger.flows[1]] };
  assert.deepEqual(reconcileCustomer(input, posted, checks).issues, []);
  const broken = reconcileCustomer(input, ledger, [{ ...checks[0], clearedRials: 45n }]);
  assert.deepEqual(broken.issues.map(row => row.code), ['REFUNDABLE', 'COLLECTION']);
  assert.equal(reconcileCustomer(input, ledger, []).issues[0]?.code, 'CHECK');
  assert.equal(reconcileCustomer(account, { ...ledger, flows: [ledger.flows[1]] }, []).issues[0]?.code, 'BANK');
});

test('equal drift in debt and credit cannot hide behind an unchanged net', () => {
  const result = reconcileCustomer({ ...account, debitOpenRials: 61n, unallocatedCreditRials: 11n }, ledger, []);
  assert.deepEqual(result.issues.map(row => row.code), ['DEBT_TOTAL', 'FREE_TOTAL']);
});

test('designating receipt and independent credit reduces allocatable funds without changing ledger balance', () => {
  const result = reconcileCustomer({ ...account, standaloneCreditRials: 5n,
    activityItems: [...account.activityItems, { id: 'credit', kind: 'CREDIT', originalRials: 5n, remainingRials: 5n, designatedRials: 4n }],
    receipts: [{ ...account.receipts[0], designatedRials: 8n, refundableRials: 2n }] }, { ...ledger, netRials: 45n }, []);
  assert.deepEqual(result.issues, []);
  assert.equal(result.allocatableRials, 3n);
});
