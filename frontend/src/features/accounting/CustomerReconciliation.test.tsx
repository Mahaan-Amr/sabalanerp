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
  assert.match(html, /۲۰ ریال/);
  assert.match(html, /۱۲ ریال/);
  assert.doesNotMatch(html, /مغایرتی پیدا نشد/);
});
