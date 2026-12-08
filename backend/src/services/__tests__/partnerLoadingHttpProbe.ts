import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { prisma } from '../../lib/prisma';
import logisticsRouter from '../../routes/logistics';
import guardRouter from '../../routes/canonical-guard-queue';
import { createAuthoritativeSession, SESSION_COOKIE } from '../identitySessionService';
import { createReadyPartnerLoadingDriver } from './partnerLoadingDriverFixture';

// The real mounted router and application-owned client, against only the
// parent's isolated schema. Fixture writes establish identities, not results.
async function main() {
  const url = new URL(process.env.DATABASE_URL || '');
  if (url.hostname !== '127.0.0.1' || url.port !== '55432' ||
      !/^\/sabalanerp_concurrency_[a-f0-9]{16}$/.test(url.pathname)) throw new Error('Isolated local test DB required');
  const actorId = process.env.PARTNER_TEST_ACTOR_ID!;
  const expected = JSON.parse(process.env.PARTNER_TEST_OWNER!);
  try {
    const session = await createAuthoritativeSession(prisma, actorId, { ipAddress: '127.0.0.1', userAgent: 'isolated-334-loading' });
    const app = express(); app.use(express.json()); app.use('/api/logistics', logisticsRouter);
    app.use('/api/security', guardRouter);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const request = async (path: string, method = 'GET', body?: unknown, token = session.token, key = `${expected.caseId}-http-loading`) => {
        const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path.startsWith('/api/') ? path : `/api/logistics${path}`}`, {
          method, headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}`,
            'Idempotency-Key': key, 'X-Correlation-Id': `${expected.caseId}-http-loading` },
          ...(body ? { body: JSON.stringify(body) } : {}) });
        return { status: response.status, body: await response.json() as any };
      };
      const payload = { sourceKind: 'PARTNER_CASE', expected, deliveryId: 'second-delivery',
        reason: 'ثبت بارگیری از مسیر اصلی لجستیک' };
      const created = await request('/loadings', 'POST', payload);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const loadingId = created.body.data.loadingId;
      assert.equal(typeof loadingId, 'string');
      const reopened = await request(`/loadings/${loadingId}`);
      assert.equal(reopened.status, 200, JSON.stringify(reopened.body));
      assert.equal(reopened.body.data.source.recipient.destination, 'محل دوم مشتری');
      assert.equal(reopened.body.data.source.rows[0].plannedQuantity, '0.750');
      assert.equal((await request('/loadings', 'POST', payload)).body.data.loadingId, loadingId);
      const outsiderId = `${expected.caseId}-unscoped-logistics`;
      await prisma.user.create({ data: { id: outsiderId, username: outsiderId, email: `${outsiderId}@example.invalid`,
        password: 'not-a-login', firstName: 'Unscoped', lastName: 'Logistics' } });
      await prisma.workspacePermission.create({ data: { userId: outsiderId, workspace: 'logistics', permissionLevel: 'admin' } });
      // Logistics grants otherwise bridge to company-wide fulfillment. Exercise a
      // workspace administrator whose explicit Case authority excludes this loading.
      for (const action of ['FULFILLMENT_READ', 'FULFILLMENT_WRITE']) {
        const grantId = `${outsiderId}-${action}`;
        await prisma.effectiveActionGrant.create({ data: { id: grantId, principalKind: 'USER', principalId: outsiderId,
          subjectUserId: outsiderId, domain: 'PARTNER', action, rootKind: 'CASE', purpose: 'FULFILLMENT',
          scope: 'PURPOSE_BOUND', boundRootId: `${expected.caseId}-outside-scope`, effect: 'ALLOW',
          grantedBy: actorId, reason: 'isolated fixture for a different Case scope', correlationId: grantId } });
      }
      const outsider = await createAuthoritativeSession(prisma, outsiderId, { ipAddress: '127.0.0.1', userAgent: 'isolated-334-loading' });
      const hidden = await request(`/loadings/${loadingId}`, 'GET', undefined, outsider.token);
      assert.equal(hidden.status, 404, JSON.stringify(hidden.body));
      const list = await request('/loadings', 'GET', undefined, outsider.token);
      assert.equal(list.status, 200, JSON.stringify(list.body));
      assert.equal(JSON.stringify(list.body).includes(loadingId), false, 'an explicit Case denial takes precedence over Logistics workspace permissions');
      const dashboard = await request('/dashboard', 'GET', undefined, outsider.token);
      assert.equal(dashboard.status, 200, JSON.stringify(dashboard.body));
      assert.equal(dashboard.body.data.metrics.drafts, 0, 'dashboard counts are scoped before aggregation');
      for (const attempt of [
        { path: `/loadings/${loadingId}`, method: 'PUT', body: { notes: 'unscoped replacement', lines: [] } },
        { path: `/loadings/${loadingId}/cancel`, method: 'POST', body: { reason: 'unscoped cancellation' } },
        { path: `/loadings/${loadingId}`, method: 'DELETE' },
      ]) {
        const result = await request(attempt.path, attempt.method, attempt.body, outsider.token);
        assert.equal(result.status, 404, `${attempt.method} ${attempt.path}: ${JSON.stringify(result.body)}`);
      }
      assert.equal((await request(`/loadings/${loadingId}`)).body.data.status, 'DRAFT');
      const { driver, vehicle } = await createReadyPartnerLoadingDriver(prisma, actorId, {
        firstName: 'Loading', lastName: 'Fixture', nationalCode: '3340000000', phone: '09120003340',
        plate: '334-test', normalizedPlate: '334test', vehicleType: 'Isolated loading fixture',
      });
      const admission = await request('/api/security/canonical-driver-queue', 'POST', { source: 'EXTERNAL', driverId: driver.id, vehicleId: vehicle.id });
      assert.equal(admission.status, 201, JSON.stringify(admission.body));
      const turnId = admission.body.data.id;
      assert.equal((await request(`/api/security/canonical-driver-queue/${turnId}/available`, 'POST', {})).status, 200);
      const reservePath = `/canonical-driver-queue/${turnId}/reserve`;
      const reservation = { loadingId, expected, reason: 'رزرو راننده برای تحویل مستقیم مشتری پرونده' };
      const deniedReservation = await request(reservePath, 'POST', reservation, outsider.token);
      assert.equal(deniedReservation.status, 404, 'a Case denial prevents reservation of the denied loading');
      const reserved = await request(reservePath, 'POST', reservation);
      assert.equal(reserved.status, 200, JSON.stringify(reserved.body));
      assert.equal(reserved.body.data.status, 'RESERVED_FOR_LOADING');
      const allocationPath = `/loadings/${loadingId}/canonical-allocations/${turnId}`;
      const allocation = { expected, reason: 'تخصیص بخشی از تحویل انتخاب‌شده به راننده',
        lines: [{ sourceKind: 'PARTNER_CASE', productRowId: reopened.body.data.source.rows[0].productRowId,
          quantity: '0.500', unit: reopened.body.data.source.rows[0].unit }] };
      const allocated = await request(allocationPath, 'PUT', allocation);
      assert.equal(allocated.status, 200, JSON.stringify(allocated.body));
      assert.equal(allocated.body.data.lines.length, 1);
      assert.equal(allocated.body.data.lines[0].sourceKind, 'PARTNER_CASE');
      assert.equal(allocated.body.data.lines[0].sourceContractItemId, null);
      assert.equal(allocated.body.data.lines[0].sourceContractId, null);
      assert.equal(allocated.body.data.lines[0].partnerDeliveryId, 'second-delivery');
      assert.equal(Number(allocated.body.data.lines[0].quantity), 0.5);
      const allocationReopened = await request(`/loadings/${loadingId}`);
      assert.equal(allocationReopened.body.data.allocations[0].lines[0].quantity, '0.500',
        'reopening the actual loading retains the driver allocation');
      const finalize = () => request(`/loadings/${loadingId}/finalize`, 'POST', { expected,
        reason: 'نهایی‌سازی تحویل پرونده همکار' }, session.token, `${expected.caseId}-finalize-before-approval`);
      const owner = await prisma.partnerSaleCase.findUniqueOrThrow({ where: { id: expected.caseId } });
      const invoice = await prisma.accountingFinancialRecord.findFirstOrThrow({ where: { sourceId: owner.internalRecordId } });
      let finalizing: ReturnType<typeof finalize> | undefined;
      try {
        await prisma.$executeRaw`UPDATE accounting_financial_records SET metadata = metadata - 'partnerApproval' WHERE id = ${invoice.id}`;
        await prisma.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM partner_operations_controls WHERE id = 'partner-operations' FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM partner_sale_cases WHERE id = ${expected.caseId} FOR UPDATE`;
          finalizing = finalize();
          const deadline = Date.now() + 3000;
          let blocked = false;
          while (Date.now() < deadline) {
            await tx.$queryRaw`SELECT pg_stat_clear_snapshot()::text`;
            const [wait] = await tx.$queryRaw<Array<{ blocked: boolean }>>`
              SELECT EXISTS (
                SELECT 1 FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
                  AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
              ) AS blocked`;
            if (wait.blocked) { blocked = true; break; }
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          assert.equal(blocked, true, 'finalization reached the held Partner root fence');
          const [{ acquired }] = await tx.$queryRaw<Array<{ acquired: boolean }>>`
            SELECT pg_try_advisory_xact_lock(hashtext(${`LOGISTICS_LOADING:${loadingId}`})) AS acquired`;
          assert.equal(acquired, true,
            'finalization must leave the loading lock available to a concurrent authorized Accounting transaction');
        });
      } finally {
        await finalizing;
        await prisma.$executeRaw`UPDATE accounting_financial_records SET metadata = ${JSON.stringify(invoice.metadata)}::jsonb WHERE id = ${invoice.id}`;
      }
      const blockedFinalization = await finalizing!;
      assert.equal(blockedFinalization.status, 409, JSON.stringify(blockedFinalization.body));
      assert.match(blockedFinalization.body.error, /تأیید مالی/,
        'physical allocation cannot finalize without a valid wholesale invoice approval');
      if (process.env.PARTNER_LOADING_LOCK_ORDER_ONLY === '1') {
        console.log('Partner loading lock-order probe passed PostgreSQL advisory ordering and the preapproval guard');
        return;
      }
      assert.equal((await request(allocationPath, 'PUT', { ...allocation, reason: { invalid: true } })).status, 400,
        'malformed audit context is rejected as input, not a technical failure');
      const releasePath = `/canonical-driver-queue/${turnId}/release`;
      const release = { loadingId, reason: 'آزادسازی رزرو پیش از تخصیص بار' };
      assert.equal((await request(releasePath, 'POST', release, outsider.token)).status, 404,
        'a Case denial prevents release of the denied loading reservation');
      await prisma.partnerOperationsControl.update({ where: { id: 'partner-operations' }, data: { operationalPaused: true } });
      try {
        const released = await request(releasePath, 'POST', release);
        assert.equal(released.status, 200, JSON.stringify(released.body));
        assert.equal(released.body.data.status, 'AVAILABLE_FOR_LOADING', 'a pause cannot prevent authorized release of an existing reservation');
      } finally {
        await prisma.partnerOperationsControl.update({ where: { id: 'partner-operations' }, data: { operationalPaused: false } });
      }
      const secondLoading = await request('/loadings', 'POST', payload, session.token, `${expected.caseId}-second-loading`);
      assert.equal(secondLoading.status, 201, JSON.stringify(secondLoading.body));
      const secondLoadingId = secondLoading.body.data.loadingId;
      assert.equal((await request(reservePath, 'POST', { ...reservation, loadingId: secondLoadingId })).status, 200);
      const otherDraft = await request(`/loadings/${secondLoadingId}/canonical-allocations/${turnId}`, 'PUT', allocation);
      assert.equal(otherDraft.status, 200, JSON.stringify(otherDraft.body));
      const retained = await request(`/loadings/${loadingId}`);
      assert.equal(retained.body.data.allocations.length, 0,
        'release removes the prior loading allocation draft before the queue turn is reused');
      const releaseEvents = await prisma.guardDriverQueueEvent.findMany({ where: { turnId, eventType: 'RESERVATION_RELEASED' } });
      assert.equal(releaseEvents.some(event => (event.payload as { removedAllocationDraftCount?: number }).removedAllocationDraftCount === 1), true,
        'the release audit records removal of the prior allocation draft');
      assert.notEqual(otherDraft.body.data.id, allocated.body.data.id);
      const deleted = await request(`/loadings/${secondLoadingId}`, 'DELETE');
      assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
      assert.equal((await prisma.logisticsLoading.findUniqueOrThrow({ where: { id: secondLoadingId } })).status, 'CANCELLED',
        'deleting a draft with Guard history retires it without orphaning the history');
      assert.equal(await prisma.logisticsAllocationDraft.count({ where: { loadingId: secondLoadingId } }), 0);
      const freed = await prisma.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: turnId } });
      assert.equal(freed.status, 'AVAILABLE_FOR_LOADING');
      assert.equal(freed.loadingId, null);
      await prisma.workspacePermission.create({ data: { userId: outsiderId, workspace: 'security', permissionLevel: 'edit' } });
      const guardHistory = () => request(`/api/security/canonical-driver-queue/${turnId}/events`, 'GET', undefined, outsider.token);
      const privateHistory = await guardHistory();
      assert.equal(privateHistory.status, 200, JSON.stringify(privateHistory.body));
      assert.equal(JSON.stringify(privateHistory.body).includes(loadingId), false,
        'clearing the live loading link must not expose private Case IDs through retained queue history');
      assert.equal(JSON.stringify(privateHistory.body).includes(JSON.stringify(expected.caseId)), false);
      const activeQueue = await request('/api/security/canonical-driver-queue', 'GET', undefined, outsider.token);
      assert.equal(activeQueue.body.data.some((turn: { id: string }) => turn.id === turnId), true,
        'the physical driver visit remains visible to Guard independently of private Case association');
      await prisma.effectiveActionGrant.update({ where: { id: `${outsiderId}-FULFILLMENT_READ` }, data: {
        revokedAt: new Date(), revokedBy: actorId, revocationReason: 'isolated Guard scope fixture',
        revocationCorrelationId: `${outsiderId}-replace-read-denial`,
      } });
      await prisma.effectiveActionGrant.create({ data: { id: `${outsiderId}-guard-read`, principalKind: 'USER',
        principalId: outsiderId, subjectUserId: outsiderId, domain: 'PARTNER', action: 'FULFILLMENT_READ', rootKind: 'CASE',
        purpose: 'FULFILLMENT', scope: 'PURPOSE_BOUND', boundRootId: expected.caseId, effect: 'ALLOW', grantedBy: actorId,
        reason: 'isolated Guard scope fixture', correlationId: `${outsiderId}-guard-read` } });
      assert.equal(JSON.stringify((await guardHistory()).body).includes(loadingId), true, 'current Guard and Case authority permit retained association');
      let waiting: ReturnType<typeof guardHistory> | undefined;
      try {
        await prisma.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM partner_operations_controls WHERE id = 'partner-operations' FOR UPDATE`;
          waiting = guardHistory();
          let blocked = false;
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline) {
            await tx.$queryRaw`SELECT pg_stat_clear_snapshot()::text`;
            const waits = await tx.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) FROM pg_stat_activity
              WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'
                AND query LIKE '%partner_operations_controls%'`;
            if (Number(waits[0].count)) { blocked = true; break; }
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          assert.equal(blocked, true, 'Guard history passed route preflight and reached its scoped read lock');
          await tx.workspacePermission.update({ where: { userId_workspace: { userId: outsiderId, workspace: 'security' } }, data: { isActive: false } });
        });
        const revoked = await waiting!;
        assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
        assert.equal(JSON.stringify(revoked.body).includes(loadingId), false,
          'Guard workspace revocation committed during a read wait invalidates private history authority');
      } finally { await waiting; }
      await prisma.workspacePermission.update({ where: { userId_workspace: { userId: outsiderId, workspace: 'security' } }, data: { isActive: true } });
      assert.equal((await request(reservePath, 'POST', reservation)).status, 200);
      for (const operation of ['close-without-loading', 'void']) {
        const denied = await request(`/api/security/canonical-driver-queue/${turnId}/${operation}`, 'POST',
          { reason: 'آزمون منع آزادسازی بدون مجوز پرونده' }, outsider.token);
        assert.equal(denied.status, 403, `${operation} must require Case write authority, not only Guard and Case read access`);
      }
      await prisma.partnerOperationsControl.update({ where: { id: 'partner-operations' }, data: { operationalPaused: true } });
      try {
        const closed = await request(`/api/security/canonical-driver-queue/${turnId}/close-without-loading`, 'POST',
          { reason: 'خروج بدون بار در توقف عملیاتی' });
        assert.equal(closed.status, 200, JSON.stringify(closed.body));
        assert.equal(closed.body.data.status, 'CLOSED_WITHOUT_LOADING');
      } finally { await prisma.partnerOperationsControl.update({ where: { id: 'partner-operations' }, data: { operationalPaused: false } }); }

      const cancelled = await request(`/loadings/${loadingId}/cancel`, 'POST', { reason: 'انصراف از پیش‌نویس همکار' });
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
      const cancelledRecord = await prisma.logisticsLoading.findUniqueOrThrow({ where: { id: loadingId } });
      assert.equal(cancelledRecord.status, 'CANCELLED');
      assert.equal(cancelledRecord.cancelledBy, actorId);
      assert.equal(cancelledRecord.cancellationReason, 'انصراف از پیش‌نویس همکار');
      assert.equal((await request(`/loadings/${loadingId}`, 'DELETE')).status, 409,
        'a retained cancellation cannot be deleted as a draft');
      assert.equal((await prisma.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: turnId } })).status, 'CLOSED_WITHOUT_LOADING');

      const emptyDraft = await request('/loadings', 'POST', payload, session.token, `${expected.caseId}-empty-loading`);
      assert.equal(emptyDraft.status, 201, JSON.stringify(emptyDraft.body));
      const emptyId = emptyDraft.body.data.loadingId;
      assert.equal((await request(`/loadings/${emptyId}`, 'DELETE')).status, 200);
      assert.equal(await prisma.logisticsLoading.findUnique({ where: { id: emptyId } }), null);

      const personalDraft = await request('/loadings', 'POST', payload, session.token, `${expected.caseId}-personal-loading`);
      assert.equal(personalDraft.status, 201, JSON.stringify(personalDraft.body));
      const personalId = personalDraft.body.data.loadingId;
      const transport = await request(`/loadings/${personalId}/transport`, 'PUT', { mode: 'PERSONAL', expected });
      assert.equal(transport.status, 200, JSON.stringify(transport.body));
      assert.equal((await request(`/loadings/${personalId}`, 'DELETE')).status, 200);
      assert.equal((await prisma.logisticsLoading.findUniqueOrThrow({ where: { id: personalId } })).status, 'CANCELLED');
      const personalTurn = await prisma.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: transport.body.data.turn.id } });
      assert.equal(personalTurn.status, 'CLOSED_WITHOUT_LOADING');
      assert.equal(personalTurn.loadingId, personalId);
      for (const [aggregateId, eventType] of [[loadingId, 'LOADING_DRAFT_CANCELLED'],
        [secondLoadingId, 'LOADING_DRAFT_DELETED'], [emptyId, 'LOADING_DRAFT_DELETED'], [personalId, 'LOADING_DRAFT_DELETED']]) {
        const audit = await prisma.dispatchLifecycleAudit.findFirst({ where: { aggregateId, eventType } });
        assert.equal(audit?.actorId, actorId);
        assert.ok(audit?.previousHash, 'draft retirement retains the creation audit chain');
      }
      console.log('Partner loading HTTP probe passed draft cancellation, deletion, reservation release, and audit retention');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally { await prisma.$disconnect(); }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
