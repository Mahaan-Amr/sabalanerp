import { readCustomerBalances } from '../customerBalances';
import { ContractConfirmationService } from '../contractConfirmationService';
import { releaseOnReduction } from '../customerAdvanceRelease';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { customerFinanceFixture, signedCustomerContract } from './customerFinanceFixture';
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
    const contract = await signedCustomerContract(f, customer, department.id);
    const past = await readCustomerWorkspace(db, { id: customer, asOf: new Date('2026-10-10'), userId: f.actor.id });
    for (const key of ['finalized', 'awaitingExit']) {
      const measure = past.measures.find(row => row.key === key)!;
      assert.equal(measure.amountRials, null);
      assert.deepEqual(measure.rows, []);
    }
    assert.equal(past.contracts[0].advance, undefined);
    const bank = { financialAccountId: f.financial.id, bankLedgerId: f.bank.id };
    const receipt = await recordCustomerWorkspaceTreasury(db, customer, { ...f.common, ...bank, kind: 'RECEIPT',
      amountRials: 3000n, allocations: [], idempotencyKey: randomUUID() });
    for (const [kind, amountRials] of [['CREDIT', 2001n], ['DEBIT', 100n]] as const) {
      await recordCustomerAccountOperation(db, customer, { ...f.common, kind, amountRials, idempotencyKey: randomUUID() });
    }
    const read = async () => {
      // Read only once the application clock has caught up with the committed
      // database snapshot used for the next command's optimistic version.
      const asOf = (await db.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`)[0].at;
      const deadline = Date.now() + 5000;
      while (Date.now() < asOf.getTime()) {
        assert.ok(Date.now() < deadline, 'Database clock ahead of application by more than five seconds');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return readCustomerWorkspace(db, { id: customer, asOf: new Date(), userId: f.actor.id });
    };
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
    const snapshot={actorId:f.actor.id,asOf:new Date()};
    const balances=await readCustomerBalances(db,{...snapshot,customerId:customer});
    const global=await readCustomerBalances(db,{...snapshot,all:true});
    assert.deepEqual(global.rows.filter(row=>row.customerId===after.profile!.id),balances.rows);
    assert.equal(balances.rows.some(row=>row.kind==='receipt'),false);
    assert.equal(balances.rows.filter(row=>row.kind==='advance').reduce((n,r)=>n+BigInt(r.remaining),0n),5000n);
    assert.equal(balances.rows.find(row=>row.kind==='other')?.remaining,'99');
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
    const origin = final.advanceMovements.find(row => row.receiptId === receipt.id)!;
    const destination = await signedCustomerContract(f, customer, department.id);
    const targetAdvance = (await read()).contracts.find(row => row.id === destination.id)!.advance!;
    const transfer = { ...base, idempotencyKey: randomUUID(), sourceAllocations: [], allocationVersion: final.allocationVersion,
      designations: [{ originId: origin.id, receiptId: receipt.id, amountRials: 1234n,
        contractId: destination.id, version: targetAdvance.version }] };
    await prepareCustomerAllocationIntent(db, customer, transfer);
    const moved = await recordCustomerWorkspaceTreasury(db, customer, transfer);
    assert.deepEqual(await recordCustomerWorkspaceTreasury(db, customer, transfer), moved);
    const transferred = await read();
    assert.equal(transferred.contracts.find(row => row.id === destination.id)!.advance!.designatedRials, 1234n);
    const incoming = transferred.advanceMovements.find(row => row.kind === 'TRANSFER_IN')!;
    assert.equal(incoming.receiptId, receipt.id);
    assert.equal(incoming.actorId, f.actor.id);
    const release = { ...base, sourceAllocations: [], idempotencyKey: randomUUID(), allocationVersion: transferred.allocationVersion,
      designations: [{ originId: incoming.id, receiptId: receipt.id, amountRials: 1n, release: true,
        contractId: destination.id, version: transferred.allocationVersion! }] };
    await prepareCustomerAllocationIntent(db, customer, release);
    await recordCustomerWorkspaceTreasury(db, customer, release);
    const released = await read();
    assert.equal(released.receipts.find(row => row.id === receipt.id)!.freeRials, 1n);
    assert.equal(released.netBalanceRials, final.netBalanceRials);
    await db.$transaction(tx => releaseOnReduction(tx, destination.id, f.actor.id, destination, { totalAmount: '100', currency: 'تومان' }));
    const reduced = await read();
    assert.equal(reduced.contracts.find(row => row.id === destination.id)!.advance!.designatedRials, 1000n);
    const cancel = () => db.$transaction(transaction => new ContractConfirmationService().cancelContract({
      contractId: destination.id, requestedBy: f.actor.id, canCancelApproved: true, transaction,
    }));
    assert.equal((await cancel()).success, true);
    assert.equal((await cancel()).success, true);
    const canceled = await read();
    assert.equal(canceled.receipts.find(row => row.id === receipt.id)!.freeRials, 1234n);
    assert.equal(canceled.netBalanceRials, final.netBalanceRials);
    const stale = { ...only, idempotencyKey: randomUUID() };
    await prepareCustomerAllocationIntent(db, customer, stale);
    await assert.rejects(recordCustomerWorkspaceTreasury(db, customer, stale), { code: 'ADVANCE_CHANGED' });
    assert.equal((await read()).advanceMovements.length, 8);
  } finally { await f.close(); }
});
