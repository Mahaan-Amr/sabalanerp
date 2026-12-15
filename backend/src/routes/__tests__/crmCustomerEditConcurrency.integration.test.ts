import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaClient } from '@prisma/client';
import express from 'express';
import { createAuthoritativeSession, SESSION_COOKIE } from '../../services/identitySessionService';

const url = new URL(process.env.CONTRACT_RECOVERY_TEST_DATABASE_URL || '');
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/sabalanerp',
  'Existing local database required');
const connections = Number(process.env.CRM_TEST_CONNECTIONS || '2');
const applicationName = `crm-edit-test-${process.pid}`;
url.searchParams.set('connection_limit', String(connections));
url.searchParams.set('pool_timeout', '2');
url.searchParams.set('application_name', applicationName);
process.env.DATABASE_URL = url.toString();
url.searchParams.set('application_name', `${applicationName}-fixture`);

test('ordinary CRM customer edits use one connection each and revalidate ownership after locking', async () => {
  const { default: router } = await import('../crm');
  const { disconnectDatabase } = await import('../../lib/prisma');
  const fixture = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const app = express();
  app.use(express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const actorId = randomUUID();
  const nextOwnerId = randomUUID();
  const customerIds = Array.from({ length: connections }, () => randomUUID());
  const patch = { firstName: 'Edited', activityCategory: 'NONE' };

  try {
    await fixture.user.createMany({ data: [actorId, nextOwnerId].map(id => ({
      id, username: id, email: `${id}@example.invalid`, password: 'not-a-login',
      firstName: 'CRM', lastName: 'Fixture', role: 'USER',
    })) });
    await fixture.featurePermission.create({ data: {
      userId: actorId, workspace: 'crm', feature: 'crm_customers_edit', permissionLevel: 'edit',
    } });
    const { token } = await createAuthoritativeSession(fixture, actorId, {});
    await fixture.crmCustomer.createMany({ data: customerIds.map(id => ({
      id, firstName: 'Original', lastName: id, ownerUserId: actorId, activityCategory: 'NONE',
    })) });
    const edit = (id: string) => fetch(`http://127.0.0.1:${address.port}/customers/${id}`, {
      method: 'PUT', headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
      body: JSON.stringify(patch),
    });
    let edits: Promise<Response[]> | undefined;
    try {
      await fixture.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM crm_customers WHERE id = ANY(${customerIds}) FOR UPDATE`;
        edits = Promise.all(customerIds.map(edit));
        const deadline = Date.now() + 3_000;
        const waitForEditors = async (count: number) => {
          do {
            const [state] = await fixture.$queryRaw<Array<{ waiting: number }>>`
              SELECT COUNT(*)::int AS waiting FROM pg_stat_activity
              WHERE application_name = ${applicationName} AND wait_event_type = 'Lock'
                AND query LIKE '%crm_customers%' AND query LIKE '%FOR UPDATE%'`;
            if (state.waiting === count) return;
            await delay(15);
          } while (Date.now() < deadline);
          assert.fail('CRM requests did not reach their customer row locks');
        };
        await waitForEditors(connections);
        await tx.crmCustomer.update({ where: { id: customerIds[0] }, data: { ownerUserId: nextOwnerId } });
      });
    } finally {
      await edits?.catch(() => undefined);
    }
    const responses = await edits!;
    assert.deepEqual(responses.map(response => response.status), [403, ...Array(connections - 1).fill(200)]);
    assert.match((await responses[0].json() as { error: string }).error, /customer does not belong/i);
    for (const response of responses.slice(1)) {
      assert.equal((await response.json() as { data: { firstName: string } }).data.firstName, patch.firstName);
    }
    assert.equal((await fixture.crmCustomer.findUniqueOrThrow({ where: { id: customerIds[0] } })).firstName, 'Original');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    try {
      await fixture.crmCustomer.deleteMany({ where: { id: { in: customerIds } } });
      await fixture.user.deleteMany({ where: { id: { in: [actorId, nextOwnerId] } } });
    } finally {
      await Promise.all([fixture.$disconnect(), disconnectDatabase()]);
    }
  }
});
