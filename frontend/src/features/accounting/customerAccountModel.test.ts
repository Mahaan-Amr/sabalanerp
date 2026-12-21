import assert from 'node:assert/strict';
import test from 'node:test';
import { rialsInput } from './customerFinanceDraft';
import { allocatableChequeReceipts, refundableReceiptRials, type CustomerAccount, accountMoney, editableTomans, normalizeAccountAmount } from './customerAccountModel';

test('customer money preserves currency, Persian input and integers beyond Number precision', () => {
  assert.equal(normalizeAccountAmount('−۱٬۲۳۴'), '-1234');
  assert.equal(normalizeAccountAmount('-۱٬۲۳۴'), '-1234');
  assert.equal(accountMoney('9007199254740993'), '۹۰۰٬۷۱۹٬۹۲۵٬۴۷۴٬۰۹۹٫۳ تومان');
  assert.equal(accountMoney('100.50', 'تومان'), '۱۰۰٫۵ تومان');
  assert.equal(accountMoney('0'), '۰ تومان');
  assert.equal(accountMoney('-0.5'), '−۰٫۰۵ تومان');
});

test('بازیابی مانده و پیش‌نمایش، ریال صحیح را دوباره تبدیل نمی‌کند', () => {
  assert.equal(accountMoney('1234'), '۱۲۳٫۴ تومان');
  assert.equal(accountMoney('123.4', 'IRT'), '۱۲۳٫۴ تومان');
  assert.equal(editableTomans('1234'), '۱۲۳٫۴');
  for (const saved of ['1234', '-1234', '-1', '0', '9007199254740993']) {
    assert.equal(rialsInput(editableTomans(saved), true), saved);
  }
  for (const invalid of ['', '-', '-۱', '۱٫۲۳', '۱e۳']) assert.throws(() => rialsInput(invalid), /تومان/);
});

test('چک رزروشده دوباره تخصیص پیدا نمی‌کند و استرداد از وجه آزاد و پشتوانه فراتر نمی‌رود', () => {
  const account = { treasuryChecks: [{ id: 'check', status: 'CLEARED' }],
    receipts: [{ id: 'one', checkInstrumentId: 'check', componentKind: 'CHECK', postedVoucherId: 'voucher',
      remainingRials: '1234', freeRials: '0', refundableRials: '400' }] } as unknown as CustomerAccount;
  assert.deepEqual(allocatableChequeReceipts(account), []);
  const receipt = account.receipts[0];
  assert.equal(refundableReceiptRials(receipt), '0');
  assert.equal(refundableReceiptRials({ ...receipt, freeRials: '500' }), '400');
  assert.equal(refundableReceiptRials({ ...receipt, freeRials: '1' }), '1');
});
