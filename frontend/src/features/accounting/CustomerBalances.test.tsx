import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import assert from 'node:assert/strict';
import { BalanceResults, CustomerBalances, readBalances, type BalanceRow } from './CustomerBalances';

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
    { ...invoice, details: [{ label: 'وصول بانکی', amount: '1' }] },
    { ...invoice, id: 'two', remaining: '2' },
    { ...invoice, kind: 'advance' as const, label: 'پیش‌دریافت اول' },
  ] };
  const props = { report, customerId: 'p', onNavigate: () => {}, asOf: '', kind: 'invoice' as const };
  const viewer = renderToStaticMarkup(<BalanceResults {...props} canExport={false} />);
  assert.match(viewer, /۹٬۰۰۷٬۱۹۹٬۲۵۴٬۷۴۰٬۹۹۵ ریال/);
  assert.match(viewer, /وصول بانکی/);
  assert.doesNotMatch(viewer, /پیش‌دریافت اول|ثبت دریافت|ثبت تخفیف|پی‌دی‌اف/);
  const editor = renderToStaticMarkup(<BalanceResults {...props} canEdit canManage />);
  assert.match(editor, /ثبت دریافت/);
  assert.match(editor, /ثبت تخفیف/);
  assert.match(editor, /پی‌دی‌اف/);
  const past = renderToStaticMarkup(<BalanceResults {...props} canEdit canManage asOf="2026-10-19" />);
  assert.doesNotMatch(past, /ثبت دریافت|ثبت تخفیف/);
});

test('global report has a customer filter, Tehran cutoff, refresh and balance group', () => {
  const html = renderToStaticMarkup(<CustomerBalances />);
  for (const label of ['جستجوی مشتری', 'پایان روز تهران', 'به‌روزرسانی', 'دریافت‌های آزاد', 'پیش‌دریافت‌های اختصاصی']) {
    assert.ok(html.includes(label), label);
  }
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
  assert.equal(html.match(/تخصیص دریافت/g)?.length, 1);
  assert.match(html, /مشاهده سند/);
  assert.doesNotMatch(html, /ثبت تخفیف|پی‌دی‌اف/);
});

test('free receipts preserve their category link and gate refunds on permission and refundable amount', () => {
  const receipt = { ...invoice, kind: 'receipt' as const, customerId: 'customer:one', refundable: '0' };
  const props = { report: { canExport: false, issues: [], rows: [receipt] }, kind: 'receipt' as const, asOf: '' };
  assert.match(renderToStaticMarkup(<BalanceResults {...props} />), /customer%3Aone\?view=balances&amp;kind=receipt/);
  const local = { ...props, customerId: receipt.customerId, onNavigate: () => {} };
  assert.doesNotMatch(renderToStaticMarkup(<BalanceResults {...local} canRefund />), />استرداد</);
  receipt.refundable = '5';
  assert.doesNotMatch(renderToStaticMarkup(<BalanceResults {...local} />), />استرداد</);
  assert.match(renderToStaticMarkup(<BalanceResults {...local} canRefund />), />استرداد</);
});
