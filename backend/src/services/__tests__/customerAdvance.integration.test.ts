import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { customerFinanceFixture } from './customerFinanceFixture';
import { prepareCustomerAllocationIntent } from '../accountingCustomerAllocationIntent';
import { recordCustomerWorkspaceTreasury, readCustomerWorkspace, recordCustomerAccountOperation } from '../accountingCustomerWorkspace';

const url = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;
test('designating across receipt and credit preserves liabilities and fences direct spending', { skip: !url, timeout: 300000 }, async () => {
  const f = await customerFinanceFixture(url!);
  try {
    const customer = await f.customer();
    const db = f.db;
    await db.user.create({ data: { id: f.actor.id, username: f.actor.id, email: 'advance@example.invalid',
      password: 'no-login', firstName: 'Test', lastName: 'Accountant', role: 'ADMIN' } });
    const department = await db.department.create({ data: { name: randomUUID(), namePersian: 'آزمون' } });
    const contract = await db.salesContract.create({ data: { customerId: customer.slice(9), createdBy: f.actor.id,
      responsibleSellerId: f.actor.id, departmentId: department.id, contractNumber: randomUUID(), title: 'Test', titlePersian: 'آزمون',
      content: '', status: 'SIGNED', commercialFlowVersion: 1, commercialRevision: 1, salesApprovalRevision: 1,
      customerAcceptanceRevision: 1, createdAt: f.common.occurredAt, totalAmount: 300 } });
    const bank = { financialAccountId: f.financial.id, bankLedgerId: f.bank.id };
    const receipt = await recordCustomerWorkspaceTreasury(db, customer, { ...f.common, ...bank, kind: 'RECEIPT',
      amountRials: 3000n, allocations: [], idempotencyKey: randomUUID() });
    for (const [kind, amountRials] of [['CREDIT', 2001n], ['DEBIT', 100n]] as const) {
      await recordCustomerAccountOperation(db, customer, { ...f.common, kind, amountRials, idempotencyKey: randomUUID() });
    }
    const read = async () => readCustomerWorkspace(db, { id: customer, asOf: (await db.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`)[0].at, userId: f.actor.id });
    const before = await read();
    const creditItemId = before.openItems.find(row => row.kind === 'CREDIT')!.id;
    const openItemId = before.openItems.find(row => row.kind === 'RECEIVABLE')!.id;
    const target = { contractId: contract.id, version: before.contracts[0].advance!.version };
    const base = { ...f.common, kind: 'ALLOCATION' as const, allocations: [], amountRials: 0n, idempotencyKey: randomUUID() };
    const input = { ...base, sourceAllocations: [{ creditItemId, allocations: [{ openItemId, amountRials: 1n }] }],
      designations: [{ ...target, receiptId: receipt.id, amountRials: 3000n }, { ...target, creditItemId, amountRials: 2000n }] };
    await prepareCustomerAllocationIntent(db, customer, input);
    const result = await recordCustomerWorkspaceTreasury(db, customer, input);
    assert.deepEqual(await recordCustomerWorkspaceTreasury(db, customer, input), result);
    const after = await read();
    assert.equal(after.netBalanceRials, before.netBalanceRials);
    assert.equal(after.debitOpenRials, 99n);
    assert.equal(after.receipts[0].freeRials, 0n);
    assert.equal(after.contracts[0].advance!.designatedRials, 5000n);
    assert.equal(after.advanceMovements.length, 2);
    for (const source of [{ receiptId: receipt.id }, { creditItemId }]) {
      await assert.rejects(recordCustomerWorkspaceTreasury(db, customer, { ...base, ...source, idempotencyKey: randomUUID(),
        allocations: [{ openItemId, amountRials: 1n }] }), { code: source.creditItemId ? 'ALLOCATION_INTENT_REQUIRED' : 'RECEIPT_OVER_ALLOCATED' });
      await assert.rejects(recordCustomerAccountOperation(db, customer, { ...f.common, ...bank, ...source,
        kind: 'REFUND', amountRials: 1n, idempotencyKey: randomUUID() }), { code: 'REFUND_EXCEEDS_CREDIT' });
    }
    const newReceipt = await recordCustomerWorkspaceTreasury(db, customer, { ...f.common, ...bank, kind: 'RECEIPT',
      amountRials: 1n, allocations: [], idempotencyKey: randomUUID() });
    const newTarget = (await read()).contracts[0].advance!;
    const only = { ...base, idempotencyKey: randomUUID(), sourceAllocations: [],
      designations: [{ contractId: contract.id, version: newTarget.version, receiptId: newReceipt.id, amountRials: 1n }] };
    await assert.rejects(prepareCustomerAllocationIntent(db, customer, { ...only, actor: { id: 'viewer', profile: 'VIEWER' } }),
      { code: 'ACCOUNTING_WRITE_FORBIDDEN' });
    await prepareCustomerAllocationIntent(db, customer, only);
    const race = await Promise.allSettled([
      recordCustomerWorkspaceTreasury(db, customer, only),
      recordCustomerAccountOperation(db, customer, { ...f.common, ...bank, receiptId: newReceipt.id,
        kind: 'REFUND', amountRials: 1n, idempotencyKey: randomUUID(), actor: { ...f.actor, id: 'second-accountant' } }),
      recordCustomerWorkspaceTreasury(db, customer, { ...base, idempotencyKey: randomUUID(), receiptId: newReceipt.id,
        allocations: [{ openItemId, amountRials: 1n }], actor: { ...f.actor, id: 'third-accountant' } }),
    ]);
    assert.equal(race[1].status, 'rejected');
    assert.equal(race[2].status, 'rejected');
    await recordCustomerWorkspaceTreasury(db, customer, only);
    const final = await read();
    assert.equal(final.advanceMovements.length, 3);
    assert.equal(final.contracts[0].advance!.designatedRials, 5001n);
    assert.equal(final.debitOpenRials, 99n);
    const stale = { ...only, idempotencyKey: randomUUID() };
    await prepareCustomerAllocationIntent(db, customer, stale);
    await assert.rejects(recordCustomerWorkspaceTreasury(db, customer, stale), { code: 'ADVANCE_CHANGED' });
    assert.equal((await read()).advanceMovements.length, 3);
  } finally { await f.close(); }
});
