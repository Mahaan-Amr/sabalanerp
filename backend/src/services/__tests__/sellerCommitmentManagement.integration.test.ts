import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import { readCommitmentDetails, readCommitments, saveTarget } from '../sellerCommitments/service';
import * as management from '../sellerCommitments/management';
import { commitmentProviders } from '../sellerCommitments/providers';
import { persianMonthKey } from '../sellerCommitments/month';

const url = process.env.LOCAL_QA_DATABASE_URL || 'postgresql://postgres:sabalanerp-local-only@127.0.0.1:55432/sabalanerp?connection_limit=4&pool_timeout=10';
const location = new URL(url);
assert.ok(['localhost','127.0.0.1','postgres'].includes(location.hostname) && /^\/(?:sabalanerp|sab520_qa_\d+)$/.test(location.pathname));
const metric = 'FINALIZED_CONTRACT';
const month = persianMonthKey(new Date());

test('a bulk assignment creates independent targets and replaces only the selected conflict', async () => {
  const db = new PrismaClient({datasources: {db: {url}}});
  const [actor, first, second, third, outside] = Array.from({length: 5}, () => randomUUID());
  const ids = [actor, first, second, third, outside];
  const departmentId = randomUUID();
  const customerId = randomUUID();
  const access = {userId: actor, role: 'USER', departmentId, canManage: true, canCompany: false};
  const personal = (userId: string) => ({...access, userId, canManage: false});
  try {
    await db.department.create({data: {id: departmentId, name: departmentId, namePersian: departmentId}});
    for (const id of ids) {
      await db.user.create({data: {id, username: id, email: id + '@example.invalid', firstName: 'فروشنده', lastName: id,
        password: 'unused', departmentId: id === outside ? null : departmentId,
        workspacePermissions: {create: {workspace: 'sales', permissionLevel: id === actor ? 'admin' : 'view'}}}});
    }
    const original = {month, metric, expectedRevision: 0, targetToman: '9'};
    for (const sellerId of [first,second]) {
      await saveTarget(db, access, {...original, sellerId, requestId: randomUUID()});
    }
    // A provider installed for this test process exercises assignment independently of the rollout order of other metrics.
    commitmentProviders.TEST_SECOND_METRIC = {label: 'شاخص آزمایشی', evidence: async () => []};
    const command = {month, requestId: randomUUID(), metrics: [{metric, targetToman: '20', sellers: [
      {sellerId: first, expectedRevision: 1}, {sellerId: third, expectedRevision: 0},
    ]}, {metric: 'TEST_SECOND_METRIC', targetToman: '57.25',
      sellers: [first,second,third].map(sellerId => ({sellerId, expectedRevision: 0}))}]};
    await management.saveBulkTargets(db, access, command);
    await management.saveBulkTargets(db, access, command);
    const [mainMetric, otherMetric] = command.metrics;
    for (const changed of [
      [mainMetric],
      [{...mainMetric, sellers: mainMetric.sellers.slice(0, 1)}, otherMetric],
      [{...mainMetric, sellers: [...mainMetric.sellers, {sellerId: second, expectedRevision: 1}]}, otherMetric],
      [{...mainMetric, sellers: [{sellerId: actor, expectedRevision: 0}]}],
    ]) await assert.rejects(management.saveBulkTargets(db, access, {...command, metrics: changed}), {status: 409});
    await management.saveBulkTargets(db, access, {...command, metrics: [otherMetric, {...mainMetric, targetToman: '20.00', sellers: [...mainMetric.sellers].reverse()}]});
    for (const [id, expected] of [[first, ['20','9']], [second, ['9']], [third, ['20']]] as const) {
      const result = await readCommitmentDetails(db, personal(id), {month, metric});
      assert.deepEqual(result.history.map(row => row.targetToman), expected);
    }
    const secondary = await management.compareCommitments(db, access, {month,metric: 'TEST_SECOND_METRIC'});
    assert.deepEqual(secondary.rows.filter(row => row.revision).map(row => row.targetToman), ['57.25','57.25','57.25']);
    const preview = await management.readAssignmentTargets(db, access, {month});
    assert.deepEqual(preview.filter(row => row.metric === metric).map(row => [row.sellerId, row.metric, row.revision, row.targetToman]).sort(),
      [[first,metric,2,'20'], [second,metric,1,'9'], [third,metric,1,'20']].sort());
    await db.crmCustomer.create({data: {id: customerId, firstName: 'مشتری', lastName: departmentId}});
    for (const [sellerId, amount] of [[first,'240'],[second,'90'],[outside,'1000']]) {
      const row = await db.salesContract.create({data: {contractNumber: randomUUID(), customerId, createdBy: sellerId,
        title: departmentId, titlePersian: departmentId, content: '', departmentId, responsibleSellerId: sellerId,
        currency: 'IRR', totalAmount: amount, commercialFlowVersion: 1, commercialRevision: 1,
        salesApprovalRevision: 1, customerAcceptanceRevision: 1, status: 'SIGNED'}});
      await db.accountingAuditLog.create({data: {action: 'COMMERCIAL_CUSTOMER_PAPER_ACCEPTED', actorId: sellerId,
        entityType: 'SalesContract', contractId: row.id, entityId: row.id, afterState: JSON.parse(JSON.stringify(row))}});
    }
    const readStarted = new Date();
    const comparison = await management.compareCommitments(db, access, {month, metric});
    const personalReport = await readCommitments(db, personal(first), {month});
    for (const report of [comparison, personalReport]) assert.ok(report.refreshedAt >= readStarted && report.refreshedAt <= new Date());
    // The outside seller now owns a contract in the manager's department, which grants the existing Sales comparison scope.
    assert.deepEqual(comparison.rows.map(row => row.sellerId).sort(), ids.slice().sort());
    assert.equal(comparison.rows.find(row => row.sellerId === first)?.percentage, 120);
    assert.equal(comparison.rows.find(row => row.sellerId === second)?.actualToman, '9');
    const own = (await readCommitments(db, personal(first), {month})).commitments[0];
    assert.deepEqual(comparison.rows.find(row => row.sellerId === first), own);
    assert.deepEqual(comparison.rows.find(row => row.sellerId === actor), {
      sellerId: actor, metric, actualToman: '0', targetToman: null, percentage: null, revision: 0,
    });
    await assert.rejects(management.compareCommitments(db, personal(first), {month, metric}), {status: 403});
    await assert.rejects(management.readAssignmentTargets(db, personal(first), {month}), {status: 403});
    await assert.rejects(management.saveBulkTargets(db, access, {...command, requestId: randomUUID()}), {status: 409});
    await assert.rejects(management.saveBulkTargets(db, personal(first), command), {status: 403});
    await db.salesContract.updateMany({where: {createdBy: outside, customerId}, data: {responsibleSellerId: first}});
    const forbidden = {...command, metrics: [{metric, targetToman: '21', sellers: [{sellerId: outside, expectedRevision: 0}]}]};
    await assert.rejects(management.saveBulkTargets(db, access, forbidden), {status: 403});
    await assert.rejects(management.saveBulkTargets(db, access, {...command, month: '1400-12'}), {status: 409});
    const racers = ['30','40'].map((targetToman, index) => {
      const sellers = [{sellerId: first, expectedRevision: 2}, {sellerId: third, expectedRevision: 1}];
      return {month, requestId: randomUUID(), metrics: [{metric, targetToman, sellers: index ? sellers.reverse() : sellers}]};
    });
    const results = await Promise.allSettled(racers.map(change => management.saveBulkTargets(db, access, change)));
    const winner = results.findIndex(row => row.status === 'fulfilled');
    assert.ok(winner >= 0);
    const loser = results[1 - winner];
    assert.ok(loser.status === 'rejected' && loser.reason.status === 409);
    await management.saveBulkTargets(db, access, racers[winner]);
    for (const sellerId of [first, third]) {
      const history = (await readCommitmentDetails(db, personal(sellerId), {month, metric})).history;
      assert.deepEqual(history.map(row => row.targetToman), [racers[winner].metrics[0].targetToman, '20', ...(sellerId === first ? ['9'] : [])]);
    }
    const alsoCurrent = {sellerId: second, expectedRevision: 1};
    const stale = {sellerId: first, expectedRevision: 2};
    await assert.rejects(management.saveBulkTargets(db, access, {month, requestId: randomUUID(),
      metrics: [{metric, targetToman: '100', sellers: [alsoCurrent,stale]}]}), {status: 409});
    const preserved = await readCommitmentDetails(db, personal(second), {month, metric});
    assert.deepEqual(preserved.history.map(row => row.targetToman), ['9']);
  } finally {
    delete commitmentProviders.TEST_SECOND_METRIC;
    try {
      await db.sellerCommitmentRevision.deleteMany({where: {sellerId: {in: ids}}});
      await db.accountingAuditLog.deleteMany({where: {actorId: {in: ids}}});
      await db.salesContract.deleteMany({where: {customerId}});
      await db.crmCustomer.deleteMany({where: {id: customerId}});
      await db.workspacePermission.deleteMany({where: {userId: {in: ids}}});
      await db.user.deleteMany({where: {id: {in: ids}}});
      await db.department.deleteMany({where: {id: departmentId}});
    } finally { await db.$disconnect(); }
  }
});
