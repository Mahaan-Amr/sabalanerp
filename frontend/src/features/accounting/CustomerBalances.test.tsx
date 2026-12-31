import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import assert from 'node:assert/strict';
import { BalanceResults, CustomerBalances, balanceSourceKey, readBalances, type BalanceRow } from './CustomerBalances';

const invoice: BalanceRow = {
  customerId: 'p', customerName: 'مشتری', kind: 'invoice', invoiceId: 'inv', id: 'one', label: 'صورتحساب یک',
  original: '9007199254740994', remaining: '9007199254740993', allocated: '1', details: [],
};

test('a historical report gathers every customer page and fails closed on a later error', async () => {
  const calls: number[] = [];
  const report = await readBalances(async page => {
    calls.push(page);
    return { page, totalPages: 2, rows: [{ ...invoice, id: String(page) }], issues: ['مغایرت'], canExport: page === 1 };
  });
  assert.deepEqual(calls, [1, 2]);
  assert.equal(report.rows.length, 2);
  assert.deepEqual(report.issues, ['مغایرت']);
  assert.equal(report.canExport, false);
  await assert.rejects(readBalances(async page => {
    if (page === 2) throw new Error('incomplete');
    return { page, totalPages: 2, rows: [invoice], issues: [], canExport: true };
  }), /incomplete/);
});

test('invoice view shows exact rials, evidence and only authorized current actions', () => {
  const report = { canExport: true, issues: [], rows: [
    { ...invoice, corrected: '45', returned: '35', details: [{ label: 'وصول بانکی', amount: '1' }] },
    { ...invoice, id: 'two', remaining: '2' },
    { ...invoice, kind: 'contract' as const, label: 'پیش‌دریافت اول' },
  ] };
  const props = { report, customerId: 'p', onNavigate: () => {}, asOf: '', kind: 'invoice' as const };
  const viewer = renderToStaticMarkup(<BalanceResults {...props} canExport={false} />);
  assert.match(viewer, /۹٬۰۰۷٬۱۹۹٬۲۵۴٬۷۴۰٬۹۹۵ ریال/);
  assert.match(viewer, /وصول بانکی/);
  assert.doesNotMatch(viewer, /برگشت|اثر اصلاحات|پیش‌دریافت اول|ثبت دریافت|ثبت تخفیف|پی‌دی‌اف/);
  const editor = renderToStaticMarkup(<BalanceResults {...props} canEdit canManage />);
  assert.match(editor, /ثبت دریافت/);
  assert.match(editor, /ثبت تخفیف/);
  assert.match(editor, /پی‌دی‌اف/);
  const past = renderToStaticMarkup(<BalanceResults {...props} canEdit canManage asOf="2026-10-19" />);
  assert.doesNotMatch(past, /ثبت دریافت|ثبت تخفیف/);
});

test('global report has a customer filter, Tehran cutoff, refresh and balance group', () => {
  const html = renderToStaticMarkup(<CustomerBalances />);
  for (const label of ['جستجوی مشتری', 'پایان روز تهران', 'به‌روزرسانی', 'فاکتورهای تسویه‌نشده', 'قراردادهای تسویه‌نشده', 'مبالغ باز تخصیص‌نیافته']) {
    assert.ok(html.includes(label), label);
  }
  assert.doesNotMatch(html, /پیش‌دریافت‌های اختصاصی|سایر بدهی‌های باز/);
  assert.doesNotMatch(renderToStaticMarkup(<CustomerBalances customerId="p" />), /جستجوی مشتری/);
});

test('a shared invoice offers one action per open posting and authorized voucher evidence', () => {
  const report = { canExport: false, issues: [], rows: [{ ...invoice, details: [
    { label: 'وصول', invoiceId: 'a', voucherId: 'v' },
    { label: 'مانده', invoiceId: 'a', amount: '0' },
    { label: 'مانده', invoiceId: 'b', amount: '50', openShare: true },
    { label: 'اصلاح', invoiceId: 'b', amount: '1', openShare: true },
  ] }] };
  const html = renderToStaticMarkup(<BalanceResults report={report} kind="invoice" asOf="" customerId="p"
    canEdit onNavigate={() => {}} onEvidence={() => {}} />);
  assert.equal(html.match(/تخصیص به فاکتور/g)?.length, 1);
  assert.match(html, /مشاهده سند/);
  assert.doesNotMatch(html, /ثبت تخفیف|پی‌دی‌اف/);
});

test('free receipts preserve their category link and gate refunds on permission and refundable amount', () => {
  const receipt = { ...invoice, kind: 'receipt' as const, sourceKind: 'RECEIPT' as const, customerId: 'customer:one', refundable: '0' };
  const props = { report: { canExport: false, issues: [], rows: [receipt] }, kind: 'receipt' as const, asOf: '' };
  assert.match(renderToStaticMarkup(<BalanceResults {...props} />), /customer%3Aone\?view=balances&amp;kind=receipt/);
  const local = { ...props, customerId: receipt.customerId, onNavigate: () => {} };
  assert.doesNotMatch(renderToStaticMarkup(<BalanceResults {...local} canRefund />), />استرداد</);
  receipt.refundable = '5';
  assert.doesNotMatch(renderToStaticMarkup(<BalanceResults {...local} />), />استرداد</);
  assert.match(renderToStaticMarkup(<BalanceResults {...local} canRefund />), />استرداد</);
});

test('contract drilldown separates invoiced and uninvoiced settlement without adding invoice debt twice', () => {
  const contract: BalanceRow = {
    ...invoice, kind: 'contract', original: '1000', remaining: '400', invoicedPaid: '200', invoicedOpen: '300',
    uninvoicedPaid: '100', uninvoicedOpen: '400',
  };
  const html = renderToStaticMarkup(<BalanceResults report={{ canExport: false, issues: [], rows: [contract] }}
    kind="contract" asOf="" />);
  for (const label of ['فاکتورشده و تسویه‌شده', 'فاکتورشده و تسویه‌نشده', 'فاکتورنشده و تسویه‌شده', 'فاکتورنشده و تسویه‌نشده',
    '۲۰۰ ریال', '۳۰۰ ریال', '۱۰۰ ریال', '۴۰۰ ریال']) assert.ok(html.includes(label), label);
  assert.match(html, /مانده کل قرارداد/);
  assert.match(html, /مانده ارسال‌نشده/);
  assert.match(html, /۷۰۰ ریال/);
  assert.equal(html.match(/<td[^>]*><button/g)?.length,4);
  assert.match(html, /جمع مانده[^]*?۴۰۰ ریال/);
});

test('a zero ledger with open invoices and free credit prompts manual allocation for the same customer', () => {
  const credit: BalanceRow = { ...invoice, kind: 'receipt', sourceKind: 'PROJECT_RETURN', id: 'credit', remaining: '50' };
  const display = (rows: BalanceRow[], netBalanceRials = '0', canEdit = true, asOf = '') =>
    renderToStaticMarkup(<BalanceResults report={{ canExport: false, issues: [], rows }} customerId="p"
      kind="invoice" asOf={asOf} netBalanceRials={netBalanceRials} canEdit={canEdit} onReviewAllocation={() => {}} />);
  const rows = [invoice, credit];
  assert.match(display(rows), /ماندهٔ گردش حساب صفر است/);
  assert.match(display(rows), /بررسی تخصیص/);
  assert.doesNotMatch(display(rows, '0', false), /بررسی تخصیص/);
  for (const html of [display([invoice]), display([credit]), display(rows, '1'), display(rows, '0', true, '2026-10-19'),
    display([invoice, { ...credit, customerId: 'other' }])]) assert.doesNotMatch(html, /ماندهٔ گردش حساب صفر است/);
});

test('free amounts show source descriptions and count only receipts as receipts', () => {
  const receipt: BalanceRow = { ...invoice, kind: 'receipt', sourceKind: 'RECEIPT', remaining: '150', refundable: '5' };
  const discount: BalanceRow = { ...receipt, sourceKind: 'DISCOUNT', id: 'grant', label: 'تخفیف مشتری',
    description: 'تخفیف خرید پاییز', remaining: '30' };
  const html = renderToStaticMarkup(<BalanceResults report={{ canExport: false, issues: [], rows: [receipt, discount] }}
    kind="receipt" asOf="" customerId="p" canEdit canRefund onNavigate={() => {}} />);
  for (const label of ['تخفیف مشتری', 'تخفیف خرید پاییز', 'جمع دریافت‌های آزاد', '۱۵۰ ریال', '۱۸۰ ریال',
    'تخصیص اعتبار', 'فقط برای فاکتور فروش همین مشتری']) assert.ok(html.includes(label), label);
  const restricted = renderToStaticMarkup(<BalanceResults report={{ canExport: false, issues: [],
    rows: [{ ...discount, description: 'فقط برای فاکتورهای فروش همین مشتری · پاییز' }] }} kind="receipt" asOf="" />);
  assert.equal(restricted.match(/فقط برای فاکتور/g)?.length, 1);
  assert.equal(html.match(/>استرداد</g)?.length, 1);
  assert.equal(html.match(/قابل استرداد/g)?.length, 1);
});

test('a refundable project return uses its credit identity for refund and allocation', () => {
  const credit: BalanceRow = { ...invoice, kind: 'receipt', sourceKind: 'PROJECT_RETURN', id: 'return', refundable: '5' };
  const display = (row: BalanceRow) => renderToStaticMarkup(<BalanceResults report={{ canExport: false, issues: [], rows: [row] }}
    kind="receipt" asOf="" customerId="p" canEdit canRefund onNavigate={() => {}} />);
  assert.match(display(credit), />استرداد</);
  assert.doesNotMatch(display({ ...credit, refundable: '0' }), />استرداد</);
  assert.equal(balanceSourceKey(credit), 'credit:return');
  assert.equal(balanceSourceKey({ ...credit, sourceKind: 'RECEIPT' }), 'receipt:return');
  assert.equal(balanceSourceKey(invoice), undefined);
});

test('combined open balance includes only invoice and contract, separate from free amounts', () => {
  const rows: BalanceRow[] = [{ ...invoice, remaining: '300' }, { ...invoice, kind: 'contract', remaining: '400' },
    { ...invoice, kind: 'receipt', remaining: '150', sourceKind: 'RECEIPT' }];
  const html = renderToStaticMarkup(<BalanceResults report={{ canExport: false, issues: [], rows }}
    kind="invoice" asOf="" customerId="p" />);
  assert.match(html, /جمع ماندهٔ فاکتورها و قراردادها/);
  assert.match(html, /۷۰۰ ریال/);
  assert.doesNotMatch(html, /۸۵۰ ریال/);
});
