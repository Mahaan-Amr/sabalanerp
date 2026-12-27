import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import assert from 'node:assert/strict';
import CustomerReceiptPartsFields from './CustomerReceiptPartsFields';
import { newReceiptPart, receiptPartsPayload } from './customerFinanceDraft';

test('ورود و تأیید تومان و تاریخ شمسی در دریافت و تطبیق ابزار قبلی', () => {
  const context = { sourceShareWrites: { status: 'AVAILABLE' as const }, periods: [], rules: [], accounts: [], financialAccounts: [] };
  const parts = [
    { ...newReceiptPart('a'), amount: '123.4', fee: '۰٫۱' },
    { ...newReceiptPart('b'), kind: 'CHECK' as const, amount: '۰٫۱', due: '2026-03-21' },
  ];
  for (const resolution of [false, true]) {
    const draft = resolution ? parts.map(part => ({ ...part, fee: '' })) : parts;
    const html = renderToStaticMarkup(<CustomerReceiptPartsFields date="2026-03-21" parts={draft} context={context} onChange={() => {}} resolution={resolution} />);
    assert.match(html, /value="۱۲۳٫۴"/);
    assert.match(html, /۱۲۳٫۵ تومان/);
    assert.match(html, /۱۴۰۵/);
    assert.doesNotMatch(html, /ریال/);
    if (!resolution) assert.match(html, /۰٫۱ تومان/);
    const payload = receiptPartsPayload(draft, resolution);
    assert.deepEqual(payload.map(item => item.amountRials), ['1234', '1']);
    assert.equal(payload[1].check?.dueAt, '2026-03-21T00:00:00.000Z');
    assert.deepEqual(receiptPartsPayload(draft, resolution), payload);
  }
});

test('دریافت چهار ابزار و کارمزد شرکت بدون گرد کردن بازنمایی می‌شود', () => {
  const parts = (['BANK', 'CASH', 'CARD', 'CHECK'] as const).map(kind => ({
    ...newReceiptPart(kind), kind, amount: '۱۲۳٫۴', fee: kind === 'CARD' ? '۰٫۱' : '', due: '2026-03-21',
  }));
  const payload = receiptPartsPayload(parts);
  assert.deepEqual(payload.map(row => [row.kind, row.amountRials, row.feeRials]), [
    ['BANK', '1234', '0'], ['CASH', '1234', '0'], ['CARD', '1234', '1'], ['CHECK', '1234', '0'],
  ]);
});
