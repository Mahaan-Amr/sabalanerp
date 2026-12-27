import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createTemporaryConcurrencyDatabase } from '../../services/__tests__/shipmentStatementConcurrency/database';

const sourceDatabaseUrl = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;

test('cheque and atomic mixed receipts require Treasury access and preserve exact payer history on retry', {
  skip: !sourceDatabaseUrl, timeout: 240_000,
}, async () => {
  const temporary = await createTemporaryConcurrencyDatabase({
    repositoryRoot: path.resolve(process.cwd(), '..'), sourceDatabaseUrl: sourceDatabaseUrl!, migrateEmptySchema: true,
  });
  const db = temporary.client();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = temporary.databaseUrl;
  let disconnectRuntime: (() => Promise<void>) | undefined;
  let closeServer: (() => Promise<void>) | undefined;
  try {
    const runtime = await import('../../lib/prisma');
    disconnectRuntime = runtime.disconnectDatabase;
    const [{ name }] = await runtime.prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    assert.equal(name, temporary.databaseName);
    const { customerFinanceData } = await import('../../services/__tests__/customerFinanceFixture');
    const { createAuthoritativeSession, SESSION_COOKIE } = await import('../../services/identitySessionService');
    const { default: router } = await import('../accountingLedger');
    const { FEATURES } = await import('../../middleware/feature');
    const { recordCustomerAccountOperation } = await import('../../services/accountingCustomerWorkspace');
    const f = await customerFinanceData(db);
    const customer = await f.customer();
    const debt = await recordCustomerAccountOperation(db, customer, { ...f.common, kind: 'DEBIT', amountRials: 50n, idempotencyKey: randomUUID() });
    const editor = await db.user.create({ data: {
      username: 'cheque-editor', email: 'cheque-editor@example.test', password: 'fixture-not-used', firstName: 'حسابدار', lastName: 'آزمون',
    } });
    await db.workspacePermission.create({ data: { userId: editor.id, workspace: 'accounting', permissionLevel: 'edit' } });
    await db.roleFeaturePermission.deleteMany({ where: { role: editor.role, workspace: 'accounting', feature: FEATURES.ACCOUNTING_TREASURY_MANAGE } });
    const { token } = await createAuthoritativeSession(db, editor.id, {});

    const app = express();
    app.use(express.json(), router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    closeServer = () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (route: string, data: unknown, authenticated = true) => fetch(base + route, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(authenticated ? { cookie: `${SESSION_COOKIE}=${token}` } : {}) },
      body: JSON.stringify(data),
    });

    const treasuryRoute = `/customer-accounts/${encodeURIComponent(customer)}/treasury`;
    const customerReceipt = {
      ...f.common, kind: 'RECEIPT', amountRials: '10', financialAccountId: f.financial.id, idempotencyKey: randomUUID(),
      cheque: { assetLedgerId: f.checks.id, serialNumber: '1001', bankName: 'بانک آزمون', dueAt: '2026-12-01' },
    };
    assert.equal((await post(treasuryRoute, customerReceipt, false)).status, 401);
    const denied = await post(treasuryRoute, customerReceipt);
    assert.equal(denied.status, 403);
    assert.match((await denied.json() as { error: string }).error, /independently scoped/);
    assert.equal(await db.accountingCheckInstrument.count(), 0);

    const parts = ['BANK', 'BANK', 'CASH', 'CARD', 'CHECK', 'CHECK'].map((kind, index) => ({
      key: String(index), kind, payerName: 'پرداخت‌کننده ' + index, amountRials: '11',
      ledgerAccountId: kind === 'CHECK' ? f.checks.id : kind === 'CASH' ? f.cashLedger.id : f.bank.id,
      financialAccountId: kind === 'CASH' ? f.cashbox.id : f.financial.id,
      check: kind === 'CHECK' ? { bankName: 'بانک', serialNumber: '22' + index, dueAt: '2026-12-01' } : undefined,
    }));
    const mixed = { ...f.common, kind: 'RECEIPT', amountRials: '66', parts, idempotencyKey: randomUUID() };
    assert.equal((await post(treasuryRoute, mixed)).status, 403);

    const bank = {
      ...f.common, bookId: f.book.id, fiscalYearId: f.year.id, profileId: debt.profileId,
      financialAccountId: f.financial.id, bankAccountLedgerId: f.bank.id, customerAdvanceLedgerId: f.advance.id,
      amountRials: '25', idempotencyKey: randomUUID(), sourceAssetLedgerId: f.checks.id,
      source: { type: 'CUSTOMER_ACCOUNT_RECEIPT', id: randomUUID(), version: 1, payload: { reason: f.common.reason } },
    };
    const bankResponse = await post('/treasury/receipts', bank);
    const bankBody = await bankResponse.json() as { data: { id: string } };
    assert.equal(bankResponse.status, 200, JSON.stringify(bankBody));
    const bankReceipt = await db.accountingTreasuryTransaction.findUniqueOrThrow({ where: { id: bankBody.data.id } });
    assert.equal(bankReceipt.sourceAssetLedgerId, null);
    assert.equal(bankReceipt.componentKind, 'BANK');

    await db.featurePermission.create({ data: { userId: editor.id, workspace: 'accounting', feature: FEATURES.ACCOUNTING_TREASURY_MANAGE, permissionLevel: 'edit' } });
    const posted = await post(treasuryRoute, customerReceipt);
    assert.equal(posted.status, 200, await posted.text());
    assert.equal(await db.accountingCheckInstrument.count(), 1);
    const replay = await post(treasuryRoute, customerReceipt);
    assert.equal(replay.status, 200, await replay.text());
    assert.equal(await db.accountingCheckInstrument.count(), 1);
    const account = async () => {
      const response = await fetch(base + '/customer-accounts/' + encodeURIComponent(customer), {
        headers: { cookie: SESSION_COOKIE + '=' + token },
      });
      assert.equal(response.status, 200);
      return (await response.json() as { data: { receipts: Array<{ id: string; payerName?: string; amountRials: string }> } }).data;
    };
    const directCash = { ...bank, financialAccountId: f.cashbox.id, bankAccountLedgerId: f.cashLedger.id,
      source: { ...bank.source, type: 'CASH_RECEIPT', id: randomUUID() }, idempotencyKey: randomUUID() };
    const cashPosted = await post('/treasury/receipts', directCash);
    assert.equal(cashPosted.status, 200);
    const cashBody = await cashPosted.json() as typeof bankBody;
    assert.equal((await db.accountingTreasuryTransaction.findUniqueOrThrow({ where: { id: cashBody.data.id } })).componentKind, 'CASH');
    const before = await account();
    for (const index of [1, 2, 3]) {
      const wrong = parts.map((part, i) => i === index ? { ...part, financialAccountId: i === 2 ? f.financial.id : f.cashbox.id } : part);
      assert.equal((await post(treasuryRoute, { ...mixed, parts: wrong })).status, 409);
      assert.equal((await account()).receipts.length, before.receipts.length);
    }
    assert.equal((await post(treasuryRoute, { ...mixed, parts: [...parts.slice(0, -1), { ...parts[5], ledgerAccountId: '' }] })).status, 409);
    assert.equal((await account()).receipts.length, before.receipts.length);
    const saved = await post(treasuryRoute, mixed);
    const body = await saved.json() as { data: { receiptIds: string[] } };
    assert.equal(saved.status, 200, JSON.stringify(body));
    assert.deepEqual((await (await post(treasuryRoute, mixed)).json() as typeof body).data, body.data);
    assert.equal((await post(treasuryRoute, { ...mixed, parts: [{ ...parts[0], payerName: 'دیگری' }, ...parts.slice(1)] })).status, 409);
    const after = await account();
    assert.equal(after.receipts.length, before.receipts.length + 6);
    assert.equal(after.receipts.filter(row => body.data.receiptIds.includes(row.id) && row.amountRials === '11').length, 6);
    assert.deepEqual(body.data.receiptIds.map(id => after.receipts.find(row => row.id === id)?.payerName), parts.map(part => part.payerName));
  } finally {
    try { await closeServer?.(); }
    finally {
      try { await disconnectRuntime?.(); }
      finally {
        await db.$disconnect();
        if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = originalDatabaseUrl;
        await temporary.cleanup();
      }
    }
  }
});
