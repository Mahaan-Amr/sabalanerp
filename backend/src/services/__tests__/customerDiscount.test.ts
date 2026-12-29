import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { recordCustomerAccountOperation } from '../accountingCustomerWorkspace';
import { parseCustomerAccountOperation } from '../parseCustomerAccountOperation';

test('standalone discounts and reversals require the accounting manager even with a confirmed command', async () => {
  for (const kind of ['DISCOUNT','REVERSE_DISCOUNT']) {
    const input = parseCustomerAccountOperation({kind, confirmed:true, managerApproved:true, amountRials:'51',
      reason:'تخفیف با تأیید مدیر',reference:'تخفیف',idempotencyKey:randomUUID(),occurredAt:new Date().toISOString()},
      {id:'accountant',profile:'ACCOUNTANT'});
    await assert.rejects(recordCustomerAccountOperation({} as PrismaClient,'customer:test',input),{code:'DISCOUNT_MANAGER_REQUIRED'});
  }
});

test('discounts reject missing reasons and attempts to select a cash or unrelated counter account', async () => {
  const grant = parseCustomerAccountOperation({kind:'DISCOUNT', confirmed:true, managerApproved:true, amountRials:'51',
    reason:'تخفیف با تأیید مدیر',reference:'تخفیف',idempotencyKey:randomUUID(),occurredAt:new Date().toISOString()},
    {id:'manager',profile:'ACCOUNTING_MANAGER'});
  await assert.rejects(recordCustomerAccountOperation({} as PrismaClient,'customer:test',{...grant,reason:' '}),{code:'ACCOUNTING_EVIDENCE_REQUIRED'});
  for (const change of [{counterAccountId:'cash'},{receiptId:'cash'},{amountRials:0n},{creditItemId:'other'}])
    await assert.rejects(recordCustomerAccountOperation({} as PrismaClient,'customer:test',{...grant,...change}),{code:'INVALID_CUSTOMER_DISCOUNT'});
});
