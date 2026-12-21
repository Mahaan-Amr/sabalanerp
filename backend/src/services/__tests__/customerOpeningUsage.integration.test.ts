import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createReceivableCheckPrisma } from '../accountingCustomerTreasuryPrisma';
import { customerFinanceData } from './customerFinanceFixture';
import { createAuthoritativeSession } from '../identitySessionService';
import { prisma as db } from '../../lib/prisma';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { recordCustomerWorkspaceTreasury, readCustomerWorkspace, recordCustomerAccountOperation } from '../accountingCustomerWorkspace';

const url = process.env.DATABASE_URL;
test('historical review preserves settlements, isolates unknown usage and retries without another advance', { skip: !url, timeout: 300000 }, async () => {
  const target = new URL(url!);
  assert.ok(['127.0.0.1:55432', 'localhost:55432'].includes(target.host));
  assert.match(target.pathname, /^\/sabalanerp_concurrency_[a-f0-9]{16}$/);
  let server: ReturnType<express.Express['listen']> | undefined;
  try {
    const [{ name }] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    assert.equal(target.pathname, '/' + name);
    const f = await customerFinanceData(db);
    const customer = await f.customer();
    await db.user.create({ data: { id: f.actor.id, username: f.actor.id, email: 'advance@example.invalid',
      password: 'no-login', firstName: 'Test', lastName: 'Accountant', role: 'ADMIN' } });
    await db.user.create({ data: { id: 'viewer', username: 'viewer', email: 'viewer@example.invalid',
      password: 'no-login', firstName: 'Test', lastName: 'Viewer', role: 'USER' } });
    await db.workspacePermission.createMany({ data: [
      { userId: f.actor.id, workspace: 'accounting', permissionLevel: 'edit' },
      { userId: 'viewer', workspace: 'accounting', permissionLevel: 'view' },
    ] });
    const owner = await createAuthoritativeSession(db, f.actor.id, {});
    const viewer = await createAuthoritativeSession(db, 'viewer', {});
    const { default: router } = await import('../../routes/accountingLedger');
    const app = express(); app.use(express.json()); app.use(router);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/customer-accounts/${encodeURIComponent(customer)}`;
    const post = (body: object, token = owner.token, path = 'operations') => fetch(base + '/' + path, { method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'sabalan_session=' + token },
      body: JSON.stringify(body, (_, value) => typeof value === 'bigint' ? value.toString() : value) });
    const department = await db.department.create({ data: { name: randomUUID(), namePersian: 'آزمون' } });
    const makeContract = () => db.salesContract.create({ data: { customerId: customer.slice(9), createdBy: f.actor.id,
      responsibleSellerId: f.actor.id, departmentId: department.id, contractNumber: randomUUID(), title: 'Test', titlePersian: 'آزمون',
      content: '', status: 'SIGNED', commercialFlowVersion: 1, commercialRevision: 1, salesApprovalRevision: 1,
      customerAcceptanceRevision: 1, createdAt: f.common.occurredAt, totalAmount: 300 } });
    const contract = await makeContract();
    const bank = { financialAccountId: f.financial.id, bankLedgerId: f.bank.id };
    const receipt = await recordCustomerWorkspaceTreasury(db, customer, { ...f.common, ...bank, kind: 'RECEIPT',
      amountRials: 3000n, allocations: [], idempotencyKey: randomUUID() });
    const unknown = await recordCustomerWorkspaceTreasury(db, customer, { ...f.common, ...bank, kind: 'RECEIPT',
      amountRials: 50n, allocations: [], idempotencyKey: randomUUID() });
    const read = () => readCustomerWorkspace(db, { id: customer, asOf: new Date(), userId: f.actor.id, openingBasisAt: f.common.occurredAt });
    await recordCustomerAccountOperation(db, customer, { ...f.common, kind: 'DEBIT', amountRials: 1766n, idempotencyKey: randomUUID() });
    const initial = await read();
    const cheque = await createReceivableCheckPrisma(db, { profileId: initial.profile!.id, legalEntityId: f.book.legalEntityId,
      serialNumber: '123', bankName: 'Test', amountRials: 500n, dueAt: new Date('2026-10-25'), occurredAt: f.common.occurredAt,
      evidence: { reference: 'historical instrument' }, actor: f.actor });
    const debt = initial.openItems[0];
    await recordCustomerWorkspaceTreasury(db, customer, { ...f.common, kind: 'ALLOCATION', receiptId: receipt.id, amountRials: 1766n,
      allocations: [{ openItemId: debt.id, amountRials: 1766n }], idempotencyKey: randomUUID() });
    const before = await read();
    assert.equal(before.openingSources.find(source => source.id === 'receipt:' + receipt.id)?.priorSettlementRials, 1766n);
    assert.deepEqual(before.openingChequeHistory.map(row => [row.id, row.basis.status]), [[cheque.id, 'RECEIVED']]);
    const command = { ...f.common, kind: 'OPENING' as const, amountRials: -1184n, idempotencyKey: randomUUID(),
      openingReview: { expectedSnapshotHash: before.openingSnapshotHash!, identityConfirmed: true, totalConfirmed: true, lines: [
        { key: 'proof', kind: 'CREDIT' as const, contractId: contract.id, usageConfirmed: true, designate: true,
          amountRials: 1234n, existingSourceIds: ['receipt:' + receipt.id], reference: 'prior settlement and remaining funds' },
        { key: 'unknown', kind: 'CREDIT' as const, amountRials: 50n, existingSourceIds: ['receipt:' + unknown.id], reference: 'pending review' },
        { key: 'debt', kind: 'RECEIVABLE' as const, amountRials: 100n, existingSourceIds: [], reference: 'independent debt' },
      ] } };
    assert.equal((await post(command, viewer.token)).status, 403);
    const response = await post(command);
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.deepEqual(await (await post(command)).json(), result);
    assert.equal((await post({ ...command, reason: 'different evidence' })).status, 409);
    const after = await read();
    assert.deepEqual(after.openingChequeHistory, before.openingChequeHistory);
    assert.deepEqual(after.pendingOpeningLines, ['unknown']);
    assert.equal(after.reconciliation?.allocatableRials, 0n);
    await assert.rejects(recordCustomerAccountOperation(db, customer, { ...f.common, ...bank, receiptId: unknown.id,
      kind: 'REFUND', amountRials: 1n, idempotencyKey: randomUUID() }), { code: 'REFUND_EXCEEDS_CREDIT' });
    assert.equal(after.netBalanceRials, -1184n);
    assert.equal(after.openingReview?.transferRials.toString(), '100');
    assert.equal(after.openItems[0].contractId, null);
    assert.equal(after.receipts.length, 2);
    assert.deepEqual(after.advanceMovements.map(row => [row.receiptId, row.deltaRials]), [[receipt.id, 1234n]]);
    assert.equal(after.receipts.find(row => row.id === unknown.id)?.freeRials, 0n);
    await assert.rejects(recordCustomerWorkspaceTreasury(db, customer, { ...f.common, kind: 'ALLOCATION', receiptId: unknown.id, amountRials: 1n,
      allocations: [{ openItemId: after.openItems[0].id, amountRials: 1n }], idempotencyKey: randomUUID() }), { code: 'OPENING_USAGE_UNKNOWN' });
    await recordCustomerWorkspaceTreasury(db, customer, { ...f.common, kind: 'RECEIPT', amountRials: 50n,
      occurredAt: new Date('2026-10-02'), allocations: [], idempotencyKey: randomUUID(), parts: [{
        key: 'independent', kind: 'CHECK', amountRials: 50n, ledgerAccountId: f.checks.id, financialAccountId: f.financial.id,
        check: { serialNumber: 'replacement-50', bankName: 'بانک', dueAt: new Date('2026-10-25') },
      }] });
    const check = (await read()).receipts.find(row => row.componentKind === 'CHECK')!;
    const replace = { ...f.common, kind: 'CHECK_REPLACE', amountRials: 50n, receiptId: check.id,
      replacements: [{ receiptId: unknown.id, amountRials: 50n }], disposition: 'RETURNED',
      occurredAt: new Date('2026-10-02'), allocations: [], expectedSequence: 1, idempotencyKey: randomUUID() };
    assert.equal((await post(replace, viewer.token, 'treasury')).status, 403);
    const held = await post(replace, owner.token, 'treasury');
    assert.equal(held.status, 409);
    assert.match(await held.text(), /OPENING_USAGE_UNKNOWN|مصرف قبلی/);
    const verification = { ...f.common, lineKey: 'unknown', expectedSequence: 0, usageConfirmed: true,
      expectedSnapshotHash: (await read()).openingSnapshotHash!, idempotencyKey: randomUUID() };
    assert.equal((await post(verification, viewer.token, 'opening-attribution')).status, 403);
    assert.equal((await post(verification, owner.token, 'opening-attribution')).status, 200);
    assert.equal((await read()).receipts.find(row => row.id === unknown.id)?.freeRials, 50n);
    const saved = await post(replace, owner.token, 'treasury');
    const event = await saved.json();
    assert.equal(saved.status, 200, JSON.stringify(event));
    assert.deepEqual(await (await post(replace, owner.token, 'treasury')).json(), event);
    const final = await read();
    assert.equal(final.replacementHistory?.length, 1);
    assert.equal(final.receipts.find(row => row.id === unknown.id)?.pledgedRials, 50n);
  } finally {
    if (server) { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve())); }
    await db.$disconnect();
  }
});
