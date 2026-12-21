import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { customerFinanceFixture } from './customerFinanceFixture';
import { tripInvoiceFixture } from './tripInvoiceFixture';
import { prepareCustomerAllocationIntent } from '../accountingCustomerAllocationIntent';
import { recordCustomerWorkspaceTreasury, readCustomerWorkspace } from '../accountingCustomerWorkspace';
import { createSalesInvoiceService } from '../salesDispatchInvoice/service';

const url = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;
test('two contracts on a repeat trip reserve once, race adjustments, void and replay', { skip: !url, timeout: 350000 }, async () => {
  const f = await customerFinanceFixture(url!);
  try {
    const db = f.db;
    const { actor, loading, customer, candidates } = await db.$transaction(tx => tripInvoiceFixture(tx, f.common.occurredAt), { timeout: 60000 });
    const party = 'customer:' + customer.id;
    const common = { ...f.common, actor: { ...f.actor, id: actor.id } };
    await recordCustomerWorkspaceTreasury(db, party, { ...common, kind: 'RECEIPT',
      parts: [
        { key:'check', kind:'CHECK', amountRials:300n, financialAccountId:f.financial.id, ledgerAccountId:f.checks.id,
          check: { serialNumber:'123456', bankName:'آزمون', dueAt:new Date('2026-12-29') } },
        { key:'bank', kind:'BANK', amountRials:150n, financialAccountId:f.financial.id, ledgerAccountId:f.bank.id },
      ], amountRials: 450n, allocations: [], idempotencyKey: randomUUID() });
    const read = async () => {
      const asOf = (await db.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`)[0].at;
      // PostgreSQL may be slightly ahead of the host. Include committed rows
      // without sending a future reporting date to the workspace.
      const deadline = Date.now() + 5000;
      while (Date.now() < asOf.getTime()) {
        assert.ok(Date.now() < deadline, 'Database clock ahead of application by more than five seconds');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return readCustomerWorkspace(db, { id: party, asOf: new Date(), userId: actor.id });
    };
    const before = await read();
    assert.equal(before.contracts.length, 3);
    const command = { ...common, kind: 'ALLOCATION' as const, allocations: [], amountRials: 0n, idempotencyKey: randomUUID(),
      sourceAllocations: [], designations: before.contracts.flatMap(row => before.receipts.map(receipt => ({ contractId: row.id,
        version: row.advance!.version, receiptId: receipt.id, amountRials: receipt.checkInstrumentId ? 100n : 50n }))) };
    await prepareCustomerAllocationIntent(db, party, command);
    await recordCustomerWorkspaceTreasury(db, party, command);
    const service = createSalesInvoiceService(db, async () => Buffer.from('synthetic pdf'));
    const candidate = await db.accountingDispatchCandidate.findUniqueOrThrow({ where: { id: candidates[1] }, include: { allocationRevision: true } });
    const ctx = { actorId: actor.id, workspace: 'accounting' as const, queueTurnId: candidate.allocationRevision.queueTurnId };
    const issue = () => service.issue(ctx, loading.id, 'first-issue');
    const { id } = await issue();
    assert.equal((await issue()).id, id);
    const preview = async () => await service.reservation(ctx, loading.id, id) as any;
    const initial = await preview();
    assert.deepEqual(initial.sources.map(row => row.currentRials), ['50','50','50','50']);
    assert.equal((await read()).netBalanceRials, before.netBalanceRials);
    await assert.rejects(service.reservation({ ...ctx, workspace:'logistics' }, loading.id, id), { status: 403 });
    const changes = ['71','93'].map(amountRials => ({ reason:'تغییر مبلغ سفر', version: initial.version, idempotencyKey: randomUUID(),
      selections: initial.defaults.map((row,index) => ({ contractId:row.contractId, order:[...row.order].reverse(), amountRials:index ? '0' : amountRials })) }));
    const race = await Promise.allSettled(changes.map(input => service.reservation(ctx, loading.id, id, input)));
    assert.equal(race.filter(row => row.status === 'fulfilled').length, 1, JSON.stringify(race));
    const winner = race.findIndex(row => row.status === 'fulfilled');
    await service.reservation(ctx, loading.id, id, changes[winner]);
    await assert.rejects(service.reservation(ctx, loading.id, id, changes[1-winner]), { status:409 });
    const updated = await preview();
    assert.equal(updated.history.length, 2);
    assert.deepEqual(updated.sources.map(row => row.currentRials).sort(), ['0','0','0', winner ? '93' : '71']);
    assert.equal(updated.sources.find(row => row.currentRials !== '0').check, true);
    await service.void(ctx, loading.id, id, 'ابطال جهت آزمون');
    await service.void(ctx, loading.id, id, 'ابطال جهت آزمون');
    const canceled = await preview();
    assert.equal(canceled.editable, false);
    assert.deepEqual(canceled.sources.map(row=>row.currentRials), ['0','0','0','0']);
    assert.equal((await read()).netBalanceRials, before.netBalanceRials);
  } finally { await f.close(); }
});
