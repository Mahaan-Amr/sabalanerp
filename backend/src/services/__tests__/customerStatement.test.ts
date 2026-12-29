import assert from 'node:assert/strict';
import test from 'node:test';
import { customerStatement, statementPeriodEnd } from '../customerStatement';

const range = { from: new Date('2026-10-02'), asOf: new Date('2026-10-03T23:59:59.999Z') };
test('period outstanding amounts stop at through and never project beyond asOf', () => {
  assert.equal(statementPeriodEnd({...range,through:range.from}),range.from);
  assert.equal(statementPeriodEnd({...range,through:new Date('2026-10-04')}),range.asOf);
  assert.equal(statementPeriodEnd(range),range.asOf);
});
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
  assert.ok(html.includes('<td class="amount" dir="ltr">' + '۲' + '</td>'));
  const book = XLSX.read(statementWorkbook(report));
  const rows = XLSX.utils.sheet_to_json<Record<string, string>>(book.Sheets[book.SheetNames[0]]);
  assert.deepEqual(rows.map(row => row['مانده']), ['۹٬۰۰۷٬۱۹۹٬۲۵۴٬۷۴۰٬۹۹۳','۲', '۱','۱']);
  assert.equal(rows[1]['پروژه'], "'=ABC");
  assert.equal(rows[1]['رسید'], 'R-9');
  assert.equal(rows[1]['چک'], 'CH-7');
  assert.equal(XLSX.utils.sheet_to_json<Record<string, string>>(book.Sheets[book.SheetNames[1]])[0]['مانده پایان دوره'], '۱');
});

test('workbook preserves exact rials beyond safe integer precision', () => {
  const at = movements[1].at;
  const amountRials = '9007199254740995';
  const label = 'مجموع دریافت‌ها';
  const report = customerStatement('مشتری', [movements[1]], range, {
    at, ledgerClosing: null, measures: [{ key: 'receipts', label, amountRials,
      rows: [{ id: 'receipt', at, label: 'واریز بانکی', amountRials }] }],
  });
  const book = XLSX.read(statementWorkbook(report));
  for (const sheet of ['شاخص‌ها', 'گردش شاخص‌ها']) {
    const [row] = XLSX.utils.sheet_to_json<Record<string, string>>(book.Sheets[sheet]);
    assert.equal(row['ریال'], '9007199254740995');
    assert.equal(row['تومان'], undefined);
  }
  const [,entry] = XLSX.utils.sheet_to_json<Record<string, string>>(book.Sheets['گردش حساب']);
  assert.equal(entry['بستانکار'], '۹٬۰۰۷٬۱۹۹٬۲۵۴٬۷۴۰٬۹۹۵');
});

test('allocation and its reversal leave no statement rows or gross sums', () => {
  const report = customerStatement('مشتری', [
    { ...movements[1], debit:'90', credit:'90' },
    { ...movements[1], id:'reverse', debit:'90', credit:'90' },
    movements[2],
  ], range);
  assert.deepEqual(report.rows.map(row => row.id), ['2']);
  assert.deepEqual([report.debit, report.credit, report.closing], ['1','0','1']);
});

test('filter and export the same unpaid invoice without rewriting historical balances', () => {
  const sale = {...movements[2], kind:'SALE', contract:'A-40', dispatchNumber:'123', unpaidRials:'1'};
  const data = [...movements.slice(0,2), sale, {...sale,id:'returned',kind:'RETURN',debit:'0',credit:'3',unpaidRials:null}];
  const report = customerStatement('مشتری', data, {...range,kind:'UNPAID', search:'۱۲۳'});
  assert.deepEqual(report.rows.map(row => row.balance), ['-1']);
  assert.deepEqual([report.debit,report.credit,report.closing],['1','0','-4']);
  assert.deepEqual(customerStatement('',data,{...range,kind:'RETURN',search:'a-۴۰'}).rows.map(row=>row.id), ['returned']);
  const book = XLSX.read(statementWorkbook(report));
  const rows = XLSX.utils.sheet_to_json<Record<string,string>>(book.Sheets[book.SheetNames[0]]);
  assert.deepEqual(rows.map(row=>row['فاکتور خروج']),['','123','']);
  assert.equal(rows[1]['تسویه‌نشده'],'۱');
  assert.ok(statementHtml(report).includes('۱'));
});

import { statementInvoiceLinks } from '../customerStatement';

test('sales, posted credits and their corrections retain the original dispatch link', () => {
  const links = statementInvoiceLinks([
    {id:'sale',referenceInvoiceId:null,dispatchInvoice:{number:88n},number:'S1'},
    {id:'credit',referenceInvoiceId:'sale',dispatchInvoice:null,number:'R2'},
  ], [
    {id:'a',invoiceId:'sale',sourceKind:'SALE'},
    {id:'b',invoiceId:'credit',sourceKind:'SALE'},
    {id:'c',invoiceId:null,sourceKind:'PROJECT_RETURN_REVERSAL'},
    {id:'d',invoiceId:null,sourceKind:'DISPATCH_CORRECTION',correctionInvoiceId:'sale'},
    {id:'e',invoiceId:null,sourceKind:'SETTLEMENT_DISCOUNT',discountInvoiceId:'sale'},
    {id:'f',invoiceId:null,sourceKind:'SETTLEMENT_DISCOUNT_REVERSAL',discountInvoiceId:'sale'},
  ], [{creditItemId:'b',lines:[{openItemId:'c'}]}]);
  assert.deepEqual(links.get('a')?.relatedItemIds,['b','c','d','e','f']);
  assert.deepEqual([...links.values()].map(link=>[link.kind,link.invoiceId,link.dispatchNumber]),[
    ['SALE','sale','88'],['RETURN','sale','88'],['CORRECTION','sale','88'],['CORRECTION','sale','88'],
    ['DISCOUNT','sale','88'],['DISCOUNT','sale','88'],
  ]);
});

test('statement counts only financial effects including separate discounts, cheques and returns', () => {
  const events = [
    ['قرارداد',0,0],['فروش خالص',1000,0],['دریافت وجه',0,200],['دریافت چک',0,300],
    ['تخصیص',200,200],['تخفیف مستقل',0,50],['برگشت فروش',0,100],['عدم پرداخت چک',300,0],
  ] as const;
  const report=customerStatement('مشتری',events.map(([label,d,c],index)=>({
    ...movements[1],id:String(index),label,debit:String(d),credit:String(c),
  })),range);
  assert.deepEqual(report.rows.map(row=>row.balance),['1000','800','500','450','350','650']);
  assert.deepEqual([report.debit,report.credit,report.closing],['1300','650','650']);
});
test('standalone discounts and their compensating vouchers are discounts without a sale link', () => {
  const links = statementInvoiceLinks([], [
    {id:'grant',invoiceId:null,sourceKind:'DISCOUNT',ledgerVoucherId:'grant-voucher'},
    {id:'reverse',invoiceId:null,sourceKind:'REVERSE_DISCOUNT'},
  ], [{creditItemId:'grant',lines:[{openItemId:'reverse'}]}],new Map([['grant-voucher','784']]));
  assert.equal(links.get('reverse')?.originalDiscount,'سند تخفیف 784');
  assert.deepEqual([...links.values()].map(row => [row.kind,row.invoiceId]), [['DISCOUNT',null],['DISCOUNT',null]]);
});

test('generated trip and voucher references are replaced with the dispatch number in customer documents',()=>{
  const row={...movements[2],label:'فروش · TRIP-88-1',voucher:'ACC-2026-94b61e09-39d5-4eaf-9319-25089f729487',dispatchNumber:'88'};
  const data=customerStatement('',[row],range);
  const book=XLSX.read(statementWorkbook(data));
  for (const text of [statementHtml(data),XLSX.utils.sheet_to_csv(book.Sheets[book.SheetNames[0]])]) {
    assert.doesNotMatch(text,/TRIP-|ACC-/);
    assert.match(text,/88|۸۸/);
  }
});

test('component searches isolate charges and a product match keeps every charge of the sale',()=>{
  const sale={...movements[2],kind:'SALE',component:'سنگ',details:[{label:'مرمر'},{label:'برش'}]};
  const rows=[sale,{...sale,id:sale.id+':sale:1',component:'برش',details:undefined}];
  const cut=customerStatement('',rows,{...range,search:'برش'});
  assert.deepEqual([cut.debit,cut.closing,cut.rows[0].balance],['1','2','2']);
  assert.equal(customerStatement('',rows,{...range,search:'مرمر'}).debit,'2');
});

test('filtered component details do not change balances or sum twice and exports stay in rials',()=>{
  const row={...movements[2],contractId:'contract',project:'قمشه',voucher:'4',component:'فروش سنگ',details:[{label:'مرمریت',area:'2',rateRials:'500.025'}],debit:'1000',credit:'0'};
  const data=customerStatement('مشتری',[row,{...row,id:'other',contractId:'other'}],{...range,contracts:'contract',direction:'debit',search:'مرمریت',detailed:true});
  assert.equal(data.debit,'1000');
  assert.equal(data.closing,'2000');
  assert.match(statementHtml(data),/۵۰۰٫۰۲۵/);
  const book=XLSX.read(statementWorkbook(data));
  assert.equal(book.SheetNames[0],'ریزگردش حساب');
  assert.match(XLSX.utils.sheet_to_csv(book.Sheets[book.SheetNames[0]]),/مرمریت/);
});
