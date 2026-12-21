import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import express from 'express';

const url = process.env.DATABASE_URL;

test('authenticated grouped allocation reserves, posts and recovers the same result over HTTP', { skip: !url, timeout: 240_000 }, async () => {
  const target = new URL(url!);
  assert.ok(['127.0.0.1:55432', 'localhost:55432'].includes(target.host));
  assert.match(target.pathname, /^\/sabalanerp_concurrency_[a-f0-9]{16}$/);
  const require = createRequire(path.resolve('src/services/__tests__/accountingGroupedAllocationHttp.integration.test.ts'));
  const { prisma } = require('../../lib/prisma') as typeof import('../../lib/prisma');
  let server: ReturnType<express.Express['listen']> | undefined;
  try {
    const [{ name }] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    assert.equal(`/${name}`, target.pathname);
    const { customerFinanceData } = require('./customerFinanceFixture') as typeof import('./customerFinanceFixture');
    const { createAuthoritativeSession } = require('../identitySessionService') as typeof import('../identitySessionService');
    const { recordCustomerAccountOperation, recordCustomerWorkspaceTreasury, readCustomerWorkspace } =
      require('../accountingCustomerWorkspace') as typeof import('../accountingCustomerWorkspace');
    const f = await customerFinanceData(prisma);
    await prisma.user.create({ data: { id: f.actor.id, username: f.actor.id, email: 'grouped@example.invalid',
      password: 'not-a-login', firstName: 'Test', lastName: 'Accountant', role: 'ADMIN' } });
    await prisma.workspacePermission.create({ data: { userId: f.actor.id, workspace: 'accounting', permissionLevel: 'edit' } });
    const session = await createAuthoritativeSession(prisma, f.actor.id, {});
    const customer = await f.customer();
    for (const [kind, amountRials] of [['DEBIT', 3n], ['CREDIT', 1n]] as const) {
      await recordCustomerAccountOperation(prisma, customer, { ...f.common, kind, amountRials, idempotencyKey: randomUUID() });
    }
    const receipt = await recordCustomerWorkspaceTreasury(prisma, customer, { ...f.common, kind: 'RECEIPT', amountRials: 2n,
      financialAccountId: f.financial.id, bankLedgerId: f.bank.id, allocations: [], idempotencyKey: randomUUID() });
    const read = async () => {
      const [{ at }] = await prisma.$queryRaw<Array<{ at: Date }>>`SELECT clock_timestamp() AS at`;
      return readCustomerWorkspace(prisma, { id: customer, asOf: at, userId: f.actor.id });
    };
    const account = await read();
    const debt = account.openItems.find(row => row.kind === 'RECEIVABLE')!;
    const credit = account.openItems.find(row => row.kind === 'CREDIT')!;
    const body = { kind: 'ALLOCATION', amountRials: '0', occurredAt: f.common.occurredAt.toISOString(),
      periodId: f.common.periodId, postingRuleId: f.common.postingRuleId, reason: f.common.reason, reference: f.common.reference,
      confirmed: true, idempotencyKey: randomUUID(), allocations: [], sourceAllocations: [
        { receiptId: receipt.id, allocations: [{ openItemId: debt.id, amountRials: '2' }] },
        { creditItemId: credit.id, allocations: [{ openItemId: debt.id, amountRials: '1' }] },
      ] };
    const router = (require('../../routes/accountingLedger') as typeof import('../../routes/accountingLedger')).default;
    const app = express(); app.use(express.json()); app.use(router);
    server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server!.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/customer-accounts/${encodeURIComponent(customer)}/treasury`;
    const send = (suffix: string, payload: unknown = body) => fetch(`${base}${suffix}`, { method: 'POST', headers: {
      'content-type': 'application/json', cookie: `sabalan_session=${session.token}`,
    }, body: JSON.stringify(payload) });
    const prepared = await send('/allocation-intent');
    assert.equal(prepared.status, 200);
    assert.deepEqual((await prepared.json() as any).data, { status: 'PENDING', idempotencyKey: body.idempotencyKey });
    const vouchersBefore = await prisma.accountingLedgerVoucher.count();
    const blocked = await send('', { ...body, reference: 'unconfirmed change' });
    assert.equal(blocked.status, 409);
    assert.equal(await prisma.accountingSettlementAllocation.count(), 0);
    assert.equal(await prisma.accountingLedgerVoucher.count(), vouchersBefore);
    const pending = await prisma.accountingCustomerAllocationIntent.findUniqueOrThrow({
      where: { idempotencyKey: body.idempotencyKey },
    });
    assert.equal(pending.state, 'PENDING');
    assert.equal(pending.result, null);
    const posting = await send('');
    assert.equal(posting.status, 200);
    const result = (await posting.json() as any).data;
    assert.equal(result.allocationIds.length, 2);
    assert.deepEqual((await (await send('/allocation-intent/status')).json() as any).data, { status: 'COMMITTED', result });
    assert.deepEqual((await (await send('')).json() as any).data, result);
    assert.equal((await send('', { ...body, reference: 'changed reference' })).status, 409);
    assert.equal(await prisma.accountingSettlementAllocation.count(), 2);
    assert.equal((await read()).debitOpenRials, 0n);
    const newPosting = await send('', { ...body, idempotencyKey: randomUUID() });
    assert.equal(newPosting.status, 409);
    assert.equal((await newPosting.json() as any).code, 'ALLOCATION_INTENT_REQUIRED');
    const creditShare = await prisma.accountingSettlementAllocation.findFirstOrThrow({ where: { creditItemId: credit.id } });
    const { sourceAllocations: _sources, ...reversalBase } = body;
    const reversal = { ...reversalBase, kind: 'REVERSE_ALLOCATION', allocationId: creditShare.id, idempotencyKey: randomUUID() };
    assert.equal((await send('', reversal)).status, 403);
    assert.equal((await read()).debitOpenRials, 0n);
    await prisma.workspacePermission.updateMany({ where: { userId: f.actor.id, workspace: 'accounting' }, data: { permissionLevel: 'admin' } });
    const reversed = await send('', reversal);
    assert.equal(reversed.status, 200, await reversed.clone().text());
    const reversedResult = (await reversed.json() as any).data;
    assert.equal(reversedResult.reversesId, creditShare.id);
    const replay = await send('', reversal);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json() as any).data.id, reversedResult.id);
    const conflict = await send('', { ...reversal, reference: 'different evidence' });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json() as any).code, 'ALLOCATION_REVERSAL_CONFLICT');
    assert.equal(await prisma.accountingSettlementAllocation.count(), 3);
    const corrected = await read();
    assert.equal(corrected.debitOpenRials, 1n);
    assert.equal(corrected.standaloneCreditRials, 1n);
    assert.ok(corrected.creditAllocations[0]?.reversalVoucherId);
    const receiptShare = await prisma.accountingSettlementAllocation.findFirstOrThrow({
      where: { id: { in: result.allocationIds }, treasuryTransactionId: { not: null } },
    });
    const receiptReversal = { ...reversalBase, kind: 'REVERSE_ALLOCATION', allocationId: receiptShare.id, idempotencyKey: randomUUID() };
    const mismatched = await fetch(new URL('/treasury/allocations/' + receiptShare.id + '/reverse', base), {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: `sabalan_session=${session.token}` },
      body: JSON.stringify({ ...receiptReversal, documentDate: body.occurredAt, bookId: f.book.id,
        fiscalYearId: f.year.id, customerAdvanceLedgerId: f.receivable.id, receivableLedgerId: f.receivable.id }),
    });
    assert.equal(mismatched.status, 409);
    assert.equal((await mismatched.json() as any).code, 'ALLOCATION_REVERSAL_ACCOUNTS_CHANGED');
    assert.equal((await read()).debitOpenRials, 1n);
    const receiptResponse = await send('', receiptReversal);
    assert.equal(receiptResponse.status, 200, await receiptResponse.clone().text());
    const receiptResult = (await receiptResponse.json() as any).data;
    assert.equal(receiptResult.reversesId, receiptShare.id);
    const receiptReplay = await send('', receiptReversal);
    assert.equal(receiptReplay.status, 200);
    assert.equal((await receiptReplay.json() as any).data.id, receiptResult.id);
    for (const changed of [{ reference: 'different evidence' }, { idempotencyKey: randomUUID() }]) {
      const receiptConflict = await send('', { ...receiptReversal, ...changed });
      assert.equal(receiptConflict.status, 409);
      assert.equal((await receiptConflict.json() as any).code, 'ALLOCATION_REVERSAL_CONFLICT');
    }
    assert.equal(await prisma.accountingSettlementAllocation.count(), 4);
    assert.equal((await read()).debitOpenRials, 3n);
    await prisma.workspacePermission.updateMany({ where: { userId: f.actor.id, workspace: 'accounting' }, data: { permissionLevel: 'edit' } });
    const department = await prisma.department.create({ data: { name: randomUUID(), namePersian: 'آزمون تخصیص' } });
    const contract = await prisma.salesContract.create({ data: { customerId: account.customerId, createdBy: f.actor.id,
      responsibleSellerId: f.actor.id, departmentId: department.id, contractNumber: randomUUID(), title: 'Test', titlePersian: 'آزمون',
      content: '', status: 'SIGNED', commercialFlowVersion: 1, commercialRevision: 1, salesApprovalRevision: 1,
      customerAcceptanceRevision: 1, totalAmount: 300, currency: 'IRT' } });
    const before = await read();
    const mixed = { ...body, idempotencyKey: randomUUID(), allocationVersion: before.allocationVersion,
      sourceAllocations: [{ creditItemId: credit.id, allocations: [{ openItemId: debt.id, amountRials: '1' }] }],
      designations: [{ receiptId: receipt.id, amountRials: '2', contractId: contract.id, version: before.contracts[0].advance!.version }] };
    assert.equal((await send('/allocation-intent', mixed)).status, 200);
    const changed = { ...mixed, designations: [{ ...mixed.designations[0], amountRials: '1' }] };
    assert.equal((await send('', changed)).status, 409);
    const confirmation = await send('', mixed);
    assert.equal(confirmation.status, 200, await confirmation.clone().text());
    const confirmed = (await confirmation.json() as any).data;
    assert.equal(confirmed.movementIds.length, 1);
    assert.deepEqual((await (await send('', mixed)).json() as any).data, confirmed);
    assert.deepEqual((await (await send('/allocation-intent/status', mixed)).json() as any).data, { status: 'COMMITTED', result: confirmed });
    const designated = await read();
    assert.equal(designated.debitOpenRials, 2n);
    assert.equal(designated.receipts[0].freeRials, 0n);
    assert.equal(designated.contracts[0].advance?.designatedRials, 2n);
    assert.equal(designated.netBalanceRials, before.netBalanceRials);
    const release = { ...mixed, sourceAllocations: [], idempotencyKey: randomUUID(), allocationVersion: designated.allocationVersion,
      designations: [{ receiptId: receipt.id, amountRials: '1', release: true, originId: designated.advanceMovements[0].id,
        contractId: contract.id, version: designated.allocationVersion }] };
    assert.equal((await send('/allocation-intent', release)).status, 200);
    assert.equal((await send('', { ...release, designations: [{ ...release.designations[0], release: false }] })).status, 409);
    const released = await send('', release);
    assert.equal(released.status, 200, await released.clone().text());
    assert.deepEqual((await (await send('', release)).json() as any).data, (await released.json() as any).data);
    const afterRelease = await read();
    assert.equal(afterRelease.receipts[0].freeRials, 1n);
    assert.equal(afterRelease.netBalanceRials, before.netBalanceRials);
    assert.equal(afterRelease.advanceMovements.find(row => row.kind === 'RELEASE')!.originId, designated.advanceMovements[0].id);
  } finally {
    if (server) { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve())); }
    await prisma.$disconnect();
  }
});
