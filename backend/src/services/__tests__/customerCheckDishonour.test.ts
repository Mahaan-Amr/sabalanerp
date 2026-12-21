import test from 'node:test';
import assert from 'node:assert/strict';
import { chequeDishonourPlan, returnCreditBacking } from '../customerCheckDishonour';

test('partial and full nonpayment exhaust free, then unreserved, then specific invoice reservations', () => {
  const rows = [
    { id: 'first', contractId: 'c', originId: null, invoiceId: null, deltaRials: 2000n, reservedDeltaRials: 0n },
    { id: 'hold', contractId: 'c', originId: 'first', invoiceId: 'trip', deltaRials: 0n, reservedDeltaRials: 2000n },
  ];
  const reserved = { originId: 'first', invoiceId: 'trip', contractId: 'c', amountRials: 1500n };
  assert.deepEqual(chequeDishonourPlan(rows, 3000n, 2500n), {
    unused: 2500n, overdue: 0n, reductions: [reserved],
  });
  assert.deepEqual(chequeDishonourPlan(rows, 3000n, 5000n), {
    unused: 3000n, overdue: 2000n, reductions: [{ ...reserved, amountRials: 2000n }],
  });
  const unreserved = { ...rows[0], id: 'second', deltaRials: 700n };
  assert.deepEqual(chequeDishonourPlan([...rows, unreserved], 3000n, 1001n).reductions, [
    { originId: 'second', invoiceId: null, contractId: 'c', amountRials: 700n },
    { ...reserved, amountRials: 1n },
  ]);
});

test('cash backing follows dated settlement shares once across invoices, credits and cash replacements', () => {
  const returns = [
    { id: 'one', referenceInvoiceId: 'i1', originalRials: 1200n },
    { id: 'two', referenceInvoiceId: 'i1', originalRials: 900n },
    { id: 'three', referenceInvoiceId: 'i2', originalRials: 2000n },
    { id: 'other', referenceInvoiceId: null, originalRials: 700n },
  ];
  const cheque = { checkId: 'check', collected: 1234n, lines: [
    { invoiceId: 'i1', amountRials: 2000n },
    { invoiceId: 'i2', amountRials: 2000n },
  ] };
  assert.deepEqual([...returnCreditBacking(returns, [cheque])], [['one', 1200n], ['two', 34n], ['three', 0n]]);
  assert.deepEqual([...returnCreditBacking(returns, [{ ...cheque, collected: 0n }])], [['one', 0n], ['two', 0n], ['three', 0n]]);
  assert.deepEqual([...returnCreditBacking(returns, [{ ...cheque, lines: cheque.lines.map(line => ({ ...line, dated: false })) }])],
    [['one', 0n], ['two', 0n], ['three', 0n]]);
  const replacement = { checkId: null, collected: 2200n, lines: [{ obligationCheckId: 'check', amountRials: 2200n }] };
  assert.deepEqual([...returnCreditBacking(returns, [cheque, replacement])], [['one', 1200n], ['two', 800n], ['three', 1434n]]);
});
