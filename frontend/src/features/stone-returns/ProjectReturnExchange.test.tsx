import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ExchangeHistory, RedeliveryAgreement } from './ProjectReturnExchange';

test('a recorded replacement agreement uses exact tomans and exchange history links both movements', () => {
  const html = renderToStaticMarkup(<>
    <RedeliveryAgreement value={{ reference: 'توافق فروشنده', rate: '123.4' }} editable={false} disabled unit="متر" change={() => {}} />
    <ExchangeHistory exchange={{ occurredAt: '2026-10-01', movements: [{ itemId: 'item', incomingEventId: 'arrival',
      outgoingEventId: 'departure', quantity: '2', unit: 'meter' }] }} />
  </>);
  for (const text of ['۱۲۳٫۴ تومان', 'توافق فروشنده', '۱۴۰۵', 'arrival', 'departure']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /ریال|<input/);
});
