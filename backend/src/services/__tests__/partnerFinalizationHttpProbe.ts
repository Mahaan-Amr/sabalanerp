import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { prisma } from '../../lib/prisma';
import logisticsRouter from '../../routes/logistics';
import guardRouter from '../../routes/canonical-guard-queue';
import accountingRouter from '../../routes/accounting';
import { createAuthoritativeSession, SESSION_COOKIE } from '../identitySessionService';
import { createPrismaDispatchReplayTruthVerifier, replayPersistedDispatchDocumentChain } from '../dispatchDocumentAuditRecovery/operations';
import { DispatchConfirmationService } from '../dispatchConfirmation';
import { DeterministicBiometricSimulator } from '../biometricSimulator';
import { ProtectedTemplateVault } from '../biometricTemplateVault';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { readPartnerShipmentQuantityProjection } from '../partnerSales/fulfillment/quantityStore';
import { createReadyPartnerLoadingDriver } from './partnerLoadingDriverFixture';
import { assessBoundAllocationPricingFreshness, readBoundPricedAllocation } from '../allocationPricingReadModel';
import { normalizeStructuredNumeralsMiddleware } from '../../middleware/normalizeStructuredNumerals';

async function finalizeAreaLoadingInBrowser(input: { base: string; loadingId: string; token: string }) {
  const { chromium, expect } = await import('@playwright/test');
  const frontend = 'http://127.0.0.1:3000';
  const wizard = `/dashboard/logistics/loadings/new?draftId=${encodeURIComponent(input.loadingId)}`;
  const loadingApi = `/api/logistics/loadings/${input.loadingId}`;
  const browser = await chromium.launch({ channel: 'chrome' });
  const statuses = new Map<string, number>();
  const messages: string[] = [];
  let page: import('@playwright/test').Page | undefined;
  const context = await browser.newContext({ locale: 'fa-IR', timezoneId: 'Asia/Tehran' });
  try {
    await context.addCookies([{ name: SESSION_COOKIE, value: input.token, url: frontend, httpOnly: true }]);
    // Keep the installed frontend and pass its API requests to the existing isolated HTTP test.
    // Responses come from the real routers and isolated database, including authorization.
    await context.route(`${frontend}/api/**`, async route => {
      const request = route.request();
      const { pathname, search } = new URL(request.url());
      const headers = await request.allHeaders();
      const forwarded = Object.fromEntries(Object.entries(headers)
        .filter(([name]) => name.startsWith('x-') || ['accept', 'content-type', 'idempotency-key'].includes(name)));
      const response = await fetch(`${input.base}${pathname}${search}`, {
        method: request.method(),
        body: request.postData() ?? undefined,
        headers: { ...forwarded, cookie: `${SESSION_COOKIE}=${input.token}` },
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
      statuses.set(pathname, response.status);
      try {
        await route.fulfill({ status: response.status, body: await response.text(),
          contentType: response.headers.get('content-type') ?? undefined });
      } catch (error) {
        // Chrome may cancel an already-forwarded request while reloading or navigating.
        if (!(error instanceof Error) || !error.message.includes('Route is already handled')) throw error;
      }
    });
    page = await context.newPage();
    page.on('pageerror', error => messages.push(error.message));
    page.on('console', message => { if (message.type() === 'error') messages.push(message.text()); });
    page.setDefaultTimeout(10_000);
    await page.goto(`${frontend}${wizard}`, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    await page.getByRole('button', { name: 'خط راس', exact: true }).click();
    const length = page.getByRole('textbox', { name: 'خط راس (متر)', exact: true });
    await length.fill('۰٫۹۵');
    await page.getByRole('textbox', { name: 'تعداد', exact: true }).fill('۲');
    await page.getByRole('textbox', { name: 'اضافه (متر)', exact: true }).fill('۰٫۲');
    await page.getByRole('textbox', { name: 'کسر (متر)', exact: true }).fill('۰٫۱');
    await expect(page.getByText('عرض قراردادی ۱۵ سانتی‌متر', { exact: true })).toBeVisible();
    const next = page.getByRole('button', { name: /^(?:بعدی|ادامه:)/ });
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === `${loadingApi}/partner-draft`);
    await next.click();
    const savedResponse = await saved;
    assert.equal(savedResponse.status(), 200);
    assert.deepEqual(savedResponse.request().postDataJSON().allocations[0].lines[0].areaCalculation,
      { khatRas: '0.95', pieceCount: '2', plus: '0.2', minus: '0.1' });
    await expect(page.getByRole('heading', { name: 'بازبینی و نهایی‌سازی' })).toBeVisible();
    await expect(page.getByRole('table').getByText(/۰[٫،.]۳(?:۰)? متر مربع/)).toBeVisible();
    const reopened = page.waitForResponse(response => new URL(response.url()).pathname === loadingApi);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 15_000 });
    const reopenedData = (await (await reopened).json()).data;
    assert.equal(reopenedData.allocations[0].reservationActive, true);
    assert.deepEqual(reopenedData.allocations[0].lines[0].areaCalculation,
      { khatRas: '0.95', pieceCount: '2', plus: '0.2', minus: '0.1' });
    await expect(length).toHaveValue('0.95');
    await expect(page.getByRole('textbox', { name: 'تعداد', exact: true })).toHaveValue('2');
    await next.click();
    await expect(page.getByRole('heading', { name: 'بازبینی و نهایی‌سازی' })).toBeVisible();
    const finalized = page.waitForResponse(response => new URL(response.url()).pathname === `${loadingApi}/finalize`);
    await page.getByRole('button', { name: 'نهایی‌سازی', exact: true }).click();
    const response = await finalized;
    const body = await response.json();
    assert.equal(response.status(), 200, JSON.stringify(body));
    await expect(page).toHaveURL(`${frontend}/dashboard/logistics/loadings/${input.loadingId}`);
    await expect(page.getByText('نهایی‌شده', { exact: true }).first()).toBeVisible();
    return { status: response.status(), body };
  } catch (error) {
    console.error('Browser API statuses:', Object.fromEntries(statuses));
    console.error('Browser state:', page?.url(), (await page?.locator('body').innerText({ timeout: 1_000 }).catch(() => ''))?.slice(-1500));
    console.error('Browser errors:', messages.slice(-12));
    throw error;
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await browser.close();
  }
}

async function main() {
  const url = new URL(process.env.DATABASE_URL || '');
  if (url.hostname !== '127.0.0.1' || url.port !== '55432'
      || !/^\/sabalanerp_concurrency_[a-f0-9]{16}$/.test(url.pathname)) throw new Error('Isolated local test DB required');
  const actorId = process.env.PARTNER_TEST_ACTOR_ID!;
  const accountantId = process.env.PARTNER_TEST_ACCOUNTANT_ID!;
  const expected = JSON.parse(process.env.PARTNER_TEST_OWNER!);
  const cancellationScenario = process.env.PARTNER_LOADING_CANCELLATION_SCENARIO;
  try {
    const [logisticsSession, accountingSession] = await Promise.all([
      createAuthoritativeSession(prisma, actorId, { ipAddress: '127.0.0.1', userAgent: 'isolated-334-finalization' }),
      createAuthoritativeSession(prisma, accountantId, { ipAddress: '127.0.0.1', userAgent: 'isolated-334-documents' }),
    ]);
    const existingLoadingId = process.env.PARTNER_TEST_EXISTING_LOADING_ID;
    const useBrowser = Boolean(existingLoadingId && process.env.PARTNER_TEST_AREA_BROWSER === '1');
    const app = express(); app.use(express.json());
    if (useBrowser) {
      const [auth, dashboard, permissions, recovery, notifications, duties] = await Promise.all([
        import('../../routes/auth'), import('../../routes/dashboard'), import('../../routes/workspace-permissions'),
        import('../../routes/system-recovery'), import('../../routes/notifications'), import('../../routes/hr-duties'),
      ]);
      app.use(normalizeStructuredNumeralsMiddleware);
      app.use('/api/auth', auth.default);
      app.use('/api/dashboard', dashboard.default);
      app.use('/api/workspace-permissions', permissions.default);
      app.use('/api/system-recovery', recovery.default);
      app.use('/api/notifications', notifications.default);
      app.use('/api/duties', duties.default);
    }
    app.use('/api/logistics', logisticsRouter); app.use('/api/security', guardRouter); app.use('/api/accounting', accountingRouter);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const request = async (path: string, method = 'GET', body?: unknown, token = logisticsSession.token,
        key = `${expected.caseId}-finalization`) => {
        const response = await fetch(`${base}${path.startsWith('/api/') ? path : `/api/logistics${path}`}`, {
          method, headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}`,
            'Idempotency-Key': key, 'X-Correlation-Id': key, Connection: 'close' },
          ...(body ? { body: JSON.stringify(body) } : {}) });
        return { status: response.status, body: await response.json() as any };
      };
      const storedPdfFiles = async () => {
        try {
          return (await readdir(path.join(process.cwd(), 'storage', 'dispatch-documents'), { recursive: true }))
            .map(String).filter(file => file.endsWith('.pdf')).sort();
        } catch (error: any) { if (error?.code === 'ENOENT') return []; throw error; }
      };
      const raceAfterPreflight = async (lockKey: string, operation: () => Promise<{ status: number; body: any }>,
        revoke: (tx: Prisma.TransactionClient) => Promise<void>) => {
        let waiting: ReturnType<typeof operation> | undefined;
        await prisma.$transaction(async tx => {
          await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', lockKey);
          waiting = operation();
          let blocked = false;
          const deadline = Date.now() + 15_000;
          while (Date.now() < deadline) {
            await tx.$queryRaw`SELECT pg_stat_clear_snapshot()::text`;
            const rows = await tx.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) FROM pg_stat_activity
              WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'
                AND query LIKE '%pg_advisory_xact_lock%'`;
            if (Number(rows[0].count)) { blocked = true; break; }
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          assert.equal(blocked, true, `dispatch request did not reach commit lock ${lockKey}`);
          await revoke(tx);
        }, { timeout: 30_000 });
        return waiting!;
      };
      const repairFixture = process.env.PARTNER_TEST_REPAIR_FINALIZE === '1';
      const payload = { sourceKind: 'PARTNER_CASE', expected, deliveryId: repairFixture ? 'separate-delivery' : 'second-delivery',
        reason: 'ثبت بارگیری نهایی پرونده همکار با قیمت مصوب' };
      const control = await prisma.partnerOperationsControl.findUniqueOrThrow({ where: { id: 'partner-operations' } });
      if (!control.cohortId) throw new Error('Partner rollout cohort fixture is missing');
      if (!repairFixture && !existingLoadingId) await prisma.$transaction(async tx => {
        await tx.partnerOperationsControl.update({ where: { id: 'partner-operations' }, data: { operationalPaused: true } });
        await tx.partnerReleaseCohort.update({ where: { id: control.cohortId! }, data: {
          activationEnabled: false, operationalPaused: true,
        } });
      });
      let loadingId = existingLoadingId;
      if (!loadingId) {
        const created = await request('/loadings', 'POST', payload, logisticsSession.token, `${expected.caseId}-final-loading`);
        assert.equal(created.status, 201, JSON.stringify(created.body));
        loadingId = created.body.data.loadingId;
      }
      assert.ok(loadingId);
      const approvalOnlyInvoiceId = existingLoadingId && process.env.PARTNER_TEST_INVOICE_ID;
      if (existingLoadingId) assert.ok(approvalOnlyInvoiceId, 'approval-only finalization requires the invoice fixture');
      if (approvalOnlyInvoiceId) {
        assert.equal(await prisma.accountingReceivable.count({ where: { invoiceRecordId: approvalOnlyInvoiceId } }), 0);
        assert.equal(await prisma.partnerCaseEvent.count({ where: { caseId: expected.caseId, type: 'SABALAN_FINANCIAL_APPROVED' } }), 0);
        assert.equal((await prisma.accountingDispatchContinuity.findUniqueOrThrow({ where: { id: 'company' } })).activatedAt, null);
      }
      const draft = (await request(`/loadings/${loadingId}`)).body.data;
      const source = draft.source;
      const { driver, vehicle } = await createReadyPartnerLoadingDriver(prisma, actorId, {
        firstName: 'Final', lastName: 'Dispatch', nationalCode: '3340000001', phone: '09120003341',
        plate: '334-final', normalizedPlate: '334final', vehicleType: 'Final Partner dispatch',
      });
      const admission = await request('/api/security/canonical-driver-queue', 'POST',
        { source: 'EXTERNAL', driverId: driver.id, vehicleId: vehicle.id }, logisticsSession.token, `${expected.caseId}-final-turn`);
      assert.equal(admission.status, 201, JSON.stringify(admission.body));
      const turnId = admission.body.data.id;
      assert.equal((await request(`/api/security/canonical-driver-queue/${turnId}/available`, 'POST', {},
        logisticsSession.token, `${expected.caseId}-final-available`)).status, 200);
      assert.equal((await request(`/canonical-driver-queue/${turnId}/reserve`, 'POST', { loadingId, expected,
        reason: 'رزرو راننده برای صدور بارنامه مشتری' }, logisticsSession.token, `${expected.caseId}-final-reserve`)).status, 200);
      const row = source.rows[0];
      if (approvalOnlyInvoiceId && !useBrowser) {
        assert.equal(draft.areaWidthsMeters[row.productRowId], '0.15');
        const areaCalculation = { khatRas: '0.95', pieceCount: '2', plus: '0.2', minus: '0.1' };
        const saveArea = (quantity: string) => request(`/loadings/${loadingId}/partner-draft`, 'PUT', {
          expected, notes: '', rowIds: [row.productRowId], allocations: [{ queueTurnId: turnId,
            lines: [{ sourceKind: 'PARTNER_CASE', productRowId: row.productRowId, quantity, unit: row.unit, areaCalculation }] }],
        });
        const invalidArea = await saveArea('0.31');
        assert.equal(invalidArea.status, 400, JSON.stringify(invalidArea.body));
        const allocated = await saveArea('0.3');
        assert.equal(allocated.status, 200, JSON.stringify(allocated.body));
        const reopened = await request(`/loadings/${loadingId}`);
        assert.deepEqual(reopened.body.data.allocations[0].lines[0].areaCalculation, areaCalculation);
      } else if (!useBrowser) {
        const allocated = await request(`/loadings/${loadingId}/canonical-allocations/${turnId}`, 'PUT', { expected,
          reason: 'ثبت مقدار قطعی بارنامه مشتری', lines: [{ sourceKind: 'PARTNER_CASE',
            productRowId: row.productRowId, quantity: '0.250', unit: row.unit }] },
        logisticsSession.token, `${expected.caseId}-final-allocation`);
        assert.equal(allocated.status, 200, JSON.stringify(allocated.body));
      }
      const finalize = () => request(`/loadings/${loadingId}/finalize`, 'POST', { expected,
        reason: 'نهایی‌سازی بارگیری با شواهد مالی رسمی' }, logisticsSession.token, `${expected.caseId}-finalize`);
      const finalized = useBrowser
        ? await finalizeAreaLoadingInBrowser({ base, loadingId, token: logisticsSession.token })
        : await finalize();
      assert.equal(finalized.status, 200, JSON.stringify(finalized.body));
      const detailCorrelationId = `${expected.caseId}-detail-during-write-locks`;
      const previewCorrelationId = `${expected.caseId}-preview-during-write-locks`;
      const readTimings = await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM partner_operations_controls WHERE id = 'partner-operations' FOR UPDATE`;
        const owner = await tx.partnerSaleCase.findUniqueOrThrow({ where: { id: expected.caseId }, select: { profileId: true } });
        await tx.$queryRaw`SELECT id FROM partner_profiles WHERE id = ${owner.profileId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM partner_sale_cases WHERE id = ${expected.caseId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${actorId} FOR UPDATE`;
        await tx.$queryRaw`SELECT revision FROM effective_authorization_state WHERE id = 1 FOR UPDATE`;
        // Both HTTP requests must finish before this transaction releases its locks.
        const read = async (suffix: string, correlationId: string) => {
          const startedAt = performance.now();
          const response = await fetch(`${base}/api/logistics/loadings/${loadingId}${suffix}`, {
            headers: { cookie: `${SESSION_COOKIE}=${logisticsSession.token}`, 'X-Correlation-Id': correlationId },
            signal: AbortSignal.timeout(8_000),
          });
          const body = await response.json() as { data?: { status?: string; documents?: unknown[]; canVoidDocuments?: boolean } };
          assert.equal(response.status, 200, JSON.stringify(body));
          assert.ok(body.data);
          return { data: body.data, elapsedMs: Math.round(performance.now() - startedAt) };
        };
        const detail = await read('', detailCorrelationId);
        assert.equal(detail.data.status, 'FINALIZED');
        const preview = await read('/cancellation-documents', previewCorrelationId);
        assert.deepEqual(preview.data.documents, []);
        assert.equal(preview.data.canVoidDocuments, true);
        for (const correlationId of [detailCorrelationId, previewCorrelationId]) {
          const audited = await tx.effectiveAuthorizationAudit.count({ where: {
            correlationId, action: 'FULFILLMENT_READ', rootId: expected.caseId, allowed: true,
          } });
          assert.ok(audited > 0, 'loading reads retain audited Case authorization while command rows are locked');
        }
        return { detailMs: detail.elapsedMs, previewMs: preview.elapsedMs };
      }, { timeout: 20_000 });
      if (process.env.PARTNER_LOADING_READ_CONCURRENCY_ONLY === '1') {
        console.log(`Held write locks: finalized loading details HTTP 200 in ${readTimings.detailMs} ms, cancellation preview HTTP 200 in ${readTimings.previewMs} ms. Both audit decisions persisted before unlock.`);
        return;
      }
      if (!useBrowser) {
        const finalizedAgain = await finalize();
        assert.equal(finalizedAgain.status, 200, JSON.stringify(finalizedAgain.body));
        assert.equal(finalizedAgain.body.data.id, finalized.body.data.id, 'authorized replay returns the same allocation batch');
      }
      if (cancellationScenario === 'BEFORE_EXIT' || cancellationScenario === 'RELOAD_AFTER_CANCELLATION') {
        const firstRevision = await prisma.logisticsAllocationRevision.findUniqueOrThrow({
          where: { id: finalized.body.data.revisions[0].id }, include: { lines: true, candidate: true },
        });
        const [line] = firstRevision.lines;
        const quantities = async () => {
          const projection = await prisma.$transaction(tx => readPartnerShipmentQuantityProjection(tx, expected.caseId));
          const current = projection.rows.find(value => value.productRowId === line.productRowId && value.unit === line.unit);
          assert.equal(current?.health, 'CURRENT', JSON.stringify(current?.healthReasons));
          assert.ok(current?.quantities);
          return current.quantities;
        };
        const before = await quantities();
        assert.equal(new Prisma.Decimal(before.finalizedReserved).equals(line.quantity), true);
        const reason = 'لغو آزمایشی بارگیری نهایی‌شده قبل از خروج';
        const cancel = () => request(`/loadings/${loadingId}/cancel`, 'POST', { reason, expectedDocumentIds: [] });
        const cancelled = await cancel();
        assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
        assert.equal(cancelled.body.data.loadingId, loadingId);
        assert.equal((await cancel()).status, 200, 'a retried cancellation must succeed without another release');
        const after = await quantities();
        assert.equal(new Prisma.Decimal(after.availableToLoad).eq(new Prisma.Decimal(before.availableToLoad).add(line.quantity)), true);
        assert.equal(new Prisma.Decimal(after.finalizedReserved).isZero(), true);
        assert.equal(after.physicallyDispatched, before.physicallyDispatched);
        const retained = await prisma.logisticsLoading.findUniqueOrThrow({ where: { id: loadingId } });
        assert.equal(retained.status, 'CANCELLED');
        assert.equal(retained.cancelledBy, actorId);
        assert.equal(retained.cancellationReason, reason);
        const immutable = await prisma.logisticsAllocationRevision.findUniqueOrThrow({
          where: { id: firstRevision.id }, include: { lines: true, candidate: true },
        });
        const { candidate, ...allocationHistory } = firstRevision;
        const { candidate: withdrawn, ...retainedHistory } = immutable;
        assert.deepEqual(retainedHistory, allocationHistory);
        assert.equal(withdrawn?.id, candidate?.id);
        assert.equal(withdrawn?.status, 'WITHDRAWN');
        const releases = await prisma.shipmentQuantityEvidence.findMany({ where: {
          sourceType: 'FINALIZED_LOADING_CANCELLATION', sourceId: line.id, kind: 'ALLOCATION_RELEASED',
        } });
        assert.equal(releases.length, 1);
        assert.equal(releases[0].quantity.eq(line.quantity), true);
        assert.equal(releases[0].partnerLineageId, line.partnerLineageId);
        assert.equal(await prisma.dispatchLifecycleAudit.count({ where: {
          aggregateId: loadingId, eventType: 'FINALIZED_LOADING_CANCELLED', actorId,
        } }), 1);
        assert.equal(await prisma.guardDriverQueueEvent.count({ where: {
          turnId, eventType: 'FINALIZED_LOADING_CANCELLED', reason,
        } }), 1);
        const freed = await prisma.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: turnId } });
        assert.equal(freed.status, 'AVAILABLE_FOR_LOADING');
        assert.equal(freed.loadingId, null);
        const history = await request(`/loadings/${loadingId}`);
        assert.equal(history.status, 200, JSON.stringify(history.body));
        assert.equal(history.body.data.status, 'CANCELLED');
        assert.ok(history.body.data.detail.drivers.some((driver: { allocation: { id: string } }) =>
          driver.allocation.id === firstRevision.id));
        console.log(`Before exit: cancellation HTTP 200, released ${line.quantity.toFixed()} ${line.unit} (${before.availableToLoad} → ${after.availableToLoad}); allocation and audit retained, retry recorded no duplicate release.`);

        if (cancellationScenario === 'RELOAD_AFTER_CANCELLATION') {
          const originalPrice = await prisma.$transaction(tx => readBoundPricedAllocation(tx, firstRevision.id,
            { includeQuantityBasis: true }));
          // Apply the migration on a database that already contains the cancelled allocation and its price.
          const migration = await readFile('backend/prisma/migrations/20261217120000_reuse_partner_approved_allocation_pricing/migration.sql', 'utf8');
          await prisma.$executeRawUnsafe(migration);
          const replacement = await request('/loadings', 'POST', payload, logisticsSession.token, `${expected.caseId}-replacement-loading`);
          assert.equal(replacement.status, 201, JSON.stringify(replacement.body));
          const replacementId: string = replacement.body.data.loadingId;
          assert.notEqual(replacementId, loadingId);
          const reloadReason = 'بارگیری دوباره همان مقدار پس از لغو';
          const reserved = await request(`/canonical-driver-queue/${turnId}/reserve`, 'POST', {
            loadingId: replacementId, expected, reason: reloadReason,
          });
          assert.equal(reserved.status, 200, JSON.stringify(reserved.body));
          const reallocated = await request(`/loadings/${replacementId}/canonical-allocations/${turnId}`, 'PUT', {
            expected, reason: reloadReason, lines: [{ sourceKind: 'PARTNER_CASE', productRowId: line.productRowId,
              quantity: line.quantity.toFixed(), unit: line.unit }],
          }, logisticsSession.token, `${expected.caseId}-replacement-allocation`);
          assert.equal(reallocated.status, 200, JSON.stringify(reallocated.body));
          const finishReplacement = () => request(`/loadings/${replacementId}/finalize`, 'POST', {
            expected, reason: reloadReason,
          }, logisticsSession.token, `${expected.caseId}-replacement-finalize`);
          const refinalized = await finishReplacement();
          assert.equal(refinalized.status, 200, JSON.stringify(refinalized.body));
          const replay = await finishReplacement();
          assert.equal(replay.status, 200, JSON.stringify(replay.body));
          assert.equal(replay.body.data.id, refinalized.body.data.id);
          const replacementRevision = await prisma.logisticsAllocationRevision.findUniqueOrThrow({
            where: { id: refinalized.body.data.revisions[0].id }, include: { lines: true },
          });
          assert.notEqual(replacementRevision.id, firstRevision.id);
          assert.equal(replacementRevision.partnerCaseId, firstRevision.partnerCaseId);
          assert.equal(replacementRevision.partnerCaseRevision, firstRevision.partnerCaseRevision);
          assert.equal(replacementRevision.partnerDeliveryId, firstRevision.partnerDeliveryId);
          assert.equal(replacementRevision.lines[0].partnerLineageId, line.partnerLineageId);
          assert.equal(replacementRevision.lines[0].quantity.eq(line.quantity), true);
          const newPrice = await prisma.$transaction(tx => readBoundPricedAllocation(tx, replacementRevision.id,
            { includeQuantityBasis: true }));
          assert.deepEqual(newPrice.pricingVersions, originalPrice.pricingVersions, 'both revisions reference the same approved price');
          assert.deepEqual(newPrice.totals, originalPrice.totals);
          assert.deepEqual(newPrice.lines[0].quantityBasis, originalPrice.lines[0].quantityBasis,
            'the cancelled allocation does not consume any of the new pricing quantity basis');
          assert.equal(newPrice.lines[0].ledgerSequence, originalPrice.lines[0].ledgerSequence + 1);
          assert.deepEqual(await prisma.$transaction(tx => readBoundPricedAllocation(tx, firstRevision.id,
            { includeQuantityBasis: true })), originalPrice, 'replacement does not rewrite the cancelled allocation pricing');
          assert.deepEqual(await quantities(), before);
          console.log(`Reload after cancellation: new finalized loading HTTP 200 on the same Case, reserved ${line.quantity.toFixed()} ${line.unit} at the same approved price; original pricing and audit retained.`);
        }
        return;
      }
      if (!repairFixture && !existingLoadingId) assert.equal((await prisma.partnerOperationsControl.findUniqueOrThrow({ where: { id: 'partner-operations' } })).operationalPaused,
        true, 'committed loading create, reserve, allocate, and finalize must survive the emergency pause');
      const revisionId = finalized.body.data.revisions[0].id;
      const candidateId = finalized.body.data.revisions[0].candidate.id;
      const revision = await prisma.logisticsAllocationRevision.findUniqueOrThrow({ where: { id: revisionId }, include: {
        lines: true, pricingReferences: true, partnerPricing: { include: { events: true } } } });
      assert.equal(revision.sourceKind, 'PARTNER_CASE');
      assert.equal(revision.lines.every(line => line.sourceContractId === null && line.sourceContractItemId === null), true);
      assert.equal(revision.pricingReferences.length, 0, 'Partner pricing must not manufacture ordinary pricing references');
      assert.equal(revision.partnerPricing?.events.length, 1);
      if (approvalOnlyInvoiceId) {
        const reloaded = await request(`/loadings/${loadingId}`);
        assert.equal(reloaded.status, 200, JSON.stringify(reloaded.body));
        assert.equal(reloaded.body.data.status, 'FINALIZED');
        assert.equal(revision.lines[0].unit, 'squareMeter');
        assert.equal(revision.lines[0].quantity.toFixed(), '0.3');
        assert.equal(revision.partnerPricing?.sourceFinancialRecordId, approvalOnlyInvoiceId);
        assert.equal(await prisma.accountingReceivable.count({ where: { invoiceRecordId: approvalOnlyInvoiceId } }), 0);
        assert.equal((await prisma.$transaction(tx => assessBoundAllocationPricingFreshness(tx, revisionId))).status, 'CURRENT');
        if (useBrowser) console.log('Browser saved and restored area inputs, finalized 0.3 square meters, and created no receivable.');
        return;
      }
      if (repairFixture) return;
      const workspacePermissionBeforeRaces = await prisma.workspacePermission.findUnique({ where: { userId_workspace: {
        userId: accountantId, workspace: 'accounting',
      } } });
      const revokeDispatchCapability = async (tx: Prisma.TransactionClient) => {
        await tx.workspacePermission.upsert({ where: { userId_workspace: { userId: accountantId, workspace: 'accounting' } },
          create: { userId: accountantId, workspace: 'accounting', permissionLevel: 'view', grantedBy: accountantId },
          update: { permissionLevel: 'view' } });
        await tx.featurePermission.update({ where: { userId_workspace_feature: { userId: accountantId,
          workspace: 'accounting', feature: 'accounting_dispatch_candidates_manage' } }, data: { permissionLevel: 'view' } });
      };
      const restoreDispatchCapability = async () => {
        await prisma.featurePermission.update({ where: { userId_workspace_feature: { userId: accountantId,
          workspace: 'accounting', feature: 'accounting_dispatch_candidates_manage' } }, data: { permissionLevel: 'edit' } });
        if (workspacePermissionBeforeRaces) await prisma.workspacePermission.update({ where: { userId_workspace: {
          userId: accountantId, workspace: 'accounting' } }, data: { permissionLevel: workspacePermissionBeforeRaces.permissionLevel } });
        else await prisma.workspacePermission.delete({ where: { userId_workspace: { userId: accountantId, workspace: 'accounting' } } });
      };
      const filesBeforeDeniedIssue = await storedPdfFiles();
      const deniedIssue = await raceAfterPreflight(`ACCOUNTING_DISPATCH_CANDIDATE:${candidateId}`,
        () => request(`/api/accounting/dispatch-candidates/${candidateId}/decision`, 'POST', { action: 'ACCEPT' },
          accountingSession.token, `${expected.caseId}-denied-issue-documents`),
        revokeDispatchCapability);
      assert.equal(deniedIssue.status, 403, JSON.stringify(deniedIssue.body));
      assert.equal((await prisma.accountingDispatchCandidate.findUniqueOrThrow({ where: { id: candidateId } })).status, 'PENDING');
      assert.equal(await prisma.accountingDispatchWaybill.count({ where: { candidateId } }), 0);
      assert.deepEqual(await storedPdfFiles(), filesBeforeDeniedIssue,
        'commit-time permission denial must remove the staged primary PDF pair');
      await restoreDispatchCapability();
      const issued = await request(`/api/accounting/dispatch-candidates/${candidateId}/decision`, 'POST', { action: 'ACCEPT' },
        accountingSession.token, `${expected.caseId}-issue-documents`);
      assert.equal(issued.status, 200, JSON.stringify(issued.body));
      const waybillId = issued.body.data.waybill.id;
      const artifacts = await prisma.dispatchDocumentArtifact.findMany({ where: { waybillId }, orderBy: { kind: 'asc' } });
      assert.deepEqual(new Set(artifacts.map(row => row.kind)), new Set(['WAYBILL', 'STATEMENT']));
      const deniedVoid = await raceAfterPreflight(`ACCOUNTING_DISPATCH_WAYBILL:${waybillId}`,
        () => request(`/api/accounting/dispatch-waybills/${waybillId}/void`, 'POST', { reason: 'آزمون لغو همزمان مجوز' },
          accountingSession.token, `${expected.caseId}-denied-void`),
        revokeDispatchCapability);
      assert.equal(deniedVoid.status, 403, JSON.stringify(deniedVoid.body));
      assert.equal((await prisma.accountingDispatchWaybill.findUniqueOrThrow({ where: { id: waybillId } })).status, 'ISSUED');
      await restoreDispatchCapability();
      const filesBeforeDeniedReplacement = await storedPdfFiles();
      const deniedReplacement = await raceAfterPreflight(`ACCOUNTING_DISPATCH_WAYBILL:${waybillId}`,
        () => request(`/api/accounting/dispatch-waybills/${waybillId}/replace`, 'POST', { reason: 'آزمون جایگزینی با مجوز لغوشده' },
          accountingSession.token, `${expected.caseId}-denied-replacement`),
        revokeDispatchCapability);
      assert.equal(deniedReplacement.status, 403, JSON.stringify(deniedReplacement.body));
      assert.equal((await prisma.accountingDispatchWaybill.findUniqueOrThrow({ where: { id: waybillId } })).status, 'ISSUED');
      assert.equal(await prisma.accountingDispatchWaybill.count({ where: { replacesWaybillId: waybillId } }), 0);
      assert.deepEqual(await storedPdfFiles(), filesBeforeDeniedReplacement,
        'commit-time replacement denial must remove the staged successor PDF pair');
      await restoreDispatchCapability();
      const readerId = `${expected.caseId}-waybill-reader`;
      await prisma.user.create({ data: { id: readerId, username: readerId, email: `${readerId}@example.invalid`,
        password: 'not-a-login', firstName: 'Waybill', lastName: 'Reader' } });
      await prisma.workspacePermission.create({ data: { userId: readerId, workspace: 'accounting', permissionLevel: 'view', grantedBy: accountantId } });
      await prisma.featurePermission.create({ data: { userId: readerId, workspace: 'accounting',
        feature: 'accounting_dispatch_candidates_view', permissionLevel: 'view', grantedBy: accountantId } });
      const denyAccountingCaseAction = (userId: string, action: 'ACCOUNTING_READ' | 'ACCOUNTING_WRITE') =>
        prisma.effectiveActionGrant.create({ data: { id: `${userId}-explicit-denial-${action}`,
          principalKind: 'USER', principalId: userId, subjectUserId: userId, domain: 'PARTNER', action,
          rootKind: 'CASE', purpose: 'ACCOUNTING', scope: 'PURPOSE_BOUND', boundRootId: expected.caseId, effect: 'DENY',
          grantedBy: actorId, reason: 'isolated Partner dispatch document authorization fixture',
          correlationId: `${userId}-explicit-denial-${action}`,
        } });
      await denyAccountingCaseAction(readerId, 'ACCOUNTING_READ');
      const readerSession = await createAuthoritativeSession(prisma, readerId,
        { ipAddress: '127.0.0.1', userAgent: 'isolated-334-waybill-only' });
      const fetchArtifact = (artifactId: string, token: string) => fetch(`${base}/api/accounting/dispatch-waybills/${waybillId}/artifacts/${artifactId}`,
        { headers: { cookie: `${SESSION_COOKIE}=${token}`, 'X-Correlation-Id': `${expected.caseId}-artifact` } });
      const waybill = artifacts.find(row => row.kind === 'WAYBILL')!;
      const statement = artifacts.find(row => row.kind === 'STATEMENT')!;
      assert.equal((await fetchArtifact(waybill.id, readerSession.token)).status, 200,
        'waybill-only Accounting readers can hand the price-free document to the customer');
      assert.equal((await fetchArtifact(statement.id, readerSession.token)).status, 404,
        'a Case denial prevents reading the wholesale statement');
      assert.equal((await fetchArtifact(statement.id, accountingSession.token)).status, 200,
        'the assigned internal Accounting actor can read the wholesale statement');
      const combinedDenied = await request(`/api/accounting/dispatch-candidates/${candidateId}/document-read-model?waybillId=${waybillId}`,
        'GET', undefined, readerSession.token);
      assert.equal(combinedDenied.status, 404, 'the combined model is wholesale-sensitive');
      // The schema-only database omits the disabled cutover singleton rows from migrations.
      const cutoverId = 'customer-shipment-statements';
      await prisma.shipmentStatementCutover.create({ data: { id: cutoverId, enabled: false } });
      await prisma.shipmentStatementOperationsControl.create({ data: { id: cutoverId, paused: true,
        reason: 'Disabled ordinary-document cutover in the isolated Partner fixture.' } });
      const loadingInvoice = await request('/api/accounting/loadings/' + loadingId + '/issue-dispatch-documents',
        'POST', { commandId: randomUUID() }, accountingSession.token);
      assert.equal(loadingInvoice.status, 200, JSON.stringify(loadingInvoice.body));
      let otp = '';
      const connector = new DeterministicBiometricSimulator();
      const confirmation = new DispatchConfirmationService(prisma, {
        connector,
        vault: new ProtectedTemplateVault({ activeKeyId: 'test', keys: { test: Buffer.alloc(32, 7) } }),
        otpSecret: 'issue-334-isolated-dispatch-confirmation-secret',
        sendOtp: async ({ code }) => { otp = code; },
      });
      const enrollment = await prisma.driverBiometricEnrollment.findFirstOrThrow({
        where: { externalDriverId: driver.id, status: 'ACTIVE' }, select: { id: true },
      });
      await confirmation.deactivateEnrollment({ enrollmentId: enrollment.id, actorId,
        reason: 'جایگزینی ثبت اولیه راننده با الگوی آزمایش' });
      await confirmation.enrollInternalDriver({ personnelId: 'external:' + driver.id,
        confirmationPhone: driver.phone, actorId, templates: ['RIGHT_INDEX', 'LEFT_INDEX'].map(finger => ({
          finger, format: 'ISO-19794-2', material: Buffer.from('isolated-template-' + finger),
          image: { material: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]), mimeType: 'image/png', width: 2, height: 2 },
          deviceEvidence: {}, provenance: 'APPROVED_CONNECTOR',
        })) });
      const confirmationSession = await confirmation.startSession({ waybillId, actorId: accountantId,
        workstationId: 'ISSUE-334-ACCOUNTING-DESK' });
      const failedCapture = await connector.execute({ commandId: randomUUID(), nonce: randomUUID(), workstationId: 'ISSUE-334-ACCOUNTING-DESK',
        issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), operation: 'VERIFY',
        payload: { challengeId: confirmationSession.id, simulation: { scenario: 'DISCONNECT' } } });
      await confirmation.recordInternalBiometricResult({ sessionId: confirmationSession.id, actorId: accountantId, result: failedCapture });
      await confirmation.beginInternalFallback({ sessionId: confirmationSession.id, actorId: accountantId });
      assert.ok(otp, 'a qualifying biometric failure opens the external-driver OTP path');
      const { authorization } = await confirmation.verifyOtp({ sessionId: confirmationSession.id, code: otp, actorId: accountantId });
      await prisma.effectiveActionGrant.updateMany({ where: { principalId: accountantId, domain: 'PARTNER',
        action: 'ACCOUNTING_WRITE', revokedAt: null }, data: { revokedAt: new Date(), revokedBy: accountantId,
        revocationReason: 'آزمون لغو دسترسی نوشتن اسناد', revocationCorrelationId: `${expected.caseId}-revoke-document-write` } });
      await denyAccountingCaseAction(accountantId, 'ACCOUNTING_WRITE');
      const deniedReplay = await request(`/api/accounting/dispatch-candidates/${candidateId}/decision`, 'POST', { action: 'ACCEPT' },
        accountingSession.token, `${expected.caseId}-issue-documents`);
      assert.equal(deniedReplay.status, 403, 'idempotent Partner document commands must recheck current Case write authority');
      const exited = await request(`/api/security/exit-desk/authorizations/${authorization.id}/exit`, 'POST', {
        reasonDetail: 'خروج فیزیکی آزمایشی پرونده همکار',
      }, logisticsSession.token, `${expected.caseId}-physical-exit`);
      assert.equal(exited.status, 201, JSON.stringify(exited.body));
      const details = await request(`/loadings/${loadingId}`);
      assert.equal(details.status, 200);
      const allocation = details.body.data.detail.drivers.find((driver: { allocation: { id: string } }) =>
        driver.allocation.id === revisionId)?.allocation;
      assert.ok(allocation);
      assert.equal(allocation.exitedAt, exited.body.data.occurredAt);
      assert.ok(allocation.waybillNumbers.includes(String(issued.body.data.waybill.number)));
      assert.equal(allocation.lines[0].productRowId, revision.lines[0].productRowId);
      const physicalEvidence = await prisma.shipmentQuantityEvidence.findMany({ where: {
        kind: 'PHYSICAL_EXIT', metadata: { path: ['physicalExitId'], equals: exited.body.data.id },
      } });
      assert.equal(physicalEvidence.length, 1);
      assert.equal(physicalEvidence.every(row => row.contractId === null && row.contractItemId === null), true,
        'Partner physical evidence must retain Case lineage without fake ordinary contract identity');
      if (cancellationScenario === 'AFTER_EXIT') {
        const persistedExit = await prisma.guardPhysicalExit.findUniqueOrThrow({ where: { id: exited.body.data.id } });
        const rejectedPreview = await request(`/loadings/${loadingId}/cancellation-documents`);
        assert.equal(rejectedPreview.status, 409, JSON.stringify(rejectedPreview.body));
        assert.match(rejectedPreview.body.error, /پیش از ثبت خروج/);
        const rejectedCancel = await request(`/loadings/${loadingId}/cancel`, 'POST', {
          reason: 'آزمون جلوگیری از لغو پس از خروج ثبت‌شده', expectedDocumentIds: [],
        });
        assert.equal(rejectedCancel.status, 409, JSON.stringify(rejectedCancel.body));
        assert.match(rejectedCancel.body.error, /پیش از ثبت خروج/);
        const stillFinal = await prisma.logisticsLoading.findUniqueOrThrow({ where: { id: loadingId } });
        assert.equal(stillFinal.status, 'FINALIZED');
        assert.equal(stillFinal.cancelledAt, null);
        assert.deepEqual(await prisma.guardPhysicalExit.findUniqueOrThrow({ where: { id: persistedExit.id } }), persistedExit);
        assert.equal((await prisma.accountingDispatchWaybill.findUniqueOrThrow({ where: { id: waybillId } })).status, 'EXIT_RECORDED');
        assert.equal(await prisma.shipmentQuantityEvidence.count({ where: {
          sourceType: 'FINALIZED_LOADING_CANCELLATION', sourceId: { in: revision.lines.map(line => line.id) },
        } }), 0);
        assert.equal(await prisma.dispatchLifecycleAudit.count({ where: { aggregateId: loadingId, eventType: 'FINALIZED_LOADING_CANCELLED' } }), 0);
        console.log('After Guard physical exit: preview and cancellation HTTP 409; exit and waybill retained, no release or cancellation recorded.');
        return;
      }
      const replay = await replayPersistedDispatchDocumentChain(prisma, waybillId, createPrismaDispatchReplayTruthVerifier(prisma));
      assert.equal(replay.status, 'VERIFIED', JSON.stringify(replay.issues));
      await prisma.effectiveActionGrant.updateMany({ where: { principalId: accountantId, domain: 'PARTNER',
        action: 'ACCOUNTING_READ', revokedAt: null }, data: { revokedAt: new Date(), revokedBy: accountantId,
        revocationReason: 'آزمون لغو دسترسی سند عمده', revocationCorrelationId: `${expected.caseId}-revoke-statement` } });
      await denyAccountingCaseAction(accountantId, 'ACCOUNTING_READ');
      assert.equal((await fetchArtifact(statement.id, accountingSession.token)).status, 404,
        'every statement access rechecks current Case authority');
      assert.equal((await fetchArtifact(waybill.id, accountingSession.token)).status, 200,
        'revoking wholesale authority does not turn the price-free waybill into a wholesale document');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally { await prisma.$disconnect(); }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
