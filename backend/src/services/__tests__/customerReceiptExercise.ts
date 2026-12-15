import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { createTemporaryConcurrencyDatabase } from './shipmentStatementConcurrency/database';

// Only used in a fresh test process. All writes target the migrated synthetic
// database created on the verified sabalanerp-local PostgreSQL service.
async function prepareReceiptExercise(url: string) {
  const temporary = await createTemporaryConcurrencyDatabase({
    repositoryRoot: resolve(process.cwd(), '..'), sourceDatabaseUrl: url, migrateEmptySchema: true,
  });
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = temporary.databaseUrl;
  let server: ReturnType<express.Express['listen']> | undefined;
  let db: import('@prisma/client').PrismaClient | undefined;
  try {
    const { prisma }: typeof import('../../lib/prisma') = require('../../lib/prisma');
    db = prisma;
    const [{ name }] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    assert.equal(name, temporary.databaseName);
    assert.match(name, /^sabalanerp_concurrency_[a-f0-9]{16}$/);
    // This test double models a future positive admission in the isolated
    // exercise process only. No release, runtime flag or database grant.
    const path = require.resolve('../customerSemanticCompatibility');
    const policy: typeof import('../customerSemanticCompatibility') = require(path);
    const moduleEntry = require.cache[path]!;
    let admitted = false;
    let training = false;
    moduleEntry.exports = { ...policy, hasCustomerSemanticReleaseIdentity: () => training, async requireCustomerSourceSharesWithin(tx: Prisma.TransactionClient, op?: import('../customerSemanticCompatibility').CustomerSourceShareOperation) {
      if (!(admitted && op === 'receipt-cancellation') && !(training && (op === undefined || op === 'other' || op === 'single-cheque-receipt' || op === 'single-cheque-lifecycle'))) return policy.requireCustomerSourceSharesWithin(tx, op);
      const [row] = await tx.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
      assert.equal(row.name, name);
    } };
    const { workspace, router } = (() => {
      try { return {
        workspace: require('../accountingCustomerWorkspace') as typeof import('../accountingCustomerWorkspace'),
        router: (require('../../routes/accountingLedger') as typeof import('../../routes/accountingLedger')).default,
      }; }
      finally { moduleEntry.exports = policy; }
    })();
    const { customerFinanceData }: typeof import('./customerFinanceFixture') = require('./customerFinanceFixture');
    const f = await customerFinanceData(prisma);
    const id = await f.customer();
    await prisma.crmCustomer.update({ where: { id: id.slice('customer:'.length) },
      data: { firstName: 'تمرین حسابداری', lastName: '· اطلاعات آزمایشی' } });
    const { createAuthoritativeSession }: typeof import('../identitySessionService') = require('../identitySessionService');
    await prisma.user.create({ data: { id: f.actor.id, username: f.actor.id, email: 'receipt@example.invalid',
      password: 'not-a-login', firstName: 'Test', lastName: 'Accountant', role: 'ADMIN' } });
    await prisma.workspacePermission.create({ data: { userId: f.actor.id, workspace: 'accounting', permissionLevel: 'admin' } });
    const session = await createAuthoritativeSession(prisma, f.actor.id, {});
    const app = express();
    app.use(express.json(), router);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/customer-accounts/' + encodeURIComponent(id);
    const headers = { 'content-type': 'application/json', cookie: 'sabalan_session=' + session.token };
    const send = (payload: unknown) => fetch(base + '/treasury', { method: 'POST', headers,
      body: JSON.stringify(payload, (key, value) => key === 'actor' ? undefined : typeof value === 'bigint' ? value.toString() : value) });
    const read = () => workspace.readCustomerWorkspace(f.db, { id, asOf: new Date(), userId: f.actor.id });
    await workspace.recordCustomerAccountOperation(f.db, id, { ...f.common, kind: 'DEBIT', amountRials: 280000n, idempotencyKey: randomUUID() });
    const post = (input: Parameters<typeof workspace.recordCustomerWorkspaceTreasury>[2]) => workspace.recordCustomerWorkspaceTreasury(f.db, id, input);
    const receive = () => post({ ...f.common, kind: 'RECEIPT', amountRials: 500000000n, financialAccountId: f.financial.id,
      bankLedgerId: f.bank.id, allocations: [], idempotencyKey: randomUUID() });
    const receipt = await receive();
    return { f, id, workspace, read, receive, receipt, send, post, headers, base, sessionId: session.session.id,
      admitCancellation: () => { admitted = true; }, admitTraining: () => { admitted = training = true; }, close };
  } catch (error) { await close(); throw error; }

  async function close() {
    if (server) { server.closeAllConnections(); await new Promise<void>(done => server!.close(() => done())); }
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    try { await db?.$disconnect(); } finally { await temporary.cleanup(); }
  }
}

export async function withReceiptExercise(url: string, exercise: (setup: Awaited<ReturnType<typeof prepareReceiptExercise>>) => Promise<void>) {
  const setup = await prepareReceiptExercise(url);
  try { await exercise(setup); } finally { await setup.close(); }
}
