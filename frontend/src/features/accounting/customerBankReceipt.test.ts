import assert from 'node:assert/strict';
import test from 'node:test';
import { receiptAccountOptions, openingLinesPayload, newOpeningLine, treasuryTomanPayload, newReceiptPart, receiptPartsPayload, bankReceiptOptions, bankReceiptPayload } from './customerFinanceDraft';
import { editableTomans, type CustomerAccount } from './customerAccountModel';
import type { CustomerFinanceContext } from './CustomerReceiptPartsFields';

test('each mixed receipt method selects only its own active rial accounts on the operation date', () => {
  const bank = { id: 'bank', titlePersian: 'Bank', currency: 'IRR', kind: 'BANK', activeFrom: '2026-01-01', activeTo: null };
  const rows = [bank, { ...bank, id: 'till', kind: 'CASH' }, { ...bank, id: 'future', activeFrom: '2026-02-01' },
    { ...bank, id: 'other', kind: 'OTHER' }, { ...bank, id: 'foreign', kind: 'CASH', currency: 'USD' },
    { ...bank, id: 'closed', kind: 'CASH', activeTo: '2026-01-01' }];
  const ids = (kind: 'CASH' | 'CARD' | 'BANK' | 'CHECK', date = '2026-01-15') =>
    receiptAccountOptions(rows, kind, date).map(row => row.id);
  assert.deepEqual(ids('BANK'), ['bank']);
  assert.deepEqual(ids('CARD'), ['bank']);
  assert.deepEqual(ids('CASH'), ['till']);
  assert.deepEqual(ids('CASH', '2026-01-01'), ['till', 'closed']);
  assert.deepEqual(ids('CHECK'), ['bank', 'till', 'other']);
});

test('bank receipt records exact rials with the configured active bank accounts only', () => {
  const starts = '2026-01-01';
  const account = { id: 'bank-ledger', code: 'test', titlePersian: 'Bank ledger', partyRequirement: 'FORBIDDEN',
    financialAccountRequirement: 'REQUIRED', statementRole: 'ASSET', normalSide: 'DEBIT', effectiveFrom: starts, effectiveTo: null, dimensionRules: [] };
  const bank = { id: 'bank', titlePersian: 'Bank', currency: 'IRR', kind: 'BANK', activeFrom: starts, activeTo: null };
  const historicalBank = { ...bank, id: 'historical-bank', activeTo: '2026-01-15' };
  const context: CustomerFinanceContext = {
    sourceShareWrites: { status: 'CLOSED', message: 'Unavailable' }, periods: [],
    rules: [{ id: 'rule', code: 'test', version: 1, effectiveFrom: starts, effectiveTo: null, bankClearingAccountId: 'bank-ledger', receivableAccountId: 'receivable', customerAdvanceAccountId: 'advance' }],
    accounts: [account, { ...account, id: 'other-ledger' }],
    financialAccounts: [bank],
    bankFinancialAccounts: [bank, historicalBank, { ...bank, id: 'cashbox', kind: 'CASH' },
      { ...bank, id: 'foreign-bank', currency: 'USD' }, { ...bank, id: 'future-bank', activeFrom: '2026-02-01' },
      { ...bank, id: 'inactive-bank', activeTo: '2026-01-01' }],
  };
  const options = bankReceiptOptions(context, '2026-01-15', 'rule');
  assert.deepEqual(options.financialAccounts.map(row => row.id), ['bank', 'historical-bank']);
  assert.deepEqual(bankReceiptOptions(context, '2026-01-16', 'rule').financialAccounts.map(row => row.id), ['bank']);
  assert.deepEqual(options.ledgerAccounts.map(row => row.id), ['bank-ledger']);
  assert.deepEqual(bankReceiptPayload(options, '۹۰۰٬۷۱۹٬۹۲۵٬۴۷۴٬۰۹۹٫۳', 'bank', 'bank-ledger'),
    { amountRials: '9007199254740993', financialAccountId: 'bank', bankLedgerId: 'bank-ledger' });
  assert.deepEqual(bankReceiptPayload(options, '۱۲۳٫۴', historicalBank.id, 'bank-ledger'),
    { amountRials: '1234', financialAccountId: historicalBank.id, bankLedgerId: 'bank-ledger' });
  assert.throws(() => bankReceiptPayload(options, '۱۰۰', 'cashbox', 'bank-ledger'), /حساب بانکی/);
  assert.throws(() => bankReceiptPayload(options, '۰', 'bank', 'bank-ledger'), /بیشتر از صفر/);
  const requiresExtraDetail = { ...context, accounts: [{ ...account, dimensionRules: [{ id: 'required' }] }] };
  assert.deepEqual(bankReceiptOptions(requiresExtraDetail, '2026-01-15', 'rule').ledgerAccounts, []);
  const staleContext = { ...context, accounts: [{ ...account, dimensionRules: undefined }] };
  assert.deepEqual(bankReceiptOptions(staleContext, '2026-01-15', 'rule').ledgerAccounts, []);
});

test('ثبت ترکیبی، نام پرداخت‌کننده و کسر تومان هر جزء را مستقل نگه می‌دارد', () => {
  const part = { ...newReceiptPart('a'), payerName: '  علی  ', amount: '۹۰۰٬۷۱۹٬۹۲۵٬۴۷۴٬۰۹۹٫۳', fee: '۰٫۱' };
  const draft = [part, { ...part, key: 'b', payerName: 'مریم', amount: '۱' }];
  const payload = receiptPartsPayload(draft);
  assert.deepEqual(payload.map(row => [row.payerName, row.amountRials, row.feeRials]),
    [['علی', '9007199254740993', '1'], ['مریم', '10', '1']]);
  assert.throws(() => receiptPartsPayload([{ ...part, amount: '۱٫۲۵' }]), /تومان/);
  assert.equal(receiptPartsPayload([{ ...part, amount: '۱', fee: '' }], true)[0].amountRials, '10');
});

test('ثبت مستقیم خزانه مبلغ تومانی را فقط در مرز ثبت به ریال تبدیل می‌کند', () => {
  const draft = { profileId: 'customer', amountTomans: '۱۲۳٫۴' };
  const expected = { profileId: 'customer', amountRials: '1234' };
  assert.deepEqual(treasuryTomanPayload(draft), expected);
  assert.deepEqual(treasuryTomanPayload(draft), expected);
  assert.throws(() => treasuryTomanPayload({ amountTomans: '۱٫۲۵' }), /تومان/);
});

test('افتتاحیهٔ بستانکار از مدرک ریالی بازیابی می‌شود و خالص امضادار همان مبلغ است', () => {
  const account = { openingSources: [{ id: 'existing', kind: 'CREDIT', amountRials: '1234' }] } as unknown as CustomerAccount;
  const line = { ...newOpeningLine('part'), kind: 'CREDIT' as const, amount: editableTomans('1234'),
    existingSourceIds: ['existing'], reference: 'صورت‌حساب' };
  assert.equal(openingLinesPayload([line], account, '-۱۲۳٫۴')[0].amountRials, '1234');
  assert.throws(() => openingLinesPayload([line], account, '-۱۲۳٫۳'), /جمع ریز/);
});

test('opening uses the verified residue only and preserves an unknown source for review', () => {
  const account = { openingSources: [{ id: 'receipt:r', kind: 'CREDIT', amountRials: '1234' }] } as unknown as CustomerAccount;
  const line = { ...newOpeningLine('part'), kind: 'CREDIT' as const, amount: '۱۲۳٫۴', reference: 'صورت حساب',
    contractId: 'c', existingSourceIds: ['receipt:r'], designate: true };
  assert.throws(() => openingLinesPayload([line], account, '-۱۲۳٫۴'), /مصرف/);
  const [verified] = openingLinesPayload([{ ...line, usageConfirmed: true }], account, '-۱۲۳٫۴');
  assert.equal(verified.amountRials, '1234');
  assert.equal(verified.designate, true);
  assert.equal(verified.usageConfirmed, true);
});
