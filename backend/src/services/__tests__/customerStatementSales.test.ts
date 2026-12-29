import assert from 'node:assert/strict';
import test from 'node:test';
import { hashAccountingEvidence } from '../accountingLedgerFoundation';
import { invoiceSourceHash, type InvoiceSource } from '../salesDispatchInvoice/source';
import { statementInvoiceMovements } from '../customerStatementSales';

const movement = { id:'item', label:'فروش', kind:'SALE', contractId:'contract', invoiceId:'posted',
  debit:'1001', credit:'0', voucherId:'voucher', unpaidRials:'400' };
const line = { key:'a', productRowId:'stone', quantity:'2', unit:'متر مربع', grossAmount:'100',
  netAmount:'90', discountAmount:'10', label:'مرمر', details:[], contractNumber:'duplicate' };
const source = { currency:'IRT', grossAmount:'150.1', netAmount:'140.1', discountAmount:'10', lines:[
  line, {...line,key:'b',label:'other contract',grossAmount:'40',discountAmount:'0',netAmount:'40'},
  {...line,key:'c',label:'تراورتن',grossAmount:'10.1',discountAmount:'0',netAmount:'10.1'},
], drivers:[{name:'driver privacy'}] };
const printRow = (category:string, total:string) => ({category,description:category,total,rate:total+' / متر مربع',length:'2',width:'1',squareMeasurement:'2'});
const print = {contractedGross:{a:'100'},rows:{a:[printRow('مرمر','70'),printRow('برش','10'),
  printRow('ابزار','15'),printRow('خدمات','5')]}};
const invoice = {frozenPrint:print,id:'posted', contractId:'contract',ledgerVoucherId:'voucher', dispatchInvoice:{id:'trip',
  sourceHash:invoiceSourceHash(source as unknown as InvoiceSource), snapshot:{...source,print,issuedAt:'2026-01-01'}}};
const payload = {contractId:'contract', dispatch:{invoiceId:'trip'},assessedLines:[
  {id:'a',productRowId:'stone',netRials:'850',taxRials:'50'},
  {id:'c',productRowId:'stone',netRials:'101',taxRials:'0'}]};
const voucher = {id:'voucher',sourceType:'CONTROL_TRANSFER',sourceHash:hashAccountingEvidence(payload),sourcePayload:payload};

test('a mixed-contract invoice itemizes only this posting, including tax and each line discount once', () => {
  const rows = statementInvoiceMovements([movement],[invoice],[voucher],'customer');
  assert.deepEqual(rows.map(row=>[row.component,row.debit,row.credit]),[
    ['سنگ','731','0'],['برش','90','0'],['ابزار','135','0'],['سایر خدمات','45','0']]);
  assert.equal(rows[0].id,'item');
  assert.equal(new Set(rows.map(row=>row.id)).size,4);
  assert.deepEqual(rows.filter(row=>row.unpaidRials).map(row=>row.unpaidRials),['400']);
  assert.equal(rows.filter(row=>row.details).length,1);
  assert.equal(rows[0].details?.[0].rateRials,'700');
  assert.equal(rows[0].details?.[0].area,'2');
  assert.doesNotMatch(JSON.stringify(rows),/driver privacy|other contract/);
  assert.match(JSON.stringify(rows[0].details),/تخفیف/);
});

test('unhashed print rows cannot change the sale split or add a service',()=>{
  const snapshot={...invoice.dispatchInvoice.snapshot,print:{...print,rows:{a:[printRow('مرمر','1'),printRow('برش','99')]}}};
  const changed={...invoice,dispatchInvoice:{...invoice.dispatchInvoice,snapshot}};
  assert.deepEqual(statementInvoiceMovements([movement],[changed],[voucher],'customer').map(row=>row.debit),['731','90','135','45']);
  assert.deepEqual(statementInvoiceMovements([movement],[{...changed,frozenPrint:undefined}],[voucher],'customer'),[movement]);
});

test('missing or inconsistent evidence retains the posted amount and never prices unverified services', () => {
  const dispatch = invoice.dispatchInvoice;
  for (const broken of [null,{...dispatch,snapshot:null},{...dispatch,sourceHash:'bad'}]) {
    const rows = statementInvoiceMovements([movement],[{...invoice,dispatchInvoice:broken}],[voucher],'customer');
    assert.deepEqual(rows,[movement]);
  }
  for (const changed of [{...movement,debit:'1010'},{...movement,contractId:'other'},{...movement,kind:'RETURN'}])
    assert.deepEqual(statementInvoiceMovements([changed],[invoice],[voucher],'customer'),[changed]);
  const legacy = {...dispatch,snapshot:{...dispatch.snapshot,print:{...print,contractedGross:{a:'130'}}}};
  const rows = statementInvoiceMovements([movement],[{...invoice,frozenPrint:legacy.snapshot.print,dispatchInvoice:legacy}],[voucher],'customer');
  assert.equal(rows.length,1);
  assert.equal(rows[0].debit,'1001');
  assert.equal(rows[0].component,undefined);
  assert.ok(rows[0].details?.some(row=>row.label === 'برش'));
});

test('rates retain fractional rials and percentages without inventing currency',()=>{
  const frozenPrint={...print,rows:{a:print.rows.a.map((row,i)=>({...row,rate:i?'12.75%':'1.2345 / متر مربع'}))}};
  const [sale]=statementInvoiceMovements([movement],[{...invoice,frozenPrint}],[voucher],'customer');
  assert.equal(sale.details?.[0].rateRials,'12.345');
  assert.equal(sale.details?.[1].rateText,'۱۲٫۷۵٪');
  assert.equal(sale.details?.[1].rateRials,undefined);
});

test('return quantities and rates come from that posted return, without seller or original dispatch details', () => {
  const returned = {...movement,kind:'RETURN',debit:'0',credit:'800',unpaidRials:null};
  const sourcePayload = {group:{amountRials:'800',contractId:'contract',profileId:'customer',
    rows:[{itemId:'marble',unit:'m2',quantity:'2',netRateRials:'400.125',sellerConsultation:'private'}]}};
  const evidence = {...voucher,sourceType:'PROJECT_RETURN',sourcePayload,sourceHash:hashAccountingEvidence(sourcePayload)};
  const [row] = statementInvoiceMovements([returned],[invoice],[evidence],'customer',new Map([['marble','مرمر']]));
  assert.equal(row.details?.[0].label,'مرمر');
  assert.equal(row.details?.[0].rateRials,'400.125');
  assert.match(row.details?.[0].note ?? '',/2/);
  assert.doesNotMatch(JSON.stringify(row),/private/);
  assert.deepEqual(statementInvoiceMovements([returned],[invoice],[evidence],'other'),[returned]);
});

test('one historical aggregate does not hide a different line’s verified charges', () => {
  const snapshot = {...invoice.dispatchInvoice.snapshot,print:{...print,rows:{...print.rows,
    c:[printRow('محصول','10.1'),printRow('برش','')]}}};
  const rows = statementInvoiceMovements([movement],[{...invoice,frozenPrint:snapshot.print,dispatchInvoice:{...invoice.dispatchInvoice,snapshot}}],[voucher],'customer');
  assert.deepEqual(rows.map(row=>row.debit),['630','90','135','45','101']);
  assert.equal(rows[4].component,'کالا و خدمات');
  assert.equal(rows[0].details?.find(item=>item.label==='تخفیف فاکتور')?.note,'پیش از تخفیف 1101 ریال، تخفیف لحاظ‌شده 100 ریال');
});
