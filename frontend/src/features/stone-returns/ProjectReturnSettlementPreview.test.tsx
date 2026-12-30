import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProjectReturnSettlementPreview } from './ProjectReturnSettlementPreview';

test('displays the split in Persian tomans and separates deliveries awaiting reconciliation', () => {
  const html = renderToStaticMarkup(<ProjectReturnSettlementPreview preview={{ groups: [{
    contractNumber: 'فروش', freeRials: '1234', offsetRials: '500', designatedRials: '400',
    rows: [{ unit: 'meter', product: 'سنگ', finalQuantity: '6', reopenedQuantity: '8',
      pendingRedeliveryQuantity: '2', redeliveryRials: '400', finalRials: '1734' }],
  }] }} />);
  for (const text of ['۱۲۳٫۴ تومان', '۵۰ تومان', '۴۰ تومان', 'در انتظار تطبیق خروج', '۸', '۲']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /ریال/);
});

test('shows only the net entitlement beside the settlement deduction', () => {
  const html = renderToStaticMarkup(<ProjectReturnSettlementPreview preview={{ groups: [{
    contractNumber: 'فروش', discountRials: '121', amountRials: '879',
    freeRials: '0', offsetRials: '379', designatedRials: '500', rows: [],
  }] }} />);
  for (const text of ['سهم تخفیف تسویه','۱۲٫۱ تومان','بستانکاری خالص','۸۷٫۹ تومان']) assert.ok(html.includes(text), text);
});

test('a new return leaves its whole credit for manual allocation', () => {
  const html = renderToStaticMarkup(<ProjectReturnSettlementPreview preview={{ groups: [{
    contractNumber: 'فروش', freeRials: '1234', offsetRials: '0', designatedRials: '0', rows: [],
  }] }} />);
  assert.match(html, /تخصیص دستی/);
  assert.doesNotMatch(html, /تهاتر بدهی|اختصاص به قرارداد/);
});
