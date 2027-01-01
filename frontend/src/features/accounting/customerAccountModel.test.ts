import assert from 'node:assert/strict';
import test from 'node:test';
import { rialsInput } from './customerFinanceDraft';
import { customerFinanceChanged, allocatableChequeReceipts, refundableReceiptRials, type CustomerAccount, accountMoney, editableRials, normalizeAccountAmount } from './customerAccountModel';

test('customer money preserves currency, Persian input and integers beyond Number precision', () => {
  assert.equal(normalizeAccountAmount('−۱٬۲۳۴'), '-1234');
  assert.equal(normalizeAccountAmount('-۱٬۲۳۴'), '-1234');
  assert.equal(accountMoney('9007199254740993'), '۹٬۰۰۷٬۱۹۹٬۲۵۴٬۷۴۰٬۹۹۳ ریال');
  assert.equal(accountMoney('100.50', 'تومان'), '۱٬۰۰۵ ریال');
  assert.equal(accountMoney('9007199254740993.01', 'IRT'), '۹۰٬۰۷۱٬۹۹۲٬۵۴۷٬۴۰۹٬۹۳۰٫۱ ریال');
  assert.equal(accountMoney('100', undefined), 'نیازمند بررسی');
  assert.equal(accountMoney('100', 'USD'), 'نیازمند بررسی');
  assert.equal(accountMoney('0'), '۰ ریال');
  assert.equal(accountMoney('-0.5'), '−۰٫۵ ریال');
});

test('بازیابی مانده و پیش‌نمایش، ریال صحیح را دوباره تبدیل نمی‌کند', () => {
  assert.equal(accountMoney('1234'), '۱٬۲۳۴ ریال');
  assert.equal(accountMoney('123.4', 'IRT'), '۱٬۲۳۴ ریال');
  assert.equal(editableRials('1234'), '۱٬۲۳۴');
  for (const saved of ['1234', '-1234', '-1', '0', '9007199254740993']) {
    assert.equal(rialsInput(editableRials(saved), true), saved);
  }
  for (const invalid of ['', '-', '-۱', '۱٫۲', '۱٫۲۳', '۱e۳']) assert.throws(() => rialsInput(invalid), /ریال/);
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

test('financial refresh detects allocations even without changes in trips or net balance', () => {
  const before = { dispatchTrips: [], netBalanceRials:'1000000', advanceMovements:[] } as unknown as CustomerAccount;
  assert.equal(customerFinanceChanged(before, structuredClone(before)), false);
  for (const key of ['dispatchTrips','advanceMovements','receipts','openItems','treasuryChecks','contracts']) {
    assert.equal(customerFinanceChanged(before, {...before, [key]:[{ id:'new' }]}), true, key);
  }
});
