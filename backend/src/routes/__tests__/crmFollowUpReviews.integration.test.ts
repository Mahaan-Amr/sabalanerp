import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import express from 'express';
import { createAuthoritativeSession, SESSION_COOKIE } from '../../services/identitySessionService';

const url = new URL(process.env.CONTRACT_RECOVERY_TEST_DATABASE_URL || '');
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.port === '55432'
  && url.pathname === '/sabalanerp' && /^qa_crm_review_[a-f0-9]{32}$/.test(url.searchParams.get('schema') || ''),
'The existing local Docker database and a dedicated review test schema are required');
process.env.DATABASE_URL = url.toString();

test('ordinary CRM reports remain actionable while awaiting auditable review', async () => {
  const { default: router } = await import('../crm');
  const { disconnectDatabase } = await import('../../lib/prisma');
  const fixture = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const app = express();
  app.use('/api/crm', express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}/api/crm`;
  const ids = { author: randomUUID(), manager: randomUUID(), outsider: randomUUID(), admin: randomUUID() };
  const customerId = randomUUID();
  const projectId = randomUUID();

  try {
    await fixture.user.createMany({ data: Object.entries(ids).map(([name, id]) => ({
      id, username: id, email: `${id}@example.invalid`, password: 'not-a-login',
      firstName: 'CRM', lastName: name, role: name === 'admin' ? 'ADMIN' : 'USER',
    })) });
    await fixture.workspacePermission.createMany({ data: [
      { userId: ids.author, workspace: 'crm', permissionLevel: 'edit' },
      { userId: ids.manager, workspace: 'crm', permissionLevel: 'view' },
      { userId: ids.outsider, workspace: 'crm', permissionLevel: 'edit' },
    ] });
    await fixture.featurePermission.create({ data: {
      userId: ids.manager, workspace: 'crm', feature: 'crm_potential_projects_reassign', permissionLevel: 'edit',
    } });
    await fixture.crmCustomer.create({ data: {
      id: customerId, firstName: 'نگار', lastName: 'احمدی', ownerUserId: ids.author,
    } });
    await fixture.crmPotentialProject.create({ data: {
      id: projectId, customerId, responsibleSellerId: ids.author, title: 'پروژه آزمایشی', workType: 'فروش',
    } });
    const sessions = Object.fromEntries(await Promise.all(Object.entries(ids).map(async ([name, id]) =>
      [name, (await createAuthoritativeSession(fixture, id, {})).token])));
    const request = async (actor: keyof typeof ids, path: string, body?: unknown) => {
      const response = await fetch(`${base}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${sessions[actor]}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, ...(await response.json() as { data?: any; code?: string }) };
    };
    const reportFields = {
      customerId, communicationType: 'تماس تلفنی', workType: 'سایر', happenedAt: new Date().toISOString(),
      summary: 'گفت‌وگو با مشتری', outcome: 'پاسخ داده شد',
    };
    const legacy = await fixture.crmFollowUpReport.create({ data: {
      ...reportFields, sellerId: ids.author, hasNextAction: false,
    } });
    const created = await request('author', '/follow-ups', {
      ...reportFields, potentialProjectId: projectId, hasNextAction: true, nextAction: {
        title: 'پیگیری پیشنهاد', communicationType: 'تماس تلفنی',
        dueAt: new Date(Date.now() + 86400000).toISOString(), instructions: 'قیمت پیشنهادی را پیگیری کنید.',
      },
    });
    assert.equal(created.status, 201);
    const reportId = created.data.id;
    assert.ok(created.data.nextAction);
    const queuePath = `/follow-ups?review=pending&customerId=${customerId}`;
    const reportPath = `/follow-ups/${reportId}`;
    assert.equal((await request('author', queuePath)).status, 403);
    assert.equal((await request('outsider', reportPath)).status, 404);
    const pending = await request('manager', queuePath);
    assert.equal(pending.status, 200);
    assert.deepEqual(pending.data.map(({ id }: { id: string }) => id), [reportId]);
    const report = await request('manager', reportPath);
    assert.equal(report.data.revision, 1);
    assert.equal(report.data.reviewStatus, 'PENDING');
    assert.equal(report.data.customer.relationshipStage, null);
    assert.equal((await request('author', `${reportPath}/reviews`, { revision: 1 })).status, 403);
    assert.equal((await request('manager', `${reportPath}/reviews`, {
      revision: 1, assessedStage: 'ACTUAL_CUSTOMER',
    })).status, 400);
    const decisions = await Promise.all(['manager', 'admin'].map(actor =>
      request(actor as 'manager' | 'admin', `${reportPath}/reviews`, { revision: 1 })));
    assert.deepEqual(decisions.map(({ status }) => status).sort(), [201, 409]);
    assert.deepEqual((await request('manager', queuePath)).data, []);
    assert.equal((await request('manager', `/follow-ups/${legacy.id}`)).data.reviewStatus, 'UNREVIEWED');
    assert.equal((await request('outsider', `${reportPath}/corrections`, { revision: 1, text: 'تاریخ پیگیری تغییر کرد' })).status, 404);
    assert.equal((await request('author', `${reportPath}/corrections`, { revision: 1, text: 'نتیجه پیگیری تکمیل شد' })).status, 201);
    assert.equal((await request('manager', `${reportPath}/reviews`, { revision: 1 })).status, 409);
    assert.deepEqual((await request('manager', queuePath)).data.map(({ id }: { id: string }) => id), [reportId]);
    assert.equal((await request('admin', `/follow-ups/${legacy.id}/reviews`, {
      revision: 0, assessedStage: 'IDENTIFIED', applyToRelationship: true, relationshipStageVersion: 0,
    })).status, 201);
    assert.equal((await request('manager', `${reportPath}/reviews`, {
      revision: 2, assessedStage: 'POTENTIAL', applyToRelationship: true, relationshipStageVersion: 0,
    })).status, 409);
    assert.equal((await request('manager', `${reportPath}/reviews`, { revision: 2, assessedStage: 'POTENTIAL' })).status, 201);
    const history = (await request('manager', reportPath)).data;
    assert.equal(history.summary, reportFields.summary);
    assert.equal(history.nextAction.id, created.data.nextAction.id);
    assert.equal(history.seller.id, ids.author);
    assert.equal(history.customer.relationshipStage, 'IDENTIFIED');
    assert.equal(history.reviewStatus, 'REVIEWED');
    assert.deepEqual(history.corrections.map(({ revision, text, author }: any) => [revision, text, author.id]),
      [[2, 'نتیجه پیگیری تکمیل شد', ids.author]]);
    assert.equal(history.reviews[0].assessedStage, null);
    assert.equal(history.reviews[1].assessedStage, 'POTENTIAL');
    assert.equal(history.reviews[1].appliedToRelationship, false);
    assert.equal(history.reviews[1].reviewer.id, ids.manager);
    assert.ok(!Number.isNaN(Date.parse(history.reviews[1].createdAt)));

    await fixture.crmPotentialProject.update({ where: { id: projectId }, data: { responsibleSellerId: ids.outsider } });
    assert.equal((await request('author', reportPath)).status, 404);
    assert.equal((await request('outsider', reportPath)).status, 200);
    assert.equal((await request('outsider', `${reportPath}/corrections`, {
      revision: 2, text: 'تاریخ پیگیری تغییر کرد',
    })).status, 403);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    // The local harness drops this dedicated schema after the test runner closes all connections.
    await Promise.all([fixture.$disconnect(), disconnectDatabase()]);
  }
});
