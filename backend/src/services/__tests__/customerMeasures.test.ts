import assert from 'node:assert/strict';
import test from 'node:test';
import { customerMeasures } from '../customerMeasures';

const at = new Date('2026-10-10');
const receipts = [1234n,3766n].map((amountRials,i) => ({
  id: 'component-'+i, receiptGroupId:'mixed', componentKind:i?'BANK':'CASH', occurredAt:at,
  amountRials, effectiveAmountRials:amountRials, freeRials:i?500n:0n,
}));
const movement = { receiptId:'component-1',contractId:'contract',occurredAt:at,reason:'تخصیص',deltaRials:0n,
  reservedDeltaRials:800n,invoiceId:'dispatch',originId:'origin',id:'reservation' };
test('mixed receipt, reservation, release and control balance remain independent',()=>{
  const changes = [{...movement,id:'origin',originId:null,invoiceId:null,deltaRials:2000n,reservedDeltaRials:0n},movement];
  const read = () => customerMeasures({receipts,activityItems:[],advanceMovements:changes},[],[],
    [{id:'v',at,label:'سند',amountRials:-500n}],at);
  const rows=read();
  assert.equal(rows.length,11);
  const values=Object.fromEntries(rows.map(row=>[row.key,row.amountRials]));
  assert.equal(values.receipts,'5000');
  assert.equal(values.free,'500');
  assert.equal(values.reserved,'800');
  assert.equal(values.designated,'2000');
  assert.equal(values.net,'-500');
  assert.deepEqual(rows.find(row=>row.key==='receipts')?.rows.map(row=>row.groupId),['mixed','mixed']);
  assert.equal(rows.find(row=>row.key==='reserved')?.rows[0].invoiceId,'dispatch');
  changes.push({...movement,id:'release',reservedDeltaRials:-800n});
  assert.equal(read().find(row=>row.key==='reserved')?.amountRials,'0');
  assert.equal(read().find(row=>row.key==='receipts')?.amountRials,'5000');
});

test('replacement and dishonour do not duplicate receipt value or reopen invoice debt',()=>{
  const check={id:'check',direction:'RECEIVABLE',serialNumber:'123',dueAt:at,status:'RECEIVED',
    amountRials:5000n,clearedRials:500n,unpaidRials:2000n,replacedRials:1000n};
  const item={id:'invoice',kind:'RECEIVABLE',invoiceId:'sale',invoiceNumber:'sale',ledgerVoucherId:'voucher',
    dueAt:at,occurredAt:at,sourceKind:'SALE',originalRials:3000n,remainingRials:0n,freeRials:0n};
  const report=customerMeasures({receipts:[
    {...receipts[0],checkInstrumentId:check.id,effectiveAmountRials:4000n},
    {...receipts[1],effectiveAmountRials:1000n,freeRials:0n}],
    activityItems:[item,{...item,id:'correction',invoiceId:null,correctionInvoiceId:'sale',sourceKind:'DISPATCH_CORRECTION',
      kind:'CREDIT',originalRials:100n,remainingRials:100n,freeRials:0n},
    {...item,id:'debt',sourceKind:'BOUNCED_CHECK',checkInstrumentId:check.id,invoiceId:null,originalRials:2000n,remainingRials:800n}],
    advanceMovements:[]},[],[check],null,at);
  const values=Object.fromEntries(report.map(row=>[row.key,row.amountRials]));
  assert.equal(values.receipts,'3000');
  assert.equal(values.free,'0');
  assert.equal(values.overdue,'800');
  assert.equal(values.uncollected,'1500');
  assert.equal(values.invoiced,'2900');
  assert.equal(values.outstanding,'0');
  assert.equal(values.net,null);
});

test('settlement discounts and reversals stay separate from invoice sales and receipts',()=>{
  const base={invoiceId:null,discountInvoiceId:'sale',contractId:'contract',invoiceNumber:'S1',dueAt:at,
    occurredAt:at,remainingRials:0n,freeRials:0n};
  const items=[
    {...base,id:'a',kind:'CREDIT',sourceKind:'SETTLEMENT_DISCOUNT',originalRials:80n,ledgerVoucherId:'d'},
    {...base,id:'b',kind:'RECEIVABLE',sourceKind:'SETTLEMENT_DISCOUNT_REVERSAL',originalRials:80n,ledgerVoucherId:'r'},
    {...base,id:'c',kind:'CREDIT',sourceKind:'SETTLEMENT_DISCOUNT',originalRials:20n,ledgerVoucherId:'s'},
  ];
  const rows=customerMeasures({receipts,activityItems:items,advanceMovements:[]},[],[],[],at);
  const values=Object.fromEntries(rows.map(row=>[row.key,row.amountRials]));
  assert.equal(values.discounts,'20');
  assert.equal(values.receipts,'5000');
  assert.equal(values.invoiced,'0');
  assert.equal(values.free,'500');
  assert.equal(rows.find(row=>row.key==='discounts')?.rows.length,3);
});

test('unused standalone discounts change the discount total without inflating receipts or invoice sales', () => {
  const grant = {id:'grant',invoiceId:null,invoiceNumber:'تخفیف مشتری',kind:'CREDIT',sourceKind:'DISCOUNT',
    dueAt:at,occurredAt:at,originalRials:137n,remainingRials:137n,freeRials:137n,ledgerVoucherId:'grant'};
  const rows = customerMeasures({receipts:[],activityItems:[grant],advanceMovements:[]},[],[],[],at);
  const values = Object.fromEntries(rows.map(row=>[row.key,row.amountRials]));
  assert.deepEqual([values.discounts, values.receipts, values.invoiced], ['137','0','0']);
});
