import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { customerFinanceData } from './customerFinanceFixture';
import { prisma } from '../../lib/prisma';
import { hashAccountingEvidence, IRR_ROUNDING_RULE_V1 } from '../accountingLedgerFoundation';
import { readCustomerWorkspace, recordCustomerAccountOperation } from '../accountingCustomerWorkspace';
import { createAuthoritativeSession } from '../identitySessionService';

const url = process.env.DATABASE_URL;
test('status HTTP boundary requires treasury authority and the exact original normalized command', { skip: !url, timeout: 240_000 }, async () => {
  const target = new URL(url!);
  assert.ok(['127.0.0.1:55432', 'localhost:55432'].includes(target.host));
  assert.match(target.pathname, /^\/sabalanerp_concurrency_[a-f0-9]{16}$/);
  const shared = prisma;
  let server: ReturnType<express.Express['listen']> | undefined;
  try {
    const [{ name }] = await shared.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    assert.match(name, /^sabalanerp_concurrency_[a-f0-9]{16}$/);
    assert.equal(target.pathname, `/${name}`);
    const f = { ...await customerFinanceData(shared), db: shared };
    const { default: router } = await import('../../routes/accountingLedger');
    const [sharedDatabase] = await shared.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    assert.equal(sharedDatabase.name, name, 'HTTP application must use the isolated fixture database');
    const mkUser = async (id: string, role: 'ADMIN' | 'USER', permission: 'admin' | 'edit' | 'view', disabled = false) => {
      await f.db.user.create({ data: { id, email: `${id}@example.invalid`, username: id, password: 'not-a-login', firstName: 'Test', lastName: 'User', role } });
      await f.db.workspacePermission.create({ data: { userId: id, workspace: 'accounting', permissionLevel: permission } });
      if (disabled) await f.db.featurePermission.create({ data: { userId: id, workspace: 'accounting', feature: 'accounting_treasury_manage', permissionLevel: 'none' } });
      return createAuthoritativeSession(f.db, id, {});
    };
    const owner = await mkUser(f.actor.id, 'ADMIN', 'edit');
    const another = await mkUser('other-accountant', 'ADMIN', 'edit');
    const supervisor = await mkUser('treasury-supervisor', 'ADMIN', 'admin');
    const viewer = await mkUser('viewer', 'USER', 'view');
    const denied = await mkUser('no-treasury', 'USER', 'edit', true);
    const customer = await f.customer();
    await recordCustomerAccountOperation(f.db, customer, { ...f.common, kind: 'DEBIT', amountRials: 100n, idempotencyKey: randomUUID() });
    const account = await readCustomerWorkspace(f.db, { id: customer, asOf: new Date(), userId: f.actor.id });
    const debt = account.openItems.find(row => row.kind === 'RECEIVABLE')!;
    const body = { kind: 'ALLOCATION', amountRials: '0', occurredAt: f.common.occurredAt.toISOString(), periodId: f.common.periodId,
      postingRuleId: f.common.postingRuleId, reason: f.common.reason, reference: f.common.reference, confirmed: true,
      idempotencyKey: randomUUID(), allocations: [], sourceAllocations: [{ creditItemId: 'synthetic-source', allocations: [{ openItemId: debt.id, amountRials: '1' }] }] };
    const normalized = { ...body, amountRials: 0n, occurredAt: new Date(body.occurredAt),
      sourceAllocations: [{ creditItemId: 'synthetic-source', receiptId: undefined, allocations: [{ openItemId: debt.id, amountRials: 1n }] }] };
    const result = { id: 'recorded-result', allocationIds: ['allocation'] };
    await f.db.accountingCustomerCommand.create({ data: { profileId: account.profile!.id, kind: 'ALLOCATION', idempotencyKey: body.idempotencyKey,
      createdBy: f.actor.id, commandHash: hashAccountingEvidence({ ...normalized, actor: undefined }), result } });
    const app = express(); app.use(express.json()); app.use(router);
    server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server!.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/customer-accounts/${encodeURIComponent(customer)}/treasury`;
    const send = (path: string, token?: string, data: unknown = body) => fetch(`${base}${path}`, { method: 'POST', headers: {
      'content-type': 'application/json', ...(token ? { cookie: `sabalan_session=${token}` } : {}),
    }, body: JSON.stringify(data) });
    const dispatchAccess = (path:string, token:string, post=false) => fetch(new URL(path,base),{
      headers:{cookie:`sabalan_session=${token}`,'content-type':'application/json'},
      ...(post && {method:'POST',body:'{}'}),
    });
    const reviews='/customer-sales/dispatch-reviews';
    for (const token of [viewer.token,denied.token]) {
      const listing=await dispatchAccess('/customer-accounts',token);
      assert.equal(listing.status,200);
      assert.equal((await listing.json() as any).data.canReviewDispatch,false);
      assert.equal((await dispatchAccess(reviews,token)).status,403);
      assert.equal((await dispatchAccess(reviews+'/example/reconcile',token,true)).status,403);
      assert.equal((await dispatchAccess('/customer-sales/dispatch-postings/example/cost',token,true)).status,403);
    }
    const managerListing=await dispatchAccess('/customer-accounts',supervisor.token);
    assert.equal((await managerListing.json() as any).data.canReviewDispatch,true);
    assert.equal((await dispatchAccess(reviews,supervisor.token)).status,200);
    assert.equal((await dispatchAccess(reviews+'/example/reconcile',supervisor.token,true)).status,409);
    const payload = { customerId: account.customerId };
    const source = { type: 'MANUAL', id: randomUUID(), version: 1, payload, hash: hashAccountingEvidence(payload) };
    const line = { dimensions: [], description: 'تکرار بدهی مشتری', originalAmount: '100', originalCurrency: 'IRR',
      rawAmountBeforeRounding: '100', roundingRuleVersion: IRR_ROUNDING_RULE_V1, evidence: source };
    const duplicate = (token: string) => fetch(new URL('/vouchers', base), { method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `sabalan_session=${token}` },
      body: JSON.stringify({ bookId: f.book.id, fiscalYearId: f.year.id, periodId: f.common.periodId,
        documentDate: f.common.occurredAt, description: line.description, idempotencyKey: randomUUID(), source,
        lines: [{ ...line, accountId: f.receivable.id, partyId: account.profile!.accountingPartyId, debitRials: '100' },
          { ...line, accountId: f.counter.id, creditRials: '100' }] }) });
    assert.equal((await duplicate(viewer.token)).status, 403);
    const refused = await duplicate(owner.token);
    assert.equal(refused.status, 409);
    assert.match(await refused.text(), /CUSTOMER_OPERATION_REQUIRED/);
    const readTreasury = (path: string, token?: string) =>
      fetch(new URL(`/treasury${path}`, base), { headers: token ? { cookie: `sabalan_session=${token}` } : {} });
    const balancePath = `/customer-profiles/${account.profile!.id}/balance`;
    for (const endpoint of ['/summary', '/bank-lines?page=1', '/customer-profiles', balancePath]) {
      assert.equal((await readTreasury(endpoint)).status, 401);
    }
    const overview = await readTreasury('/summary', viewer.token);
    assert.equal(overview.status, 200);
    assert.deepEqual((await overview.json() as any).data.capabilities, { canManage: false, canConfigure: false });
    const balance = await readTreasury(balancePath, viewer.token);
    assert.equal(balance.status, 200);
    assert.match(balance.headers.get('cache-control') || '', /no-store/);
    assert.equal((await balance.json() as any).data.netBalanceRials, '100');
    const before = await Promise.all([f.db.accountingCustomerCommand.count(), f.db.accountingLedgerVoucher.count(), f.db.accountingSettlementAllocation.count()]);
    const response = await send('/status', owner.token); assert.equal(response.status, 200); assert.match(response.headers.get('cache-control') || '', /no-store/);
    assert.deepEqual((await response.json() as any).data, { status: 'COMMITTED', result });
    // The compatible predecessor may have committed before intents existed.
    const recovered = await send('/allocation-intent/status', owner.token);
    assert.match(recovered.headers.get('cache-control') || '', /no-store/);
    assert.deepEqual((await recovered.json() as any).data, { status: 'COMMITTED', result });
    assert.deepEqual((await (await send('/allocation-intent/status', another.token)).json() as any).data, { status: 'UNKNOWN' });
    assert.deepEqual((await (await send('/allocation-intent/status', owner.token, { ...body, reference: 'altered evidence' })).json() as any).data, { status: 'UNKNOWN' });
    assert.deepEqual((await (await send('/status', another.token)).json() as any).data, { status: 'UNKNOWN' });
    assert.deepEqual((await (await send('/status', owner.token, { ...body, reference: 'altered evidence' })).json() as any).data, { status: 'UNKNOWN' });
    const otherCustomer = await f.customer();
    const crossCustomer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/customer-accounts/${encodeURIComponent(otherCustomer)}/treasury/status`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: `sabalan_session=${owner.token}` }, body: JSON.stringify(body),
    });
    assert.deepEqual((await crossCustomer.json() as any).data, { status: 'UNKNOWN' });
    assert.equal((await send('/status')).status, 401);
    assert.equal((await send('/status', viewer.token)).status, 403);
    assert.equal((await send('/status', denied.token)).status, 403);
    assert.equal((await send('', viewer.token)).status, 403);
    assert.equal((await send('/allocation-intent', denied.token)).status, 403);
    const unprepared = await send('', owner.token, { ...body, idempotencyKey: randomUUID() });
    assert.equal(unprepared.status, 409);
    assert.equal((await unprepared.json() as any).code, 'ALLOCATION_INTENT_REQUIRED');
    assert.equal(await f.db.accountingCustomerAllocationIntent.count(), 0);
    const pendingBody = { ...body, idempotencyKey: randomUUID() };
    await f.db.accountingCustomerAllocationIntent.create({ data: {
      profileId: account.profile!.id, accountId: customer, ownerId: f.actor.id,
      idempotencyKey: pendingBody.idempotencyKey, command: pendingBody,
      commandHash: hashAccountingEvidence({ ...normalized, idempotencyKey: pendingBody.idempotencyKey, actor: undefined }),
    } });
    const aliasBase = base.replace(encodeURIComponent(customer), encodeURIComponent(account.profile!.id));
    const discover = (token: string, origin = base) => fetch(`${origin}/allocation-intent`, { headers: { cookie: `sabalan_session=${token}` } });
    const found = await discover(owner.token);
    assert.match(found.headers.get('cache-control') || '', /no-store/);
    assert.deepEqual((await found.json() as any).data, {
      status: 'PENDING', accountId: account.profile!.id, idempotencyKey: pendingBody.idempotencyKey, command: pendingBody,
    });
    const blockedDiscovery = (await (await discover(another.token)).json() as any).data;
    assert.equal(blockedDiscovery.status, 'BLOCKED');
    assert.equal(blockedDiscovery.command, undefined);
    assert.equal(blockedDiscovery.idempotencyKey, undefined);
    assert.equal((await discover(denied.token)).status, 403);
    assert.equal((await send('/allocation-intent/cancel', undefined, pendingBody)).status, 401);
    assert.deepEqual((await (await send('/allocation-intent/cancel', another.token, pendingBody)).json() as any).data, { status: 'UNKNOWN' });
    assert.deepEqual((await (await discover(owner.token, aliasBase)).json() as any).data, {
      status: 'PENDING', accountId: account.profile!.id, idempotencyKey: pendingBody.idempotencyKey, command: pendingBody,
    });
    const cancelFromAlias = await fetch(`${aliasBase}/allocation-intent/cancel`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: `sabalan_session=${owner.token}` }, body: JSON.stringify(pendingBody),
    });
    assert.deepEqual((await cancelFromAlias.json() as any).data, { status: 'CANCELED' });
    assert.deepEqual((await (await send('/allocation-intent/status', owner.token, pendingBody)).json() as any).data, { status: 'CANCELED' });
    assert.deepEqual((await (await discover(owner.token)).json() as any).data, { status: 'UNKNOWN' });
    const orphan = await f.db.accountingCustomerAllocationIntent.create({ data: {
      profileId: account.profile!.id, accountId: account.profile!.id, ownerId: f.actor.id,
      idempotencyKey: randomUUID(), command: pendingBody, commandHash: hashAccountingEvidence(normalized),
    } });
    const reconciliation = { intentId: orphan.id, reason: 'مالک دیگر دسترسی خزانه ندارد.' };
    assert.equal((await send('/allocation-intent/reconcile', viewer.token, reconciliation)).status, 403);
    assert.equal((await send('/allocation-intent/reconcile', denied.token, reconciliation)).status, 403);
    assert.equal((await send('/allocation-intent/reconcile', another.token, reconciliation)).status, 403);
    const manager = (await (await discover(supervisor.token)).json() as any).data;
    assert.deepEqual(manager, { status: 'BLOCKED', reconciliationId: orphan.id });
    const reconciled = await send('/allocation-intent/reconcile', supervisor.token, reconciliation);
    assert.equal(reconciled.status, 200);
    assert.deepEqual((await reconciled.json() as any).data, { status: 'CANCELED' });
    assert.deepEqual(await Promise.all([f.db.accountingCustomerCommand.count(), f.db.accountingLedgerVoucher.count(), f.db.accountingSettlementAllocation.count()]), before);
    // A missing visible row cannot be treated as a failed transaction: the
    // original command may be committed while this read is in progress.
    const inFlightBody = { ...body, idempotencyKey: randomUUID() };
    const inFlightHash = hashAccountingEvidence({ ...normalized, idempotencyKey: inFlightBody.idempotencyKey, actor: undefined });
    let inserted!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { inserted = resolve; });
    const hold = new Promise<void>(resolve => { release = resolve; });
    const transaction = f.db.$transaction(async tx => {
      await tx.accountingCustomerCommand.create({ data: { profileId: account.profile!.id, kind: 'ALLOCATION', idempotencyKey: inFlightBody.idempotencyKey,
        createdBy: f.actor.id, commandHash: inFlightHash, result } });
      inserted(); await hold;
    }, { timeout: 15_000 });
    try {
      await ready;
      assert.deepEqual((await (await send('/status', owner.token, inFlightBody)).json() as any).data, { status: 'UNKNOWN' });
    } finally { release(); await transaction; }
    assert.deepEqual((await (await send('/status', owner.token, inFlightBody)).json() as any).data, { status: 'COMMITTED', result });
  } finally {
    if (server) { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve())); }
    await shared.$disconnect();
  }
});
