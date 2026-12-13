import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import express from 'express';
import { createAuthoritativeSession, SESSION_COOKIE } from '../../services/identitySessionService';

const url = new URL(process.env.CONTRACT_RECOVERY_TEST_DATABASE_URL || '');
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.port === '55432' && url.pathname === '/sabalanerp',
  'Existing local Docker database required');
process.env.DATABASE_URL = url.toString();

test('ordinary CRM contact intake and follow-up access', async t => {
  const { default: router } = await import('../crm');
  const { disconnectDatabase } = await import('../../lib/prisma');
  const fixture = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const app = express();
  app.use('/api/crm', express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const actorId = randomUUID();
  const secondActorId = randomUUID();
  let id: string | undefined;

  try {
    await fixture.user.createMany({ data: [actorId, secondActorId].map(id => ({
      id, username: id, email: `${id}@example.invalid`, password: 'not-a-login',
      firstName: 'CRM', lastName: 'Fixture', role: 'USER',
    })) });
    await fixture.featurePermission.createMany({ data: [
      { userId: actorId, workspace: 'crm', feature: 'crm_customers_create', permissionLevel: 'edit' },
      { userId: actorId, workspace: 'crm', feature: 'crm_customers_view', permissionLevel: 'view' },
      { userId: secondActorId, workspace: 'crm', feature: 'crm_customers_create', permissionLevel: 'edit' },
    ] });
    const { token } = await createAuthoritativeSession(fixture, actorId, {});
    const headers = { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` };
    const base = `http://127.0.0.1:${address.port}/api/crm`;
    const name = 'آوا رضایی';
    const digits = String(randomInt(0, 1_000_000_000)).padStart(9, '0');
    const phone = `+98 9${digits.slice(0, 2)} ${digits.slice(2)}`;
    const create = (name: string, phone: string, sessionToken = token) => fetch(`${base}/prospective-contacts`, {
      method: 'POST',
      headers: { ...headers, cookie: `${SESSION_COOKIE}=${sessionToken}` },
      body: JSON.stringify({ name, phone }),
    });
    await t.test('a seller can register a prospective contact with only a name and mobile', async () => {
      const created = await create(name, phone);
      assert.equal(created.status, 201);
      const result = await created.json() as { success: boolean; data: { id: string } };
      id = result.data.id;
      assert.ok(id);
      assert.deepEqual(result, { success: true, data: { id, name, phone: `09${digits}`, relationshipStage: 'IDENTIFIED' } });

      const card = await fetch(`${base}/customers/${id}`, { headers });
      assert.equal(card.status, 200);
      const { data } = await card.json() as { data: { id: string; activityCategory: string | null } };
      assert.equal(data.id, id);
      assert.equal(data.activityCategory, null);

      const contractOptions = await fetch(`${base}/customer-options?id=${id}&purpose=contract`, { headers });
      assert.equal(contractOptions.status, 200);
      assert.deepEqual(await contractOptions.json(), { success: true, data: [] });
    });
    await t.test('the same mobile in local notation returns the existing contact as a duplicate', async () => {
      assert.ok(id);
      const conflict = await create('آوا محمدی', `09${digits}`);
      assert.equal(conflict.status, 409);
      const result = await conflict.json() as { code: string; data: { matches: Array<{ id: string }> } };
      assert.equal(result.code, 'DUPLICATE_CUSTOMER');
      assert.deepEqual(result.data.matches.map(match => match.id), [id]);
    });
    await t.test('simultaneous registrations by different sellers admit one contact and keep its details private', async () => {
      const { token: secondToken } = await createAuthoritativeSession(fixture, secondActorId, {});
      const concurrentPhone = `09${String(randomInt(0, 1_000_000_000)).padStart(9, '0')}`;
      const responses = await Promise.all([create('سارا رضایی', concurrentPhone), create('سارا محمدی', concurrentPhone, secondToken)]);
      assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
      const result = await responses.find(response => response.status === 409)!.json() as { code: string; data: { matches: unknown[] } };
      assert.equal(result.code, 'DUPLICATE_CUSTOMER');
      assert.deepEqual(result.data.matches, []);
    });
    await t.test('a seller with create-only access receives a warning without a customer link', async () => {
      await fixture.featurePermission.createMany({ data: [
        { userId: secondActorId, workspace: 'crm', feature: 'crm_customers_view', permissionLevel: 'none' },
        { userId: secondActorId, workspace: 'crm', feature: 'crm_customers_view_all', permissionLevel: 'none' },
        { userId: secondActorId, workspace: 'sales', feature: 'sales_customers_view', permissionLevel: 'none' },
      ] });
      const { token: secondToken } = await createAuthoritativeSession(fixture, secondActorId, {});
      const mobile = `09${String(randomInt(0, 1_000_000_000)).padStart(9, '0')}`;
      assert.equal((await create('علی کریمی', mobile, secondToken)).status, 201);
      const conflict = await create('علی کریمی', mobile, secondToken);
      assert.equal(conflict.status, 409);
      const result = await conflict.json() as { code: string; data: { matches: unknown[] } };
      assert.equal(result.code, 'DUPLICATE_CUSTOMER');
      assert.deepEqual(result.data.matches, []);
    });
    await t.test('general reports require contact authority and project history follows the assigned seller', async () => {
      assert.ok(id);
      const actorIds = [actorId, secondActorId];
      await fixture.workspacePermission.createMany({ data: actorIds.map(userId => ({ userId, workspace: 'crm', permissionLevel: 'edit' })) });
      await fixture.featurePermission.createMany({ data: actorIds.flatMap(userId => [
        { userId, workspace: 'crm', feature: 'crm_follow_ups_view', permissionLevel: 'view' },
        { userId, workspace: 'crm', feature: 'crm_follow_ups_create', permissionLevel: 'edit' },
      ]) });
      await fixture.featurePermission.create({ data: {
        userId: secondActorId, workspace: 'crm', feature: 'crm_customers_assign_owner', permissionLevel: 'edit',
      } });
      const { token: secondToken } = await createAuthoritativeSession(fixture, secondActorId, {});
      const secondHeaders = { ...headers, cookie: `${SESSION_COOKIE}=${secondToken}` };
      const report = {
        customerId: id, communicationType: 'تماس', workType: 'فروش', happenedAt: new Date().toISOString(),
        summary: 'گفت‌وگو با مشتری', outcome: 'پاسخ داده شد', hasNextAction: false,
      };
      const postReport = (headers: Record<string, string>, potentialProjectId?: string) => fetch(`${base}/follow-ups`, {
        method: 'POST', headers, body: JSON.stringify({ ...report, potentialProjectId }),
      });
      assert.equal((await postReport(secondHeaders)).status, 404);
      assert.equal((await postReport(headers)).status, 201);
      const project = await fixture.crmPotentialProject.create({ data: {
        customerId: id, responsibleSellerId: actorId, title: 'پروژه آزمایشی', workType: 'فروش',
      } });
      const created = await postReport(headers, project.id);
      assert.equal(created.status, 201);
      const { data: projectReport } = await created.json() as { data: { id: string } };
      await fixture.crmPotentialProject.update({ where: { id: project.id }, data: { responsibleSellerId: secondActorId } });

      const list = async (headers: Record<string, string>) => {
        const response = await fetch(`${base}/follow-ups?customerId=${id}`, { headers });
        assert.equal(response.status, 200);
        return (await response.json() as { data: Array<{ id: string }> }).data;
      };
      const previousSellerReports = await list(headers);
      assert.equal(previousSellerReports.length, 1);
      assert.notEqual(previousSellerReports[0].id, projectReport.id);
      assert.deepEqual((await list(secondHeaders)).map(report => report.id), [projectReport.id]);
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    try {
      const actorIds = [actorId, secondActorId];
      await fixture.$transaction(async tx => {
        if (id) {
          await tx.crmTimelineEvent.deleteMany({ where: { customerId: id } });
          await tx.crmFollowUpReport.deleteMany({ where: { customerId: id } });
          await tx.crmPotentialProject.deleteMany({ where: { customerId: id } });
        }
        await tx.crmCustomer.deleteMany({ where: { ownerUserId: { in: actorIds } } });
        await tx.user.deleteMany({ where: { id: { in: actorIds } } });
      });
    } finally {
      await Promise.all([fixture.$disconnect(), disconnectDatabase()]);
    }
  }
});
