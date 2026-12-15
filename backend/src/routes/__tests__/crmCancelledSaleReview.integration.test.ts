import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { PrismaClient } from '@prisma/client';
import { createAuthoritativeSession, SESSION_COOKIE } from '../../services/identitySessionService';

const databaseUrl = new URL(process.env.CONTRACT_RECOVERY_TEST_DATABASE_URL || '');
assert.ok(['127.0.0.1', 'localhost'].includes(databaseUrl.hostname) && databaseUrl.port === '55432'
  && databaseUrl.pathname === '/sabalanerp' && /^qa_crm_[a-z0-9_]+$/.test(databaseUrl.searchParams.get('schema') ?? ''),
'Isolated CRM schema on the existing local PostgreSQL service required');
process.env.DATABASE_URL = databaseUrl.toString();

test('cancellation of the only qualifying sale queues an unassessed contact for an audited manager decision', async () => {
  const { default: router } = await import('../crm');
  const { disconnectDatabase } = await import('../../lib/prisma');
  const fixture = new PrismaClient({ datasources: { db: { url: databaseUrl.toString() } } });
  const app = express();
  app.use('/api/crm', express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const marker = `crm-cancel-qa-${randomUUID()}`;
    const manager = await fixture.user.create({ data: {
      username: marker, email: `${marker}@example.invalid`, password: 'not-a-login',
      firstName: 'مدیر', lastName: 'آزمون', role: 'ADMIN',
    } });
    const department = await fixture.department.create({ data: { name: marker, namePersian: marker } });
    const contact = await fixture.crmCustomer.create({ data: {
      firstName: 'آوا', lastName: 'رضایی', createdBy: manager.id,
    } });
    const sale = await fixture.salesContract.create({ data: {
      contractNumber: marker, title: 'QA', titlePersian: 'آزمون', content: 'QA',
      customerId: contact.id, departmentId: department.id, createdBy: manager.id,
      responsibleSellerId: manager.id, status: 'CANCELLED', totalAmount: 1000,
      commercialFlowVersion: 1, commercialRevision: 3, salesApprovalRevision: 3, customerAcceptanceRevision: 3,
      signatures: { cancellation: { previousStatus: 'SIGNED', at: new Date().toISOString() } },
    } });

    const { token } = await createAuthoritativeSession(fixture, manager.id, {});
    const headers = { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` };
    const endpoint = `http://127.0.0.1:${address.port}/api/crm/cancelled-sale-relationship-reviews`;
    const pending = async () => {
      const response = await fetch(`${endpoint}?customerId=${contact.id}`, { headers });
      assert.equal(response.status, 200);
      return (await response.json() as { data: Array<{ id: string; relationshipStageVersion: number }> }).data;
    };
    assert.deepEqual((await pending()).map(row => row.id), [contact.id]);
    const [queued] = await pending();
    const command = () => fetch(`${endpoint}/${contact.id}`, {
      method: 'POST', headers,
      body: JSON.stringify({ assessedStage: 'POTENTIAL', relationshipStageVersion: queued.relationshipStageVersion }),
    });
    const attempts = await Promise.all([command(), command()]);
    assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409]);
    assert.deepEqual(await pending(), []);
    assert.equal((await fixture.crmCustomer.findUniqueOrThrow({ where: { id: contact.id } })).relationshipStage, 'POTENTIAL');
    assert.equal((await fixture.salesContract.findUniqueOrThrow({ where: { id: sale.id } })).status, 'CANCELLED');
    const audit = await fixture.crmTimelineEvent.findMany({
      where: { customerId: contact.id, eventType: 'cancelled_sale_relationship_review' },
    });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actorId, manager.id);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await Promise.all([fixture.$disconnect(), disconnectDatabase()]);
  }
});
