import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import { seedHistoricalAccountingRead } from './partnerAccountingHistoricalReadSeed';
import { buildCaseCommitmentEvent } from '../partnerSales/cases/events';
import { finalizedContracts } from '../sellerCommitments/finalizedContracts';
import { commitmentMonth } from '../sellerCommitments/month';
import { readCommitments, saveTarget, readCommitmentDetails } from '../sellerCommitments/service';
import { evaluateTeamGoalMetric } from '../sellerGoals/metrics';

const url = process.env.LOCAL_QA_DATABASE_URL || 'postgresql://postgres:sabalanerp-local-only@127.0.0.1:55432/sabalanerp?connection_limit=4&pool_timeout=10';
const location = new URL(url);
assert.ok(['127.0.0.1','localhost','postgres'].includes(location.hostname) && /^\/(?:sabalanerp|sab520_qa_\d+)$/.test(location.pathname));
process.env.DATABASE_URL = url;

test('a committed Partner case contributes the evidenced Sabalan price once across its two sales records', async () => {
  const db = new PrismaClient({datasources: {db: {url}}});
  const rollback = new Error('end Partner fixture');
  try {
    await assert.rejects(db.$transaction(async tx => {
      const snapshot = new Proxy(tx, {get(target,key,receiver) {
        return key === '$transaction' ? (work: (client: typeof tx) => unknown) => work(tx) : Reflect.get(target,key,receiver);
      }}) as unknown as PrismaClient;
      const {fixture: {row}, actorId} = await seedHistoricalAccountingRead(snapshot);
      const when = new Date('2026-10-01T10:00:00Z');
      await tx.workspacePermission.create({data: {userId: actorId, workspace: 'accounting', permissionLevel: 'view'}});
      const event = buildCaseCommitmentEvent({owner: {caseId: row.id, revision: 1, integrityHash: row.integrityHash},
        recordedAt: when.toISOString(), effectiveDate: '2026-10-01', actorId, eventId: 'historical-commit-event', commandId: randomUUID(),
        correlationId: randomUUID(), trigger: 'SIGNED', internalRecordId: row.internalRecordId,
        salesCreditOwnerId: actorId, sabalanNetAmount: {currency: 'IRR', amount: '12345678901.23456789012'}});
      await tx.partnerCaseEvent.create({data: {id: event.eventId, type: event.type, caseId: row.id, caseRevision: 1,
        integrityHash: row.integrityHash, sequence: 1, commandId: event.commandId, correlationId: event.correlationId,
        actorId, recordedAt: when, effectiveDate: when, evidence: {publicEvent: event}}});
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'origin'");
      const query = {month: '1405-07', metric: 'FINALIZED_CONTRACT'};
      await tx.sellerCommitmentRevision.create({data: {...query, sellerId: actorId, actorId, requestId: randomUUID(), revision: 1, targetToman: 200}});
      const admin = {userId: actorId, role: 'ADMIN', canCompany: true, canManage: true};
      const {evidence} = await readCommitmentDetails(snapshot, admin, query);
      assert.deepEqual(evidence.map(item => [item.id,item.reference,item.amountToman]), [[event.eventId,row.internalRecord.recordNumber,'1234567890.123456789012']]);
      await tx.user.update({where: {id: actorId}, data: {isActive: false}});
      const month = commitmentMonth(query.month);
      const access = {teamDepartmentId: 'historical-department', teamSellerIds: new Set([actorId, row.profile.userId])};
      const team = {db: tx, sellerId: actorId, access, month};
      assert.deepEqual((await finalizedContracts(team)).map(item => item.amountToman.toFixed()), ['1234567890.123456789012']);
      assert.deepEqual(await finalizedContracts({...team, access: {...access, teamDepartmentId: 'other-department'}}), []);
      assert.equal((await evaluateTeamGoalMetric('FINALIZED_CONTRACT', {saleKind: 'PARTNER'}, {
        db: tx, access, start: month.start, end: month.end,
      }, [...access.teamSellerIds])).actual, '1234567890.123456789012');
      await tx.contractLifecycleRequest.create({data: {contractId: row.customerContractId,
        contractNumberSnapshot: row.customerContract.contractNumber, kind: 'DELETE', status: 'EXECUTED',
        reason: 'Archived test case', requestedBy: actorId, executedAt: when}});
      assert.deepEqual(await finalizedContracts(team), []);
      throw rollback;
    }, {timeout: 30000}), error => error === rollback);
  } finally { await db.$disconnect(); }
});

test('a manager assigns an individual target and the seller reads it for the same Persian month', async () => {
  const db = new PrismaClient({datasources: {db: {url}}});
  const sellerId = randomUUID();
  const managerId = randomUUID();
  try {
    const manager = await db.user.create({data: {id: managerId, username: managerId, email: managerId + '@example.invalid',
      role: 'ADMIN', password: 'unused', firstName: 'مدیر', lastName: 'آزمون'}});
    await db.user.create({data: {id: sellerId, username: sellerId, firstName: 'فروشنده', lastName: 'آزمون', email: sellerId + '@example.invalid', password: 'unused'}});
    await db.workspacePermission.create({data: {userId: sellerId, workspace: 'sales', permissionLevel: 'view'}});
    const management = {userId: manager.id, role: manager.role, canCompany: true, canManage: true};
    const seller = {userId: sellerId, role: 'USER', canCompany: false, canManage: false};
    const {month} = await readCommitments(db, seller, {});
    const command = {month, sellerId, metric: 'FINALIZED_CONTRACT', targetToman: '20000000000', expectedRevision: 0, requestId: randomUUID()};
    await saveTarget(db, management, command);
    const personal = await readCommitments(db, seller, {});
    assert.deepEqual(personal.commitments, [{sellerId, metric: 'FINALIZED_CONTRACT', targetToman: '20000000000', actualToman: '0', percentage: 0, revision: 1}]);
    // An identical retry is a replay. Competing replacements must observe the current revision.
    await saveTarget(db, management, command);
    const changes = ['20000000001','20000000002'].map(targetToman => ({...command, targetToman,
      expectedRevision: 1, requestId: randomUUID()}));
    const race = await Promise.allSettled(changes.map(change => saveTarget(db, management, change)));
    assert.deepEqual(race.map(row => row.status).sort(), ['fulfilled', 'rejected']);
    const loser = race.find(row => row.status === 'rejected') as PromiseRejectedResult;
    assert.equal(loser.reason.status, 409);
    const detail = await readCommitmentDetails(db, seller, command);
    assert.deepEqual(detail.history.map(row => row.revision), [2,1]);
    await assert.rejects(saveTarget(db, management, {...command, requestId: randomUUID(), month: '1400-12'}), {status: 409});
    const future = String(Number(month.slice(0,4)) + 1) + '-01';
    await saveTarget(db, management, {...command, requestId: randomUUID(), month: future});
    assert.equal((await readCommitments(db, seller, {month: future})).commitments[0].revision, 1);
    await assert.rejects(saveTarget(db, {...management, canCompany: false, departmentId: 'other-department'}, command), {status: 403});
    await assert.rejects(saveTarget(db, seller, command), {status: 403});
    await assert.rejects(readCommitments(db, seller, {sellerId: managerId}), {status: 403});
    await assert.rejects(readCommitmentDetails(db, seller, {...command, sellerId: managerId}), {status: 403});
  } finally {
    try {
      await db.sellerCommitmentRevision.deleteMany({where: {sellerId}});
      await db.workspacePermission.deleteMany({where: {userId: sellerId}});
      await db.user.deleteMany({where: {id: {in: [sellerId, managerId]}}});
    } finally { await db.$disconnect(); }
  }
});

test('finality at Tehran midnight credits the frozen agreement once, including activity before the target was assigned', async () => {
  const db = new PrismaClient({datasources: {db: {url}}});
  const rollback = new Error('end isolated fixture');
  try {
    await assert.rejects(db.$transaction(async tx => {
      const id = randomUUID();
      const department = await tx.department.create({data: {name: id, namePersian: id}});
      const user = await tx.user.create({data: {username: id, email: id + '@example.invalid', firstName: 'فروشنده', lastName: 'آزمون',
        password: 'unused', departmentId: department.id, workspacePermissions: {create: {workspace: 'sales', permissionLevel: 'view'}}}});
      const customer = await tx.crmCustomer.create({data: {firstName: 'مشتری', lastName: 'آزمون'}});
      const seller = {userId: user.id, role: user.role, departmentId: department.id, canManage: false, canCompany: false};
      const query = {month: '1404-01', metric: 'FINALIZED_CONTRACT'};
      await tx.sellerCommitmentRevision.create({data: {...query, sellerId: user.id, actorId: user.id, requestId: id,
        targetToman: '20000000000', revision: 1, createdAt: new Date('2025-04-04T06:00:00Z')}});
      const fixture = async (label: string, instants: string[], customerRevision: number) => {
        const row = await tx.salesContract.create({data: {contractNumber: id + label, title: label, titlePersian: label, content: '',
          customerId: customer.id, departmentId: department.id, createdBy: user.id, responsibleSellerId: user.id,
          totalAmount: '240000000000', currency: 'RIAL', commercialFlowVersion: 1, commercialRevision: 2,
          salesApprovalRevision: 2, customerAcceptanceRevision: customerRevision, status: 'SIGNED',
          firstFinancialRecordAt: new Date('2025-05-01T10:00:00Z')}});
        for (const instant of instants) await tx.accountingAuditLog.create({data: {
          action: 'COMMERCIAL_CUSTOMER_PAPER_ACCEPTED', actorId: user.id, entityType: 'SalesContract', entityId: row.id,
          contractId: row.id, createdAt: new Date(instant), afterState: JSON.parse(JSON.stringify(row)),
        }});
        return row;
      };
      const included = await fixture('at', ['2025-03-20T20:30:00Z', '2025-04-01T00:00:00Z'], 2);
      await fixture('previous', ['2025-03-20T20:29:59.999Z','2025-04-02T00:00:00Z'], 2);
      await fixture('stale', ['2025-03-25T10:00:00Z'], 1);
      await fixture('next', ['2025-04-20T20:30:00Z'], 2);
      const snapshot = {$transaction: (work: (client: typeof tx) => unknown) => work(tx)} as unknown as PrismaClient;
      const summary = await readCommitments(snapshot, seller, query);
      assert.equal(summary.locked, true);
      assert.equal(summary.commitments[0].actualToman, '24000000000');
      assert.equal(summary.commitments[0].percentage, 120);
      const {evidence} = await readCommitmentDetails(snapshot, seller, query);
      assert.deepEqual(evidence.map(row => [row.reference,row.amountToman,row.occurredAt.toISOString()]),
        [[included.contractNumber, '24000000000','2025-03-20T20:30:00.000Z']]);
      throw rollback;
    }, {timeout: 20000}), error => error === rollback);
  } finally { await db.$disconnect(); }
});
