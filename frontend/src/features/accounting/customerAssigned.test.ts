import assert from 'node:assert/strict';
import test from 'node:test';
import { contractBalances, allocationTotals, assignedShares } from './customerAssigned';
import { customerAllocationData } from './customerAllocationPlan';
import type { CustomerAccount } from './customerAccountModel';

test('allocation headers separate free receipt money, awaiting exits and linked sales', () => {
  const contract = {id:'a', status:'SIGNED', currentFinal:true, advance:{awaitingExitRials:'280000000',designatedRials:'5000'}};
  const item = {id:'item',kind:'RECEIVABLE',contractId:'a',sourceKind:'SALE',originalRials:'200',remainingRials:'120'};
  const account = { contracts:[contract,{...contract,id:'old',status:'EXPIRED'}],
    openItems:[item,{...item,id:'oldSale',contractId:'old'},{...item,id:'debt',sourceKind:'DEBIT'},
      {...item,id:'credit',kind:'CREDIT',freeRials:'120'}],
    receipts:[{id:'bank',amountRials:'110000000',freeRials:'109997000'},
      {id:'cheque',amountRials:'100',componentKind:'CHECK',freeRials:'100',checkInstrumentId:'b'}],
    treasuryChecks:[{id:'b',status:'BOUNCED'}],
  } as unknown as CustomerAccount;
  assert.deepEqual(allocationTotals(account,customerAllocationData(account)), {
    contracts:BigInt(279995000), invoices:BigInt(120), receipts:BigInt(109997000),
  });
});

test('release list retains reservations, skips released shares and reversals, sorts by posting time', () => {
  const deposit = {id:'a',contractId:'c',receiptId:'r',deltaRials:'500',availableRials:'100',createdAt:'2026-10-01'};
  const payment = {id:'p',createdAt:'2026-10-02',lines:[{openItemId:'i',amountRials:'300'}]};
  const account = {contracts:[{id:'c'}],activityItems:[{id:'i',invoiceId:'sale',kind:'RECEIVABLE'}],
    receipts:[{id:'r',allocations:[payment,{...payment,id:'old',reversedAt:'2026-10-03'}]}],
    advanceMovements:[deposit,{id:'partial',originId:'a',deltaRials:'-200'},
      {...deposit,id:'b'},{id:'full',originId:'b',deltaRials:'-500'}],
  } as unknown as CustomerAccount;
  assert.deepEqual(assignedShares(account).map(row=>[row.key,String(row.amount),String(row.available)]),
    [['p:i','300','300'],['a','300','100']]);
});

test('contract balances follow each trip, corrections, partial releases and return settlements once', () => {
  const snapshot=(remaining:string,goods='4024800000',designated='0')=>contractBalances({
    contracts:[{id:'a',currentFinal:true,advance:{awaitingExitRials:goods,designatedRials:designated}},
      {id:'b',currentFinal:true,advance:{awaitingExitRials:'100',designatedRials:'400'}}],
    openItems:[
      {contractId:'a',kind:'RECEIVABLE',sourceKind:'SALE',remainingRials:remaining},
      {contractId:'a',kind:'CREDIT',sourceKind:'PROJECT_RETURN',remainingRials:'30000'},
      {contractId:'a',kind:'RECEIVABLE',sourceKind:'BOUNCED_CHECK',remainingRials:'40000'},
      {contractId:'b',kind:'RECEIVABLE',sourceKind:'DISPATCH_CORRECTION',remainingRials:'10'},
    ],
    dispatchTrips:[{contractIds:['b'],postings:[]}],
  } as unknown as CustomerAccount);
  const initial=snapshot('1008000000');
  assert.equal(String(initial.total),'5032800000');
  assert.equal(String(initial.surplus),'290');
  assert.equal(initial.rows.get('a')?.pending,false);
  assert.equal(initial.rows.get('b')?.pending,true);
  assert.equal(String(snapshot('508000000').total),'4532800000');
  assert.equal(String(snapshot('0').total),'4024800000');
  assert.equal(String(snapshot('12501').total),'4024812501');
  // A return offset already reduced the invoice by 200. Redelivery reopens goods.
  assert.equal(String(snapshot('800','400').total),'1200');
  assert.equal(String(snapshot('800','600').total),'1400');
  assert.equal(String(snapshot('0','600','200').total),'400');
  assert.equal(String(snapshot('0','400','0').total),'400');
});

test('missing or stale logistics evidence never becomes a zero financial balance', () => {
  for (const advance of [undefined,{needsReview:true}]) {
    const data={contracts:[{id:'x',currentFinal:true,advance}],openItems:[]} as unknown as CustomerAccount;
    assert.equal(contractBalances(data).total,null);
  }
});
