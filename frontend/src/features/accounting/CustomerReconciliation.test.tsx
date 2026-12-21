import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CustomerReconciliation from './CustomerReconciliation';

test('a bank mismatch names the receipt, the expected amount and the action, even without debt', () => {
  const html = renderToStaticMarkup(<CustomerReconciliation report={{ ledgerRials: '-20', allocatableRials: '20',
    appliedRials: '0', refundedRials: '0', issues: [{ code: 'BANK', recordId: 'receipt-24', expectedRials: '20', actualRials: '12' }] }} />);
  assert.match(html, /receipt-24/);
  assert.match(html, /حساب مالی/);
  assert.match(html, /۲ تومان/);
  assert.match(html, /۱٫۲ تومان/);
  assert.doesNotMatch(html, /مغایرتی پیدا نشد/);
});

test('invoice matching separates ledger conflicts and uncertain usage even when net balances agree', () => {
  const row = { invoiceNumber: 'sale-1', itemId: 'item-1', voucherId: 'voucher-1',
    originalRials: '101', remainingRials: '1', ledgerRials: '101' };
  const html = renderToStaticMarkup(<CustomerReconciliation report={{ ledgerRials: '1', allocatableRials: '0',
    appliedRials: '100', refundedRials: '0', issues: [], recognition: [
      { ...row, status: 'EXACT' }, { ...row, itemId: 'item-2', status: 'CONFLICT', ledgerRials: '100' },
      { ...row, itemId: 'item-3', status: 'UNPROVEN', invoiceNumber: null },
    ] }} />);
  for (const label of ['تطبیق قطعی', 'مغایرت سند', 'نیازمند بررسی منشأ و مصرف', 'sale-1', 'voucher-1', '۱۰٫۱ تومان', '۰٫۱ تومان'])
    assert.ok(html.includes(label), label);
  assert.doesNotMatch(html, /مغایرتی پیدا نشد/);
});
