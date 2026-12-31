import test from 'node:test';
import assert from 'node:assert/strict';
import { hashAccountingEvidence } from '../accountingLedgerFoundation';
import {
  activeFinalReturns, activeReturnDiscounts, assertUnlinkedReturn, invoiceReturnDiscount, priceDiscountedReturn, returnDiscountShare,
} from '../projectReturnDiscount';
import { settleProjectReturnWithin, splitReturnCredit } from '../projectReturnSettlement';

test('the entire final and exchange credit stays free even with outstanding debt', () => {
  assert.deepEqual(splitReturnCredit(60n,40n,50n), { offset:0n, free:100n, designated:0n });
});
import { priceReturnSplit } from '../projectReturnSettlement';
import { matchReturnQuantity } from '../projectReturnDelivery';
import { returnCreditBacking } from '../customerCheckDishonour';

test('10 returned against 8 evidenced, keep 2 pending without granting another shipment', () => {
  assert.deepEqual(matchReturnQuantity(10n,8n), { matched:8n,pending:2n });
  assert.deepEqual(priceReturnSplit(1234n,'10','4'), { finalQuantity:'6.000',redeliveryRials:'494' });
  assert.throws(() => priceReturnSplit(1234n,'10','10.01'));
  assert.deepEqual(splitReturnCredit(60n,40n,80n), { offset:0n,free:100n,designated:0n });
});

test('return offsets are not cash, collections and replacement cover residual credits only once', () => {
  const credits = [{ id:'r1',referenceInvoiceId:'sale',originalRials:100n,offsetRials:50n,requireBacking:true },
    { id:'r2',referenceInvoiceId:'sale',originalRials:100n,requireBacking:true }];
  const cheque = { checkId:'ch', collected:0n, lines:[{invoiceId:'sale',amountRials:100n}] };
  assert.deepEqual([...returnCreditBacking(credits,[cheque])], [['r1',50n],['r2',0n]]);
  assert.deepEqual([...returnCreditBacking(credits,[{...cheque,collected:25n},
    {checkId:null,collected:30n,lines:[{obligationCheckId:'ch',amountRials:30n}]}])], [['r1',100n],['r2',5n]]);
});

test('proportionate discount uses cumulative rials, excludes redelivery and caps at the active discount', () => {
  const part = (gross:bigint, again:bigint, returned:bigint, applied:bigint) =>
    returnDiscountShare({ basis: 300n, discount: 10n, gross, redelivery: again, returned, applied });
  assert.equal(part(150n, 50n, 0n, 0n), 3n);
  assert.equal(part(100n, 0n, 100n, 3n), 4n);
  assert.equal(part(100n, 0n, 200n, 7n), 3n);
  assert.equal(part(200n, 0n, 200n, 7n), 3n);
  assert.equal(part(120n, 120n, 100n, 3n), 0n);
  assert.equal(returnDiscountShare({ basis: 10n**20n, discount: 10n**19n, gross: 10n**19n+5n, redelivery: 0n, returned: 0n, applied: 0n }), 10n**18n+1n);
});

test('a replacement excludes its own previous version, keeps other cases and tracks contributing vouchers', () => {
  const prior = [{caseId:'one',finalRials:'100',shareRials:'3',voucherIds:['d1','d2']},
    {caseId:'two',finalRials:'100',shareRials:'4',voucherIds:['d1','d2']}];
  const discounts = [{id:'d1', amount:4n},{id:'d2', amount:6n}];
  const replacement = priceDiscountedReturn(300n, discounts, 100n, 50n, prior, 'two');
  assert.equal(replacement?.shareRials, '2');
  assert.equal(replacement?.finalRials, '50');
  assert.deepEqual(replacement?.voucherIds, ['d1','d2']);
  assert.equal(priceDiscountedReturn(300n, discounts, 100n, 0n, prior, 'three')?.shareRials,'3');
  assert.equal(priceDiscountedReturn(300n, discounts, 100n, 100n, prior, 'three'), undefined);
  assert.throws(()=>priceDiscountedReturn(300n, [...discounts, {id:'late',amount:3n}], 100n, 0n, prior, 'three'), /تطبیق/);
  assert.throws(()=>priceDiscountedReturn(300n, discounts.slice(1), 100n, 0n, prior, 'three'), /تطبیق/);
});

test('only active return notes hold the discount, across stone and project flows', async () => {
  const discount = { caseId:'one', finalRials:'100', shareRials:'3', voucherIds:['d1','d2'] };
  const notes = [{id:'a',ledgerVoucherId:'va'}, {id:'b',ledgerVoucherId:'vb'}];
  const reversed = [{creditInvoiceId:'a'}];
  const vouchers = [{id:'va',sourcePayload:{group:{returnDiscount:discount}}},
    {id:'vb',sourcePayload:{stoneReturn:{returnDiscount:{...discount,caseId:'two'}}}}];
  const tx = {
    accountingCommercialCustomerInvoice:{findMany:async()=>notes},
    projectReturnCreditReversal:{findMany:async()=>reversed},
    accountingLedgerVoucher:{findMany:async()=>vouchers.map(v=>({...v,sourceHash:hashAccountingEvidence(v.sourcePayload)}))},
  } as unknown as Parameters<typeof activeReturnDiscounts>[0];
  assert.deepEqual((await activeReturnDiscounts(tx,['sale'])).map(row=>row.caseId),['two']);
  reversed.push({creditInvoiceId:'b'});
  assert.deepEqual(await activeReturnDiscounts(tx,['sale']),[]);
});

test('final returns freeze even the first discount until reversed, unlike pure redelivery', async () => {
  const returns = [
    {id:'stone', sourcePayload:{stoneReturn:{}}},
    {id:'final', sourcePayload:{group:{rows:[{amountRials:'100',redeliveryRials:'90'}]}}},
    {id:'again', sourcePayload:{group:{rows:[{amountRials:'100',redeliveryRials:'100'}]}}},
  ];
  const reversed: {creditInvoiceId:string}[] = [];
  const tx = {
    accountingCommercialCustomerInvoice:{findMany:async()=>returns.map(({id})=>({id,ledgerVoucherId:id,referenceInvoiceId:id}))},
    projectReturnCreditReversal:{findMany:async()=>reversed},
    accountingLedgerVoucher:{findMany:async()=>returns.map(v=>({...v,sourceHash:hashAccountingEvidence(v.sourcePayload)}))},
  } as unknown as Parameters<typeof activeReturnDiscounts>[0];
  assert.deepEqual((await activeFinalReturns(tx,['stone','final','again'])).map(row=>row.invoiceId),['stone','final']);
  reversed.push({creditInvoiceId:'stone'}, {creditInvoiceId:'final'});
  assert.deepEqual(await activeFinalReturns(tx,['stone','final','again']),[]);
});

test('a financial record cannot bypass a discount on the same product awaiting dispatch evidence', async () => {
  const sale = {assessedLines:[{productRowId:'row'}]};
  const tx = {
    accountingCommercialCustomerInvoice:{findMany:async()=>[{id:'sale',ledgerVoucherId:'voucher'}]},
    accountingLedgerVoucher:{findMany:async()=>[{id:'voucher',sourcePayload:sale,sourceHash:hashAccountingEvidence(sale)}]},
  } as unknown as Parameters<typeof assertUnlinkedReturn>[0];
  await assert.rejects(assertUnlinkedReturn(tx,['sale'],['row']),/تخفیف تسویه/);
  await assertUnlinkedReturn(tx,['sale'],['other']);
  await assertUnlinkedReturn(tx,[],['row']);
});

test('corrected invoice basis ignores reversed discounts and does not create free credit on a full discount', async () => {
  const history = [
    {id:'old',sourceType:'SETTLEMENT_DISCOUNT',sourcePayload:{request:{amountRials:'30',reverseId:null}}},
    {id:'reverse',sourceType:'SETTLEMENT_DISCOUNT_REVERSAL',sourcePayload:{request:{amountRials:'30',reverseId:'old'}}},
    {id:'adjustment',sourceType:'DISPATCH_CORRECTION',sourcePayload:{netRials:'180',taxRials:'20'}},
    {id:'active',sourceType:'SETTLEMENT_DISCOUNT',sourcePayload:{request:{amountRials:'200',reverseId:null}}},
  ];
  const tx = {
    accountingCommercialCustomerInvoice:{findMany:async()=>[],findUniqueOrThrow:async()=>({grossRials:300})},
    accountingLedgerVoucher:{findMany:async()=>history.map(row=>({...row,sourceHash:hashAccountingEvidence(row.sourcePayload)}))},
  } as unknown as Parameters<typeof invoiceReturnDiscount>[0];
  const result = await invoiceReturnDiscount(tx,'sale',200n,50n,'case');
  assert.equal(result?.basisRials,'200');
  assert.deepEqual(result?.voucherIds,['active']);
  assert.equal(result?.shareRials,'150');
  assert.deepEqual(splitReturnCredit(150n - BigInt(result!.shareRials),50n,0n),{offset:0n,free:50n,designated:0n});
  assert.equal(await invoiceReturnDiscount(tx,'sale',200n,200n,'case'),undefined);
});

test('posting rejects a stale automatic offset or designation before consuming the return', async () => {
  const tx = {} as Parameters<typeof settleProjectReturnWithin>[0];
  const context = {} as Parameters<typeof settleProjectReturnWithin>[3];
  const group = { draftId:'d', caseId:'r', profileId:'p', contractId:'c', referenceInvoiceId:null,
    rows:[], amountRials:'100', offsetRials:'0', freeRials:'60', designatedRials:'40', allocations:[] };
  await assert.rejects(settleProjectReturnWithin(tx, group, 'credit', context), { status: 409 });
  await assert.rejects(settleProjectReturnWithin(tx, { ...group, offsetRials:'40', designatedRials:'0',
    allocations:[{openItemId:'sale',amountRials:'40'}] }, 'credit', context), { status: 409 });
});
