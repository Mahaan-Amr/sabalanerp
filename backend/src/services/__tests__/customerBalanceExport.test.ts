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
test('contract export displays both balances and sums only the unsent open portion',()=>{
  const contract:BalanceRow={...row,kind:'contract',remaining:'400',totalOpen:'700',invoicedOpen:'300'};
  const book=XLSX.read(balanceWorkbook([contract],new Date()));
  const sheet=XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]],{header:1});
  assert.ok(sheet.some(line=>line.includes(700)));
  assert.equal(sheet.at(-1)?.at(-1),400);
  assert.match(balanceHtml([contract],new Date()),/مانده کل قرارداد/);
});
test('a stale or repeated selection never exports a different balance',()=>{
  const choice={customerId:'c',kind:'invoice',id:'1',remaining:'80'};
  assert.deepEqual(selectBalanceRows([choice],[row]),[row]);
  assert.throws(()=>selectBalanceRows([choice,choice],[row]));
  assert.throws(()=>selectBalanceRows([choice],[{...row,remaining:'50'}]));
  assert.throws(()=>selectBalanceRows([choice],[]));
});

test('pooled exports identify each origin and total only actual receipts in the receipt subtotal',()=>{
  const receipt:BalanceRow={...row,kind:'receipt',sourceKind:'RECEIPT',label:'نقدی',description:'دریافت مشتری'};
  const credit:BalanceRow={...receipt,id:'2',sourceKind:'DISCOUNT',label:'تخفیف مستقل',description:'توافق پاییز',remaining:'20'};
  const rows=[receipt,credit];
  const html=balanceHtml(rows,new Date());
  assert.match(html,/مبالغ باز تخصیص‌نیافته/);
  assert.match(html,/توافق پاییز/);
  const book=XLSX.read(balanceWorkbook(rows,new Date()));
  const sheet=XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]],{header:1});
  assert.equal(sheet.at(-2)?.at(-1),80);
  assert.equal(sheet.at(-1)?.at(-1),100);
});
