import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { balanceHtml, balanceWorkbook, selectBalanceRows } from '../customerBalanceExport';
import type { BalanceRow } from '../customerBalances';

const row:BalanceRow = {kind:'invoice',id:'1',customerId:'c',customerName:'الف <script>',label:'فاکتور ۱',original:'200',allocated:'120',remaining:'80',
  details:[{label:'قرارداد ۱',amount:'80'}]};
test('balance files separate informational shares, keep numeric totals, escape markup',()=>{
  const html=balanceHtml([row],new Date());
  assert.doesNotMatch(html,/<script>/);
  assert.match(html,/قرارداد ۱/);
  const book=XLSX.read(balanceWorkbook([row],new Date()));
  assert.equal(book.SheetNames.length,2);
  const sheet=XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]],{header:1});
  assert.equal(sheet.at(-1)?.at(-1),80);
});
test('a stale or repeated selection never exports a different balance',()=>{
  const choice={customerId:'c',kind:'invoice',id:'1',remaining:'80'};
  assert.deepEqual(selectBalanceRows([choice],[row]),[row]);
  assert.throws(()=>selectBalanceRows([choice,choice],[row]));
  assert.throws(()=>selectBalanceRows([choice],[{...row,remaining:'50'}]));
  assert.throws(()=>selectBalanceRows([choice],[]));
});
