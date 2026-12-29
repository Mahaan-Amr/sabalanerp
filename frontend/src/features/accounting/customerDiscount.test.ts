import assert from 'node:assert/strict';
import test from 'node:test';
import { customerAllocationData, customerAllocationPlan } from './customerAllocationPlan';
import type { CustomerAccount } from './customerAccountModel';

test('a customer discount can only fund a sales invoice and never a manual debt or advance', () => {
  const debt = { kind:'RECEIVABLE',originalRials:'3000',remainingRials:'3000' };
  const data = customerAllocationData({
    contracts:[{id:'c',advance:{awaitingExitRials:'3000',designatedRials:'0',version:'v'}}],receipts:[],
    openItems:[{...debt,id:'grant',kind:'CREDIT',sourceKind:'DISCOUNT'}, {...debt,id:'manual',sourceKind:'DEBIT'},
      {...debt,id:'sale',sourceKind:'SALE',invoiceId:'posted'}],
  } as unknown as CustomerAccount);
  const plan = (id:string) => customerAllocationPlan(data,{selected:[id],enabled:['credit:grant'],amounts:{[id]:'10'},budgets:{}});
  assert.equal(plan('sale').valid,true);
  for (const id of ['manual','advance:c']) {
    assert.equal(plan(id).valid,false);
    assert.deepEqual(plan(id).shares,[]);
  }
});

import { discountRials } from './customerDiscount';

test('a discount accepts positive whole rials in Persian and rejects decimals and zero', () => {
  assert.equal(discountRials('۱۲٬۳۴۵'), '12345');
  for (const value of ['0','۱٫۵','0.5','-1','1,2','']) assert.equal(discountRials(value), null);
});
