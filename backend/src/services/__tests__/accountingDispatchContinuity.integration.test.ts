import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PrismaClient, type Prisma } from '@prisma/client';
import { readAccountingDispatchContinuity, setAccountingDispatchContinuity } from '../accountingDispatchContinuity';

const url = new URL(process.env.DATABASE_URL || 'postgresql://invalid');
const compose = process.env.COMPOSE_PROJECT_NAME === 'sabalanerp-local' && url.hostname === 'postgres' && url.port === '5432';
assert.ok(url.pathname === '/sabalanerp' && (compose || (url.hostname === '127.0.0.1' && url.port === '55432')),
  'This test requires the existing sabalanerp-local database.');

test('switch freezes remaining deadlines, includes newly started contracts, preserves expired contracts and records the operator', async () => {
  const db = new PrismaClient();
  const rollback = Symbol('isolated continuity test');
  try {
    await db.$transaction(async tx => {
      const client = new Proxy(tx, { get(target, key, receiver) {
        if (key === '$transaction') return (work: (db: Prisma.TransactionClient) => unknown) => work(tx);
        return Reflect.get(target, key, receiver);
      } }) as unknown as PrismaClient;
      const state = await readAccountingDispatchContinuity(tx);
      assert.equal(state.activatedAt, null);
      const admin = await tx.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true, partnerProfile: null } });
      const regular = await tx.user.create({ data: { email: `${randomUUID()}@example.invalid`, username: randomUUID(),
        password: 'no-login', firstName: 'نمونه', lastName: 'آزمایشی', role: 'USER', isActive: false } });
      const customer = await tx.crmCustomer.findFirstOrThrow({ select: { id: true } });
      const department = await tx.department.findFirstOrThrow({ select: { id: true } });
      const create = (deadline: Date) => tx.salesContract.create({ data: {
        contractNumber: randomUUID(), title: 'QA only', titlePersian: 'آزمون مهلت', content: 'QA only',
        customerId: customer.id, departmentId: department.id, createdBy: admin.id, responsibleSellerId: admin.id,
        commercialFlowVersion: 1, commercialRevision: 1, commercialExpiresAt: deadline, commercialExpiryDays: 10,
      } });
      const ordinary = await create(new Date(Date.now() + 3 * 86_400_000));
      const expired = await create(new Date(Date.now() - 86_400_000));
      await assert.rejects(setAccountingDispatchContinuity(client, { actorId: regular.id, enabled: true, expectedRevision: state.revision }),
        { status: 403 });
      const enabled = await setAccountingDispatchContinuity(client, { actorId: admin.id, enabled: true, expectedRevision: state.revision });
      assert(enabled.activatedAt);
      const paused = await tx.salesContract.findUniqueOrThrow({ where: { id: ordinary.id } });
      assert.equal(paused.commercialExpiresAt, null);
      assert.deepEqual(paused.commercialExpiryPausedAt, enabled.activatedAt);
      assert.deepEqual(paused.commercialExpiryPausedDeadline, ordinary.commercialExpiresAt);
      assert.deepEqual((await tx.salesContract.findUniqueOrThrow({ where: { id: expired.id } })).commercialExpiresAt,
        expired.commercialExpiresAt);
      const createdDuringPause = await create(new Date(Date.now() + 10 * 86_400_000));
      assert.equal(createdDuringPause.commercialExpiresAt, null);
      assert(createdDuringPause.commercialExpiryPausedAt && createdDuringPause.commercialExpiryPausedDeadline);
      assert.equal((await setAccountingDispatchContinuity(client, { actorId: admin.id, enabled: true, expectedRevision: state.revision })).revision,
        enabled.revision);
      await assert.rejects(setAccountingDispatchContinuity(client, { actorId: admin.id, enabled: false, expectedRevision: state.revision }),
        { status: 409 });
      const disabled = await setAccountingDispatchContinuity(client, { actorId: admin.id, enabled: false, expectedRevision: enabled.revision });
      assert.equal(disabled.activatedAt, null);
      for (const row of [paused, createdDuringPause]) {
        const resumed = await tx.salesContract.findUniqueOrThrow({ where: { id: row.id } });
        const remaining = row.commercialExpiryPausedDeadline!.getTime() - row.commercialExpiryPausedAt!.getTime();
        assert(Math.abs(resumed.commercialExpiresAt!.getTime() - disabled.updatedAt.getTime() - remaining) < 2000);
        assert.equal(resumed.commercialExpiryPausedAt, null);
      }
      assert.ok(await tx.accountingAuditLog.findFirst({ where: {
        entityType: 'AccountingDispatchContinuity', action: 'ACCOUNTING_DISPATCH_CONTINUITY_DISABLED', actorId: admin.id,
      } }));
      throw rollback;
    }, { maxWait: 10_000, timeout: 20_000 });
  } catch (error) {
    if (error !== rollback) throw error;
  } finally { await db.$disconnect(); }
});
