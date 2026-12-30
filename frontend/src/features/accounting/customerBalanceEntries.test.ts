import assert from 'node:assert/strict';
import test from 'node:test';
import { customerBalanceEntries } from './customerBalanceEntries';
import { allocatableRials, customerAllocationData } from './customerAllocationPlan';
import type { CustomerAccount } from './customerAccountModel';

const at = '2026-12-21T00:00:00Z';
const debt = { kind: 'RECEIVABLE', sourceKind: 'DEBIT', id: 'a', originalRials: '3000', remainingRials: '0',
  invoiceNumber: 'A-DEBIT', dueAt: at, agingDays: 2 };
const credit = { ...debt, id: 'c', kind: 'CREDIT', remainingRials: '9000', freeRials: '1234' };
const account = {
  activityItems: [debt], openItems: [], treasuryChecks: [], contracts: [{ id: 'contract', contractNumber: '100888' }],
  receipts: [{ id: 'bank', occurredAt: at, remainingRials: '110002000', freeRials: '9997000' },
    { id: 'consumed', occurredAt: at, remainingRials: '5000', freeRials: '0' }],
  measures: [
    { key: 'designated', rows: ['100000000', '5000'].map((amountRials, i) =>
      ({ at, amountRials, contractId: 'contract', id: String(i), label: 'تخصیص' })) },
    { key: 'reserved', rows: [{ id: 'r', at, amountRials: '100000', contractId: 'contract', label: 'رزرو' }] },
  ],
} as unknown as CustomerAccount;

test('all shows settled debt, free receipt, both designations and the separate reservation', () => {
  assert.equal(customerBalanceEntries(account, 'all', '').length, 5);
  assert.deepEqual(customerBalanceEntries(account, 'designated', '۱۰۰۸۸۸').map(row => row.amount), ['100000000','5000']);
  assert.equal(customerBalanceEntries(account, 'settled', '')[0].item?.originalRials, '3000');
  assert.equal(customerBalanceEntries(account, 'open', '').length, 0);
  assert.equal(customerBalanceEntries(account, 'overdue', '').length, 0);
  assert.equal(customerBalanceEntries(account, 'reserved', '')[0].amount, '100000');
  assert.equal(customerBalanceEntries(account, 'free', '')[0].amount, '9997000');
  assert.equal(allocatableRials(customerAllocationData(account).sources), BigInt(9997000));
});

test('one independent credit, no blocked cheque, only overdue open debt', () => {
  const open = { ...debt, remainingRials: '10' };
  const mixed = { ...account, openItems: [open,credit], activityItems: [open,credit],
    receipts: [...account.receipts, { id: 'legacy', occurredAt: at, freeRials: '99', componentKind: 'CHECK' }] } as CustomerAccount;
  assert.equal(customerBalanceEntries(mixed, 'free', '').length, 2);
  assert.equal(customerBalanceEntries(mixed, 'open', '').length, 1);
  assert.equal(customerBalanceEntries(mixed, 'overdue', '').length, 1);
  assert.equal(customerBalanceEntries(mixed, 'settled', '').length, 0);
  assert.equal(allocatableRials(customerAllocationData(mixed).sources), BigInt(9998234));
});

test('allocation keeps project returns distinct without exposing case or item IDs', () => {
  const returns = ['first', 'second'].map(id => ({ ...credit, id, sourceKind: 'PROJECT_RETURN',
    invoiceNumber: 'مرجوعی پروژه cm12345678901234567890123' }));
  const { sources } = customerAllocationData({ ...account, receipts: [], openItems: returns } as unknown as CustomerAccount);
  assert.deepEqual(sources.map(source => source.label), ['مرجوعی پروژه · ۱', 'مرجوعی پروژه · ۲']);
});
