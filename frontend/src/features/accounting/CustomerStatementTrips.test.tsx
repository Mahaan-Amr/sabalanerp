import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SaleActions } from './CustomerStatementTrips';
import type { CustomerAccount } from './customerAccountModel';

test('a final return explains why settlement discounts cannot be added or reversed', () => {
  function render(returnBlock?: string) {
    const posting = { id: 'sale', grossRials: '100', returnBlock, discounts: [
      { id: 'd', postedAt: '2026-03-10', amountRials: '10', reason: 'فروش نقدی' },
    ] };
    const account = { contracts: [], receipts: [], capabilities: { canReviewDispatch: true },
      activityItems: [{ id: 'item', invoiceId: 'sale', kind: 'RECEIVABLE', remainingRials: '50' }],
      dispatchTrips: [{ postings: [posting], at: '2026-03-10', drivers: [], lines: [] }],
    } as unknown as CustomerAccount;
    return renderToStaticMarkup(<SaleActions account={account} invoiceId="sale" receive={()=>{}}
      allocate={()=>{}} release={()=>{}} refresh={async()=>{}}/>);
  }
  const blocked = render('ابتدا مرجوعی قطعی را اصلاح کنید');
  assert.match(blocked, /ابتدا مرجوعی قطعی/);
  assert.doesNotMatch(blocked, /ثبت تخفیف تسویه|برگشت تخفیف تسویه/);
  const writable = render();
  assert.match(writable, /ثبت تخفیف تسویه/);
  assert.match(writable, /برگشت تخفیف تسویه/);
});
