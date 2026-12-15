import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import express from 'express';
import { createAuthoritativeSession, SESSION_COOKIE } from '../../services/identitySessionService';

const url = new URL(process.env.CONTRACT_RECOVERY_TEST_DATABASE_URL || '');
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.port === '55432' && url.pathname === '/sabalanerp'
  && /^qa_\w+$/.test(url.searchParams.get('schema') ?? ''), 'Existing local Docker database with an isolated qa_ schema required');
process.env.DATABASE_URL = url.toString();

test('ordinary first sale keeps its CRM identity and only current commercial finality changes its relationship', async t => {
  const { default: router } = await import('../crm');
  const { disconnectDatabase } = await import('../../lib/prisma');
  const { crmRelationshipNeedsReviewAfterCancellationWhere } = await import('../../services/crmFirstSale');
  const { contractConfirmationService } = await import('../../services/contractConfirmationService');
  const { migrateLegacyContractProductGraph } = await import('../../services/contractProductGraphMigration');
  const { approveOrdinarySales, markCustomerAcceptance } = await import('../../services/ordinaryContractLifecycle');
  const fixture = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const app = express();
  app.use('/api/crm', express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}/api/crm`;
  const ownerId = randomUUID();
  const otherSellerId = randomUUID();
  const departmentId = randomUUID();
  let customerId: string | undefined;

  try {
    await fixture.user.createMany({ data: [ownerId, otherSellerId].map(id => ({
      id, username: id, email: `${id}@example.invalid`, password: 'no-login', firstName: 'Sales', lastName: 'Fixture', role: 'USER',
    })) });
    await fixture.department.create({ data: { id: departmentId, name: departmentId, namePersian: departmentId } });
    await fixture.workspacePermission.createMany({ data: [ownerId, otherSellerId].map(userId => ({
      userId, workspace: 'sales', permissionLevel: 'edit',
    })) });
    await fixture.featurePermission.createMany({ data: [ownerId, otherSellerId].flatMap(userId => [
      { userId, workspace: 'sales', feature: 'sales_contracts_create', permissionLevel: 'edit' },
      { userId, workspace: 'sales', feature: 'sales_customers_view', permissionLevel: 'view' },
      { userId, workspace: 'crm', feature: 'crm_customers_create', permissionLevel: 'edit' },
    ]) });
    const cookieFor = async (id: string) => ({
      'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${(await createAuthoritativeSession(fixture, id, {})).token}`,
    });
    const headers = await cookieFor(ownerId);
    const otherSellerHeaders = await cookieFor(otherSellerId);
    const phone = '09123456789';
    const created = await fetch(`${base}/prospective-contacts`, { method: 'POST', headers, body: JSON.stringify({ name: 'آوا رضایی', phone }) });
    assert.equal(created.status, 201);
    customerId = (await created.json() as { data: { id: string } }).data.id;
    const id = customerId;
    const endpoint = `${base}/first-sale-customers/${id}`;
    const getCustomer = async () => {
      const response = await fetch(endpoint, { headers });
      assert.equal(response.status, 200);
      return (await response.json() as { data: { id: string; relationshipStage: string | null; profileReady: boolean; phone: string } }).data;
    };
    const contractData = (suffix: string) => ({
      contractNumber: `${id}-${suffix}`, title: suffix, titlePersian: suffix, content: 'آوا رضایی',
      customerId: id, departmentId, createdBy: ownerId, responsibleSellerId: ownerId,
    });

    await t.test('completes the profile once without creating a Customer or changing the phone', async () => {
      assert.equal((await getCustomer()).profileReady, false);
      assert.equal((await fetch(endpoint, { headers: otherSellerHeaders })).status, 404);
      assert.equal((await fetch(`${base}/customer-options?id=${id}&purpose=first-sale`, { headers }).then(response => response.json()) as
        { data: { profileReady: boolean }[] }).data[0]?.profileReady, false);
      await assert.rejects(fixture.salesContract.create({ data: contractData('incomplete') }), /Prospective contact profile must be completed/);
      const payload = JSON.stringify({ firstName: 'آوا', lastName: 'رضایی', customerType: 'Individual', activityCategory: 'NONE' });
      assert.equal((await fetch(endpoint, { method: 'PUT', headers: otherSellerHeaders, body: payload })).status, 404);
      const project = await fixture.crmPotentialProject.create({ data: {
        customerId: id, title: 'پروژهٔ آماده فروش', workType: 'فروش سنگ پروژه ساختمانی',
        status: 'آماده قرارداد', responsibleSellerId: otherSellerId, createdBy: ownerId,
      } });
      const context = `potentialProjectId=${encodeURIComponent(project.id)}`;
      assert.equal((await fetch(`${endpoint}?${context}`, { headers: otherSellerHeaders })).status, 200);
      assert.equal((await fetch(`${base}/customers/${id}?${context}`, { headers: otherSellerHeaders })).status, 200);
      const contacts = await fetch(`${base}/customer-options?id=${id}&purpose=follow-up`, { headers: otherSellerHeaders });
      const summary = await contacts.json() as { data: Record<string, unknown>[] };
      assert.equal(summary.data[0]?.id, id);
      assert.equal(summary.data[0]?.trustCategory, undefined);
      assert.equal((await fetch(`${endpoint}?${context}`, { method: 'PUT', headers: otherSellerHeaders, body: payload })).status, 200);
      const saves = await Promise.all([1, 2].map(() => fetch(endpoint, { method: 'PUT', headers, body: payload })));
      assert.deepEqual(saves.map(response => response.status), [200, 200]);
      assert.deepEqual(await getCustomer(), { id, relationshipStage: 'IDENTIFIED', profileReady: true, phone,
        name: 'آوا رضایی', firstName: 'آوا', lastName: 'رضایی', customerType: 'Individual', activityCategory: 'NONE',
        companyName: null, nationalCode: null });
      assert.equal(await fixture.crmCustomer.count({ where: { ownerUserId: ownerId } }), 1);
      assert.equal(await fixture.crmTimelineEvent.count({ where: { customerId: id, eventType: 'CUSTOMER_ACTIVITY_CATEGORY_CHANGED' } }), 1);
      const options = await fetch(`${base}/customer-options?id=${id}&purpose=contract`, { headers });
      assert.equal((await options.json() as { data: { id: string }[] }).data[0]?.id, id);
    });

    await t.test('reads current approvals, excludes stale and inactive sales, and restores the pre-sale stage after last cancellation', async () => {
      const cancel = (contractId: string) => fixture.$transaction(tx => contractConfirmationService.cancelContract({
        contractId, requestedBy: ownerId, canCancelApproved: true, transaction: tx,
      }));
      const createModern = async (suffix: string) => {
        const contract = await fixture.salesContract.create({ data: { ...contractData(suffix), commercialFlowVersion: 1, commercialRevision: 1 } });
        const graph = await migrateLegacyContractProductGraph(fixture, { contractId: contract.id, actorId: ownerId, backupReference: 'isolated-qa-fixture' });
        assert.ok(graph.ok);
        return contract.id;
      };
      const modern = await createModern('sales-first');
      const salesApproval = (contractId: string) => fixture.$transaction(tx => approveOrdinarySales(tx, contractId, ownerId, undefined, 1));
      const customerAcceptance = (contractId: string, method: 'DIGITAL' | 'PAPER') => fixture.$transaction(tx => markCustomerAcceptance(tx,
        { contractId, revision: 1, actorId: ownerId, method }));
      assert.equal((await salesApproval(modern)).status, 'PENDING_APPROVAL');
      assert.equal((await getCustomer()).relationshipStage, 'IDENTIFIED');
      assert.equal((await customerAcceptance(modern, 'PAPER')).status, 'SIGNED');
      assert.equal((await getCustomer()).relationshipStage, 'ACTUAL_CUSTOMER');
      const legacy = await fixture.salesContract.create({ data: { ...contractData('legacy'), status: 'PRINTED' } });
      assert.equal((await cancel(modern)).success, true);
      assert.equal((await getCustomer()).relationshipStage, 'ACTUAL_CUSTOMER');
      assert.equal((await cancel(legacy.id)).success, true);
      assert.equal((await getCustomer()).relationshipStage, 'IDENTIFIED');
      const modernCustomerFirst = await createModern('customer-first');
      assert.equal((await customerAcceptance(modernCustomerFirst, 'DIGITAL')).status, 'APPROVED');
      assert.equal((await getCustomer()).relationshipStage, 'IDENTIFIED');
      assert.equal((await salesApproval(modernCustomerFirst)).status, 'SIGNED');
      assert.equal((await getCustomer()).relationshipStage, 'ACTUAL_CUSTOMER');
      await fixture.salesContract.update({ where: { id: modernCustomerFirst }, data: { commercialRevision: 2 } });
      assert.equal((await getCustomer()).relationshipStage, 'IDENTIFIED');
      assert.equal((await getCustomer()).profileReady, true);
      await fixture.crmCustomer.update({ where: { id }, data: { relationshipStage: null } });
      assert.equal((await getCustomer()).relationshipStage, null);
      assert.equal(await fixture.crmCustomer.count({ where: { id, ...crmRelationshipNeedsReviewAfterCancellationWhere(fixture) } }), 1);
      await fixture.salesContract.update({ where: { id: modern }, data: { commercialRevision: 2, status: 'DRAFT' } });
      assert.equal((await getCustomer()).relationshipStage, null);
      await fixture.salesContract.update({ where: { id: modern }, data: { status: 'SIGNED', salesApprovalRevision: 2,
        customerAcceptanceRevision: 2, isInactive: true } });
      assert.equal((await getCustomer()).relationshipStage, null);
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    try {
      if (customerId) {
        await fixture.accountingAuditLog.deleteMany({ where: { actorId: ownerId } });
        await fixture.contractConfirmationAuditLog.deleteMany({ where: { contract: { customerId } } });
        await fixture.contractCancellationNotice.deleteMany({ where: { contract: { customerId } } });
        await fixture.salesReportingEvent.deleteMany({ where: { contract: { customerId } } });
        await fixture.salesContract.deleteMany({ where: { customerId } });
        await fixture.crmTimelineEvent.deleteMany({ where: { customerId } });
        await fixture.crmPotentialProject.deleteMany({ where: { customerId } });
        await fixture.crmCustomer.delete({ where: { id: customerId } });
      }
      await fixture.department.deleteMany({ where: { id: departmentId } });
      await fixture.user.deleteMany({ where: { id: { in: [ownerId, otherSellerId] } } });
    } finally { await Promise.all([fixture.$disconnect(), disconnectDatabase()]); }
  }
});
