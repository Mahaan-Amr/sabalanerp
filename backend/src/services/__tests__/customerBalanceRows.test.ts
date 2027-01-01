import test from 'node:test';
import assert from 'node:assert/strict';
import { customerBalanceRows } from '../customerBalanceRows';

const at = new Date('2026-03-15');
const sale = { id:'debt', sourceKind:'SALE', kind:'RECEIVABLE', invoiceId:'sale', invoiceNumber:'101',
  occurredAt:at, contractId:'A', originalRials:500n, remainingRials:120n };
const settlement = (amountRials: bigint) => ({ occurredAt:at, lines:[{openItemId:'debt', amountRials}] });
const receipt = {id:'cash',source:{type:'BANK'},componentKind:'BANK',occurredAt:at,
  amountRials:500n, effectiveAmountRials:450n, freeRials:50n, refundedRials:0n, designatedRials:100n, reservedRials:40n,
  refundableRials:50n, allocatedRials:300n, adjustments:[], allocations:[settlement(300n),{...settlement(50n),reversedAt:at}]};
const project = (account:object,contracts:object[]=[],checks=new Map()) => customerBalanceRows({
  customerId:'profile',customerName:'الف',account:{activityItems:[],receipts:[],advanceMovements:[],creditAllocations:[],...account},
  contracts,dispatch:new Map(['sale','other'].map(id=>[id,{id:'doc',number:'123'}])),checks,
} as unknown as Parameters<typeof customerBalanceRows>[0]);

test('one dispatch groups contract postings, active receipts, corrections, discounts and returns without reopening a bounced settlement',()=>{
  const {rows}=project({activityItems:[sale,{...sale,id:'paid',invoiceId:'other',contractId:'B',originalRials:100n,remainingRials:0n},
    {...sale,id:'bounce',invoiceId:null,sourceKind:'BOUNCED_CHECK',remainingRials:90n},
    {id:'disc',kind:'CREDIT',freeRials:0n,sourceKind:'DISCOUNT'},{id:'note',kind:'CREDIT',freeRials:0n,invoiceId:'return'},
    {id:'adjust',kind:'CREDIT',freeRials:0n,sourceKind:'DISPATCH_CORRECTION'}],
    receipts:[receipt,{...receipt,id:'second',freeRials:0n,allocations:[{occurredAt:at,lines:[{openItemId:'paid',amountRials:100n}]}]}],
    creditAllocations:[{...settlement(50n),creditItemId:'disc'},{...settlement(20n),creditItemId:'note'},{...settlement(10n),creditItemId:'adjust'}]});
  const invoices=rows.filter(row=>row.kind==='invoice');
  assert.equal(invoices.length,1);
  const {invoiceId,original,remaining,allocated,discount,credit}=invoices[0];
  assert.deepEqual({invoiceId,original,remaining,allocated,discount,credit},
    {invoiceId:'sale',original:'600',remaining:'120',allocated:'400',discount:'50',credit:'30'});
  assert.doesNotMatch(JSON.stringify(invoices),/برگشت از فروش|اصلاح فروش|corrected|returned/);
  assert.deepEqual(rows.map(row=>row.kind),['invoice','receipt']);
});

test('free receipt excludes designations while the unspent share offsets only uninvoiced goods',()=>{
  const contract={id:'A',contractNumber:'9',currentFinal:true,createdAt:at,advance:{grossRials:750n,awaitingExitRials:250n,designatedRials:100n}};
  const {rows,issues}=project({activityItems:[sale],receipts:[receipt],
    advanceMovements:[{id:'advance',receiptId:'cash',occurredAt:at,contractId:'A',deltaRials:100n,reservedDeltaRials:0n},
      {id:'hold',originId:'advance',receiptId:'cash',occurredAt:at,contractId:'A',deltaRials:0n,reservedDeltaRials:40n}]},
    [contract,{...contract,id:'B',historyUnavailable:true},{...contract,id:'C',advance:{grossRials:850n,awaitingExitRials:850n,designatedRials:0n}}]);
  assert.deepEqual(rows.filter(row=>row.kind==='contract').map(row=>row.remaining),['150','850']);
  assert.equal(issues.length,1);
  assert.equal(rows.find(row=>row.kind==='receipt')?.initialReceiptRials,'500');
  assert.equal(rows.find(row=>row.kind==='receipt')?.original,'450');
  assert.equal(rows.find(row=>row.kind==='receipt')?.remaining,'50');
  const {invoicedPaid,invoicedOpen,uninvoicedPaid,uninvoicedOpen}=rows.find(row=>row.kind==='contract')!;
  assert.deepEqual([invoicedPaid,invoicedOpen,uninvoicedPaid,uninvoicedOpen],['380','120','100','150']);
  assert.deepEqual(rows.map(row=>row.kind),['invoice','contract','contract','receipt']);
  const covered={...contract,advance:{...contract.advance,designatedRials:260n}};
  assert.deepEqual(project({activityItems:[sale]},[covered]).rows.map(row=>row.remaining),['120']);
});

test('contract header includes open invoice shares while the report adds only unsent open value',()=>{
  const contract={id:'A',contractNumber:'9',currentFinal:true,createdAt:at,advance:{grossRials:1000n,awaitingExitRials:500n,designatedRials:100n}};
  const {rows}=project({activityItems:[{...sale,originalRials:350n,remainingRials:300n},
    {...sale,id:'fullyPaid',invoiceId:'prior',invoiceNumber:'100',originalRials:150n,remainingRials:0n}],
    advanceMovements:[{id:'advance',receiptId:'cash',occurredAt:at,contractId:'A',deltaRials:100n,reservedDeltaRials:0n}]},[contract]);
  const row=rows.find(item=>item.kind==='contract')!;
  assert.deepEqual([row.totalOpen,row.remaining,row.invoicedPaid],['700','400','200']);
  assert.deepEqual(row.details.map(detail=>[detail.part,detail.amount]),[
    ['invoicedPaid','50'],['invoicedPaid','150'],['invoicedOpen','300'],['uninvoicedPaid','100']]);
  assert.equal(rows.reduce((sum,item)=>sum+BigInt(item.remaining),0n),700n);
});

test('a partially settled cheque shows its known status alongside the free balance',()=>{
  const {rows}=project({receipts:[{...receipt,componentKind:'CHECK',checkInstrumentId:'c'}]},[],
    new Map([['c',{serialNumber:'123',status:'PARTIAL_SETTLED'}]]));
  assert.equal(rows.find(row=>row.kind==='receipt')?.status,'بخشی وصول، بخشی پرداخت‌نشده');
});

test('report day closes at Tehran midnight and never silently falls back to today',async()=>{
  const {customerBalanceCutoff}=await import('../customerBalances');
  assert.equal(customerBalanceCutoff('2026-03-15').toISOString(),'2026-03-15T20:29:59.999Z');
  assert.throws(()=>customerBalanceCutoff('2026-02-31'));
});

test('single dossier refuses retail partner identities before reading any ledger balance',async()=>{
  const {readCustomerBalances}=await import('../customerBalances');
  const tx={crmCustomer:{findUnique:async()=>({partnerOwnerProfileId:'private'})}};
  const db={$transaction:(run:(value:typeof tx)=>unknown)=>run(tx)};
  await assert.rejects(readCustomerBalances(db as unknown as Parameters<typeof readCustomerBalances>[0],
    {customerId:'customer:retail',actorId:'staff',asOf:at}),{code:'DIRECT_CUSTOMER_REQUIRED'});
});

test('allocation survives a later reversal at the earlier cutoff and uses the printed invoice number',async()=>{
  const {projectCustomerAccountsPrisma}=await import('../accountingCustomerTreasuryPrisma');
  const reversedBy={createdAt:new Date('2026-03-16'),ledgerVoucherId:'undo'};
  const line={amountRials:300n,openItemId:'debt'};
  const allocation={id:'payment',createdAt:at,reversedBy,ledgerVoucherId:'linked',lines:[line]};
  const empty={findMany:async()=>[]};
  const source={profileId:'profile',id:'cash',sourceType:'BANK',amountRials:450n,occurredAt:at,adjustments:[],allocations:[allocation]};
  const db={
    accountingCustomerAdvanceMovement:empty,accountingCustomerReceiptResolution:empty,accountingCustomerOpeningReview:empty,
    accountingCustomerOpeningAttribution:empty,accountingLedgerVoucher:empty,accountingCheckInstrument:empty,
    accountingCustomerProfile:{findMany:async()=>[{id:'profile',openingBalanceRials:0n}]},
    accountingCustomerOpenItem:{findMany:async()=>[{...sale,profileId:'profile',invoice:{number:'TRIP-hidden'},postedAt:at,
      dueAt:at,sourceSettlements:[],allocationLines:[{...line,allocation}]}]},
    accountingTreasuryTransaction:{findMany:async({where}:{where:{kind:unknown}})=>where.kind==='CUSTOMER_RECEIPT'?[source]:[]},
  };
  const report=async(asOf:Date)=>{
    const [account]=await projectCustomerAccountsPrisma(db as unknown as Parameters<typeof projectCustomerAccountsPrisma>[0],
      {profileIds:['profile'],asOf});
    return project(account).rows;
  };
  const before=await report(at);
  assert.equal(before.find(row=>row.kind==='invoice')?.remaining,'200');
  assert.equal(before.find(row=>row.kind==='receipt')?.remaining,'150');
  assert.equal(JSON.stringify(before).includes('TRIP-'),false);
  const after=await report(reversedBy.createdAt);
  assert.equal(after.find(row=>row.kind==='invoice')?.remaining,'500');
  assert.equal(after.find(row=>row.kind==='receipt')?.remaining,'450');
});

test('only free portions of receipts and credits enter the open pool, with distinct origins and no automatic settlement',()=>{
  const credit={kind:'CREDIT',occurredAt:at,originalRials:90n,remainingRials:70n,freeRials:40n,
    designatedRials:30n,reservedRials:0n,refundableRials:0n};
  const {rows}=project({receipts:[receipt],activityItems:[sale,
    {...credit,id:'return',sourceKind:'PROJECT_RETURN',description:'بازگشت سنگ'},
    {...credit,id:'disc',sourceKind:'DISCOUNT',freeRials:10n},
    {...credit,id:'transfer',sourceKind:'TRANSFER_IN',freeRials:15n},
    {...credit,id:'adjust',sourceKind:'DISPATCH_CORRECTION',freeRials:5n},
    {...credit,id:'held',sourceKind:'CREDIT',freeRials:0n}]});
  const pool=rows.filter(row=>row.kind==='receipt');
  assert.deepEqual(pool.map(r=>[r.id,r.sourceKind,r.remaining]),[
    ['cash','RECEIPT','50'],['return','PROJECT_RETURN','40'],['disc','DISCOUNT','10'],
    ['transfer','TRANSFER','15'],['adjust','DISPATCH_CORRECTION','5']]);
  assert.ok(pool.every(row=>row.label && row.description));
  assert.match(pool[1].description!,/بازگشت سنگ/);
  assert.equal(rows.find(row=>row.kind==='invoice')?.remaining,'120');
});

test('return descriptions omit generated case identifiers', () => {
  const { rows } = project({ activityItems: [{ kind:'CREDIT', id:'credit', sourceKind:'PROJECT_RETURN',
    description:'مرجوعی پروژه cm12345678901234567890123', occurredAt:at, originalRials:50n, freeRials:50n }] });
  assert.equal(rows[0].description, 'اعتبار حاصل از مرجوعی');
});
