import assert from 'node:assert/strict';
import test from 'node:test';
import { allocationTotals, assignedShares } from './customerAssigned';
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
