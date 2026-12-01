import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import { readCommitmentDetails, readCommitments, saveTarget } from '../sellerCommitments/service';
import * as management from '../sellerCommitments/management';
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
    const command = {month, requestId: randomUUID(), metrics: [{metric, targetToman: '20', sellers: [
      {sellerId: first, expectedRevision: 1}, {sellerId: third, expectedRevision: 0},
    ]}]};
    await management.saveBulkTargets(db, access, command);
    await management.saveBulkTargets(db, access, command);
    for (const [id, expected] of [[first, ['20','9']], [second, ['9']], [third, ['20']]] as const) {
      const result = await readCommitmentDetails(db, personal(id), {month, metric});
      assert.deepEqual(result.history.map(row => row.targetToman), expected);
    }
    const preview = await management.readAssignmentTargets(db, access, {month});
    assert.deepEqual(preview.map(row => [row.sellerId, row.metric, row.revision, row.targetToman]).sort(),
      [[first,metric,2,'20'], [second,metric,1,'9'], [third,metric,1,'20']].sort());
    const comparison = await management.compareCommitments(db, access, {month, metric});
    assert.deepEqual(comparison.rows.map(row => row.sellerId).sort(), [actor,first,second,third].sort());
    const own = (await readCommitments(db, personal(first), {month})).commitments[0];
    assert.deepEqual(comparison.rows.find(row => row.sellerId === first), own);
    assert.deepEqual(comparison.rows.find(row => row.sellerId === actor), {
      sellerId: actor, metric, actualToman: '0', targetToman: null, percentage: null, revision: 0,
    });
    await assert.rejects(management.compareCommitments(db, personal(first), {month, metric}), {status: 403});
    await assert.rejects(management.readAssignmentTargets(db, personal(first), {month}), {status: 403});
    await assert.rejects(management.saveBulkTargets(db, access, {...command, requestId: randomUUID()}), {status: 409});
    await assert.rejects(management.saveBulkTargets(db, personal(first), command), {status: 403});
    const forbidden = {...command, metrics: [{metric, targetToman: '21', sellers: [{sellerId: outside, expectedRevision: 0}]}]};
    await assert.rejects(management.saveBulkTargets(db, access, forbidden), {status: 403});
    await assert.rejects(management.saveBulkTargets(db, access, {...command, month: '1400-12'}), {status: 409});
  } finally {
    try {
      await db.sellerCommitmentRevision.deleteMany({where: {sellerId: {in: ids}}});
      await db.workspacePermission.deleteMany({where: {userId: {in: ids}}});
      await db.user.deleteMany({where: {id: {in: ids}}});
      await db.department.deleteMany({where: {id: departmentId}});
    } finally { await db.$disconnect(); }
  }
});
