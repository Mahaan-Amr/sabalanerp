import assert from 'node:assert/strict';
import test from 'node:test';
import { chequeOutcomePayload, chequeReceiptAccountOptions, chequeReceiptPayload, emptyChequeReceipt } from './customerFinanceDraft';

test('a selected Treasury cheque sends only its identity, using the original receipt date', () => {
  const candidate = {
    id: 'existing-cheque', receivedAt: '2026-10-25T13:14:15.265Z', dueAt: '2026-12-19T00:00:00.000Z',
    serialNumber: '341221', bankName: 'بانک', amountRials: '9007199254740993',
  };
  const draft = { ...emptyChequeReceipt, mode: 'EXISTING' as const, checkId: candidate.id, assetLedgerId: 'ledger' };
  const result = chequeReceiptPayload(draft, [candidate], '2026-11-01', '7000');
  assert.deepEqual(result, { occurredAt: candidate.receivedAt, amountRials: '0',
    cheque: { existingCheckId: candidate.id, assetLedgerId: 'ledger' } });
  assert.throws(() => chequeReceiptPayload(draft, [], '2026-11-01', '7000'), /خزانه/);
});

test('a custody account is available for a historical handover during its active dates', () => {
  const historical = { id: 'custody', titlePersian: 'حساب تاریخی آزمون', currency: 'IRR', kind: 'OTHER',
    activeFrom: '2026-01-01T00:00:00Z', activeTo: '2026-10-30T00:00:00Z' };
  const context = { sourceShareWrites: { status: 'AVAILABLE' as const }, periods: [], rules: [], accounts: [],
    financialAccounts: [], chequeFinancialAccounts: [historical] };
  assert.deepEqual(chequeReceiptAccountOptions(context, '2026-10-25T13:14:15.265Z', '').financialAccounts, [historical]);
  assert.deepEqual(chequeReceiptAccountOptions(context, '2026-11-01', '').financialAccounts, []);
});

test('وصول، عدم پرداخت کامل و جزئی و کارمزد هر بار دقیقاً به ریال می‌رسند', () => {
  const draft = { ...emptyChequeReceipt, assetLedgerId: 'ledger', serialNumber: '123', bankName: 'بانک', dueAt: '2026-03-21' };
  const saved = chequeReceiptPayload(draft, [], '2026-03-20', '۱۲۳٫۴');
  assert.equal(saved.amountRials, '1234');
  assert.equal(saved.cheque.dueAt, '2026-03-21T00:00:00.000Z');
  assert.deepEqual(chequeOutcomePayload('۱۲۳٫۴', '۰', '', ''), { amountRials: '1234', unpaidRials: '0' });
  assert.deepEqual(chequeOutcomePayload('۰', '۱۲۳٫۴', '', ''), { amountRials: '0', unpaidRials: '1234' });
  for (let attempt = 0; attempt < 2; attempt++)
    assert.deepEqual(chequeOutcomePayload('۱۲۳٫۳', '۰٫۱', '۰٫۱', 'fees'),
      { amountRials: '1233', unpaidRials: '1', feeRials: '1', feeLedgerAccountId: 'fees' });
  assert.throws(() => chequeOutcomePayload('۱۲۳', '۰٫۰۱', '', ''), /تومان/);
});
