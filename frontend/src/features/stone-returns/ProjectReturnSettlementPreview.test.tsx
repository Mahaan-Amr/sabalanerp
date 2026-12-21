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
