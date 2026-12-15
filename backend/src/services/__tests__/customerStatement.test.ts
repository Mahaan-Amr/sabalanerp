import assert from 'node:assert/strict';
import test from 'node:test';
import { customerStatement } from '../customerStatement';

const range = { from: new Date('2026-10-02'), asOf: new Date('2026-10-03T23:59:59.999Z') };
const movements = [
  ['2026-10-01', '9007199254740993', '0'],
  ['2026-10-02', '0', '9007199254740995'],
  ['2026-10-03T23:59:59.999Z', '1', '0'],
  ['2026-10-04', '0', '30'],
].map(([at, debit, credit], i) => ({ id: String(i), at: new Date(at).toISOString(), debit, credit,
  label: 'دریافت', contract: '', project: '', cheque: '', receipt: '', voucher: '', voucherId: null, contractId: null, receiptVoucherId: null }));

test('statement carries prior movements, includes both endpoints and keeps exact signed rial balances', () => {
  const report = customerStatement('مشتری', movements, range);
  assert.equal(report.opening, '9007199254740993');
  assert.equal(report.debit, '1');
  assert.equal(report.credit, '9007199254740995');
  assert.deepEqual(report.rows.map(row => row.balance), ['-2', '-1']);
  assert.equal(report.closing, '-1');
  assert.throws(() => customerStatement('', movements, { from: range.asOf, asOf: range.from }), /بازه/);
});

import * as XLSX from 'xlsx';
import { statementHtml, statementWorkbook } from '../customerStatement';

test('print and workbook identify customer, contract, linked receipt and cheque and agree on closing', () => {
  const report = customerStatement('<نام>', movements.map(row => ({ ...row, project: '=ABC', contract: 'C-8', receipt: 'R-9', cheque: 'CH-7' })), range);
  const html = statementHtml(report);
  for (const text of ['&lt;نام&gt;', 'C-8', 'R-9', 'CH-7', 'مانده پایان دوره', 'بستانکار']) assert.ok(html.includes(text));
  assert.ok(html.includes('رسید <bdi dir="auto">R-9</bdi>'));
  assert.ok(html.includes('<td class="amount" dir="ltr">' + (-2n).toLocaleString('fa-IR') + '</td>'));
  const book = XLSX.read(statementWorkbook(report));
  const rows = XLSX.utils.sheet_to_json<Record<string, string>>(book.Sheets[book.SheetNames[0]]);
  assert.deepEqual(rows.map(row => row['مانده']), ['-2', '-1']);
  assert.equal(rows[0]['پروژه'], "'=ABC");
  assert.equal(rows[0]['رسید'], 'R-9');
  assert.equal(rows[0]['چک'], 'CH-7');
  assert.equal(XLSX.utils.sheet_to_json<Record<string, string>>(book.Sheets[book.SheetNames[1]])[0]['مانده پایان دوره'], '-1');
});
