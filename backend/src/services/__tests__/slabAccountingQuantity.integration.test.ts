import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { calculateSlab, parseSlabPolicyInput, roundContractPayableTotal } from '@sabalanerp/contract-product-graph';
import { buildLegacyContractMigrationPlan, CURRENT_CONTRACT_PRODUCT_POLICY_V3 } from '../contractProductGraphMigration';
import { createAuthoritativeSession, SESSION_COOKIE } from '../identitySessionService';
import { bindFinalizedAllocationPricing } from '../allocationPricingBinding';
import { createPrismaAllocationPricingBindingPort } from '../allocationPricingPrismaAdapter';
import { readShipmentQuantityProjection } from '../shipmentQuantityProjectionStore';

// Uses only the existing local Compose database and the real running HTTP backend.
const database = new URL(process.env.DATABASE_URL || '');
assert(['localhost', '127.0.0.1'].includes(database.hostname) && database.port === '55432'
  && database.pathname === '/sabalanerp', 'This test requires sabalanerp-local on port 55432');
const db = new PrismaClient();
let contractId: string = randomUUID();
let actorId: string = randomUUID();
const rowId = `contract-row-${randomUUID()}`;
let projectId: string = randomUUID();
const cleanupRunId = process.argv.find(arg => arg.startsWith('--cleanup-only='))?.split('=')[1];
const runId = cleanupRunId || `qa-slab-100795-${randomUUID()}`;
assert(/^qa-slab-100795-[0-9a-f-]{36}$/.test(runId), 'Only this synthetic fixture namespace may be cleaned');
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const object = (value: unknown) => value as Record<string, any>;
const withService = process.argv.includes('--with-service');
const legacyService = process.argv.includes('--legacy-service');
const recheckBrowser = process.argv.includes('--recheck-browser');
const staleZeroDiscountBase = process.argv.includes('--stale-zero-discount-base');
assert(!staleZeroDiscountBase || withService, 'Stale zero-discount regression requires a standalone service');
assert(!recheckBrowser || (staleZeroDiscountBase && !process.argv.includes('--direct-accounting')),
  'Browser recheck requires the stale zero-discount HTTP scenario');
const directAccounting = process.argv.includes('--direct-accounting');
const replacement = process.argv.includes('--replacement');
const draftPermission = process.argv.includes('--draft-permission');
const documentsConcurrency = process.argv.includes('--documents-concurrency');
const documentsBrowser = process.argv.includes('--documents-browser');
const payable = withService ? 359703750 : 358203750;

async function cleanup() {
  await db.$transaction(async tx => {
    const contract = await tx.salesContract.findUnique({ where: { id: contractId } });
    const actor = await tx.user.findUnique({ where: { id: actorId } });
    const permissionActor = await tx.user.findUnique({ where: { username: `${runId}-draft-auth` } });
    if (permissionActor) {
      await tx.authSession.deleteMany({ where: { userId: permissionActor.id } });
      await tx.recognizedBrowserProfile.deleteMany({ where: { userId: permissionActor.id } });
      await tx.featurePermission.deleteMany({ where: { userId: permissionActor.id } });
      await tx.workspacePermission.deleteMany({ where: { userId: permissionActor.id } });
      await tx.user.delete({ where: { id: permissionActor.id } });
    }
    if (contract) assert.equal(contract.contractNumber, runId);
    if (actor) assert.equal(actor.username, runId);
    const invoices = await tx.accountingFinancialRecord.findMany({ where: { contractId }, select: { id: true } });
    const invoiceIds = invoices.map(row => row.id);
    const versions = await tx.contractApprovedPricingVersion.findMany({ where: { contractId }, select: { id: true } });
    const loadings = await tx.logisticsLoading.findMany({ where: { createdBy: actorId, loadingNumber: { startsWith: runId } } });
    const loadingIds = loadings.map(row => row.id);
    const turns = await tx.guardDriverQueueTurn.findMany({ where: { loadingId: { in: loadingIds } } });
    const revisions = await tx.logisticsAllocationRevision.findMany({ where: { loadingId: { in: loadingIds } } });
    const revisionIds = revisions.map(row => row.id);
    // Test teardown only: immutable evidence cannot be removed through runtime APIs.
    // The local-DB guard and exact synthetic identities above bound this transaction.
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.dispatchPricedAllocationEvent.deleteMany({ where: { allocationRevisionId: { in: revisionIds } } });
    await tx.logisticsAllocationRevisionPricing.deleteMany({ where: { allocationRevisionId: { in: revisionIds } } });
    await tx.accountingDispatchWorkItem.deleteMany({ where: { candidate: { allocationRevisionId: { in: revisionIds } } } });
    await tx.accountingDispatchCandidate.deleteMany({ where: { allocationRevisionId: { in: revisionIds } } });
    await tx.dispatchLifecycleAudit.deleteMany({ where: { actorId } });
    await tx.logisticsAllocationRevisionLine.deleteMany({ where: { revisionId: { in: revisionIds } } });
    await tx.logisticsAllocationRevision.deleteMany({ where: { id: { in: revisionIds } } });
    await tx.logisticsAllocationBatch.deleteMany({ where: { loadingId: { in: loadingIds } } });
    await tx.guardDriverQueueEvent.deleteMany({ where: { turnId: { in: turns.map(row => row.id) } } });
    await tx.shipmentQuantityEvidence.deleteMany({ where: { contractId } });
    await tx.shipmentQuantityProjection.deleteMany({ where: { contractId } });
    await tx.contractPricingReadinessReason.deleteMany({ where: { readinessResult: { contractId } } });
    await tx.contractPricingReadinessResult.deleteMany({ where: { contractId } });
    await tx.contractApprovedPricingHead.deleteMany({ where: { contractId } });
    await tx.contractApprovedPricingRow.deleteMany({ where: { pricingVersionId: { in: versions.map(row => row.id) } } });
    await tx.contractApprovedPricingVersion.deleteMany({ where: { contractId } });
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'origin'");
    await tx.logisticsAllocationDraft.deleteMany({ where: { loadingId: { in: loadingIds } } });
    await tx.guardDriverQueueTurn.deleteMany({ where: { id: { in: turns.map(row => row.id) } } });
    await tx.logisticsLoading.deleteMany({ where: { id: { in: loadingIds } } });
    await tx.externalDriverDocument.deleteMany({ where: { driver: { createdBy: actorId } } });
    await tx.driverBiometricEnrollment.deleteMany({ where: { externalDriver: { createdBy: actorId } } });
    await tx.externalDriverVehicleAssignment.deleteMany({ where: { recordedBy: actorId } });
    await tx.externalVehicleDocument.deleteMany({ where: { vehicle: { createdBy: actorId } } });
    await tx.externalVehiclePlate.deleteMany({ where: { vehicle: { createdBy: actorId } } });
    await tx.externalDriver.deleteMany({ where: { createdBy: actorId } });
    await tx.externalVehicle.deleteMany({ where: { createdBy: actorId } });
    await tx.accountingInvoiceNumberClaim.deleteMany({ where: { financialRecordId: { in: invoiceIds } } });
    await tx.accountingFinancialApprovalReceipt.deleteMany({ where: { financialRecordId: { in: invoiceIds } } });
    await tx.accountingTaxRecord.deleteMany({ where: { contractId } });
    await tx.accountingInvoiceCandidateItem.deleteMany({ where: { invoiceId: { in: invoiceIds } } });
    await tx.accountingAuditLog.deleteMany({ where: { contractId } });
    await tx.accountingContractFlag.deleteMany({ where: { contractId } });
    await tx.accountingCorrectionRequest.deleteMany({ where: { contractId } });
    await tx.accountingFinancialRecord.deleteMany({ where: { contractId } });
    await tx.salesContract.deleteMany({ where: { id: contractId } });
    await tx.projectAddress.deleteMany({ where: { id: projectId, projectName: runId } });
    const events = await tx.notificationEvent.findMany({ where: { resourceId: contractId }, select: { id: true } });
    await tx.notification.deleteMany({ where: { eventId: { in: events.map(row => row.id) } } });
    await tx.notificationEvent.deleteMany({ where: { resourceId: contractId } });
    await tx.user.deleteMany({ where: { id: actorId } });
  }, { timeout: 30_000 });
  assert.equal(await db.salesContract.count({ where: { id: contractId } }), 0);
  assert.equal(await db.accountingFinancialRecord.count({ where: { contractId } }), 0);
  assert.equal(await db.contractApprovedPricingVersion.count({ where: { contractId } }), 0);
  assert.equal(await db.user.count({ where: { id: actorId } }), 0);
  assert.equal(await db.user.count({ where: { username: `${runId}-draft-auth` } }), 0);
  assert.equal(await db.contractPricingReadinessResult.count({ where: { contractId } }), 0);
  assert.equal(await db.shipmentQuantityEvidence.count({ where: { contractId } }), 0);
  assert.equal(await db.accountingContractFlag.count({ where: { contractId } }), 0);
}

async function run() {
  const template = await db.salesContract.findFirstOrThrow({ where: {
    partnerCaseId: null, items: { some: { productType: 'slab' } },
  }, include: { items: true, customer: true } });
  const productId = template.items.find(item => item.productType === 'slab')!.productId;
  const project = await db.projectAddress.create({ data: { id: projectId, customerId: template.customerId,
    address: 'QA exact slab destination', projectName: runId } });
  const input = {
    quantity: 3, kerfMeters: '0', sourceRows: [{ quantity: 3, sourceRowId: `${rowId}:source`,
      widthMeters: '1.8', lengthMeters: '2.95', widthDisplayUnit: 'm', lengthDisplayUnit: 'm' }],
    widthMeters: '1.75', lengthMeters: '2.95', sourceBatchId: `${rowId}:batch`, lastManualField: 'width',
    verticalCutSides: [], widthDisplayUnit: 'm', crossCutRateToman: '30000', lengthDisplayUnit: 'm',
    lastManualDimension: 'width', cuttingPricingMethod: 'squareMeter', packingPolicyVersion: 'packing-v1',
    pricingPolicyVersion: 'pricing-v1', baseMaterialRateToman: '22000000', roundingPolicyVersion: 'rounding-v1',
    squareMeterCutRateToman: '500000', calculationPolicyVersion: 'calculation-v1', longitudinalCutRateToman: '30000',
  } as const;
  const calculation = calculateSlab(parseSlabPolicyInput(input));
  assert(calculation.ok, JSON.stringify(calculation));
  const slab = calculation.result;
  assert.equal(slab.finishedAreaSquareMeters, '15.4875');
  assert.equal(slab.totalAmountToman, '358203750');
  const product = { rowId, productId, productType: 'slab', stoneName: 'اسلب آزمون ۱۰۰۷۹۵',
    length: 2.95, width: 1.75, lengthUnit: 'm', widthUnit: 'm', quantity: 3, squareMeters: 15.4875,
    slabPolicyInput: input, pricePerSquareMeter: 22000000, originalTotalPrice: 350460000,
    cuttingCost: 7743750, physicalCuttingCost: 7743750, totalPrice: 358203750,
    totalSubServiceCost: 0, finishingCost: 0, isMandatory: false, isCut: true,
    meta: { isLayer: false } };
  const data = { contractKind: 'collaboration', projectId, project: { id: projectId, address: project.address, projectName: runId }, customerId: template.customerId,
    customer: { id: template.customerId, firstName: template.customer.firstName, lastName: template.customer.lastName },
    products: [product], serviceRows: withService ? [{ id: 'qa-independent-cut', title: 'برش توافقی', totalPrice: '1500000' }] : [], discount: { enabled: false, baseSubtotal: staleZeroDiscountBase ? '351000000' : '350460000',
      amount: '0', percent: '0', currency: 'تومان' },
    payment: { currency: 'تومان', totalContractAmount: payable },
    ...(withService && !legacyService ? { monetaryRounding: roundContractPayableTotal(String(payable), 'تومان') } : {}) };
  const plan = buildLegacyContractMigrationPlan({ id: contractId, totalAmount: String(payable), contractData: data },
    1, CURRENT_CONTRACT_PRODUCT_POLICY_V3, true);
  assert(plan.ok, JSON.stringify(plan));
  await db.user.create({ data: { id: actorId, email: `${runId}@example.invalid`, username: runId,
    firstName: 'QA', lastName: 'Slab accounting', password: 'test-only-no-login', role: 'ADMIN', isActive: true,
    mustChangePassword: false } });
  if (draftPermission) await db.workspacePermission.create({ data: { userId: actorId, workspace: 'accounting', permissionLevel: 'admin' } });
  await db.salesContract.create({ data: { id: contractId, contractNumber: runId,
    title: runId, titlePersian: 'آزمون متراژ حسابداری اسلب', content: '', status: 'SIGNED',
    customerId: template.customerId, departmentId: template.departmentId,
    createdBy: actorId, responsibleSellerId: actorId, totalAmount: String(payable), currency: 'تومان', contractData: json(data),
    items: { create: { productId, productRowId: rowId, productType: 'slab', quantity: 3,
      unitPrice: '22000000', totalPrice: '358203750' } },
    productGraphState: { create: { schemaVersion: plan.graph.schemaVersion, revision: plan.graph.revision,
      graph: json(plan.graph), policySnapshot: json(CURRENT_CONTRACT_PRODUCT_POLICY_V3),
      inputHash: plan.provenanceHash, resultHash: plan.provenanceHash, totalAmountToman: '358203750' } },
    productGraphAudits: { create: { commandId: `${runId}:writer`, actorId, baseRevision: 0, resultRevision: 1,
      command: json({ kind: 'canonical-wizard-save', writerVersion: 1, policy: CURRENT_CONTRACT_PRODUCT_POLICY_V3 }),
      resultGraph: json(plan.graph), inputHash: plan.provenanceHash, resultHash: plan.provenanceHash } },
  } });
  const session = await createAuthoritativeSession(db, actorId, { ipAddress: '127.0.0.1', userAgent: 'SlabAccountingIntegrationQA' });
  const request = async (path: string, body: Record<string, unknown>, method = 'POST', expectedStatus = 200) => {
    const response = await fetch(`http://127.0.0.1:5000/api/${path}`, {
      method, headers: { 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE}=${session.token}` },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    const result = await response.json() as Record<string, any>;
    assert.equal(response.status, expectedStatus, JSON.stringify({ status: response.status, result }));
    if (expectedStatus !== 200) return result;
    assert.equal(result.success, true, JSON.stringify(result));
    return result.data;
  };
  const action = async (body: Record<string, unknown>) => {
    if (!directAccounting) return request('accounting/actions', body);
    const { executeAccountingAction } = await import('../accountingService');
    return executeAccountingAction(body as any, { userId: actorId, role: 'ADMIN', effectiveAuthority: {
      actorRole: 'ADMIN', workspace: 'accounting', workspacePermission: 'ADMIN',
      feature: 'accounting-actions-manage', featurePermission: 'EDIT',
    } });
  };
  let createCommand: Record<string, unknown> = { kind: 'CREATE_INVOICE', contractId, mode: 'FROM_CONTRACT_TOTAL',
    idempotencyKey: `${runId}:create`, correlationId: `${runId}:create` };
  if (replacement) {
    const prior = await db.accountingFinancialRecord.create({ data: {
      kind: 'INVOICE_CANDIDATE', status: 'VOIDED', sourceKind: 'SALES_CONTRACT', sourceId: contractId,
      contractId, customerId: template.customerId, amount: new Prisma.Decimal(payable * 10 - 10), currency: 'ریال',
      financiallyApprovedAt: new Date('2026-01-01T00:00:00Z'), financiallyApprovedBy: actorId, createdBy: actorId,
    } });
    const correction = await db.accountingCorrectionRequest.create({ data: { contractId, recordId: prior.id,
      category: 'OTHER', status: 'SALES_EDITED', accountantNote: 'Synthetic replacement approval', createdBy: actorId } });
    createCommand = { kind: 'CREATE_REPLACEMENT_INVOICE', contractId, correctionRequestId: correction.id,
      replacesRecordId: prior.id, idempotencyKey: `${runId}:replacement`, correlationId: `${runId}:replacement` };
  }
  const created = replacement ? await action(createCommand) : (await Promise.all([
    action(createCommand), action({ ...createCommand, idempotencyKey: runId + ':retry' }),
  ]).then(([first, replay]) => {
    assert.deepEqual(replay.affected.financialRecordIds, first.affected.financialRecordIds, 'concurrent draft starts resume the same full invoice');
    return first;
  }));
  const invoiceId = String(created.affected.financialRecordIds[0]);
  if (draftPermission) {
    const key = randomUUID();
    const user = await db.user.create({ data: { username: `${runId}-draft-auth`, email: `${key}@draft-auth.invalid`,
      password: 'non-login-fixture', firstName: 'آزمون', lastName: 'مجوز', role: 'USER', isActive: true, mustChangePassword: false } });
    try {
      await db.workspacePermission.create({ data: { userId: user.id, workspace: 'accounting', permissionLevel: 'edit' } });
      const feature = 'accounting_invoice_candidates_manage';
      await db.featurePermission.create({ data: { userId: user.id, workspace: 'accounting', feature, permissionLevel: 'none' } });
      const testSession = await createAuthoritativeSession(db, user.id, { userAgent: 'draft-auth-test', ipAddress: '127.0.0.1' });
      const send = async (number: string, cookie?: string) => fetch('http://127.0.0.1:5000/api/accounting/actions', {
        method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify({ kind: 'SAVE_INVOICE_DRAFT', invoiceId, systemInvoiceNumber: number, sepidarAmount: '' }),
      });
      const cookie = `${SESSION_COOKIE}=${testSession.token}`;
      const before = await db.accountingFinancialRecord.findUniqueOrThrow({ where: { id: invoiceId } });
      assert.equal((await send('denied')).status, 401);
      assert.equal((await send('denied', cookie)).status, 403);
      assert.deepEqual(await db.accountingFinancialRecord.findUniqueOrThrow({ where: { id: invoiceId } }), before,
        'rejected saves leave the existing draft unchanged');
      await db.featurePermission.update({ where: { userId_workspace_feature: { userId: user.id, workspace: 'accounting', feature } }, data: { permissionLevel: 'edit' } });
      const saved = await send('permitted-partial', cookie);
      assert.equal(saved.status, 200, await saved.text());
      const detailResponse = await fetch(`http://127.0.0.1:5000/api/accounting/contracts/${contractId}`, { headers: { cookie: `${SESSION_COOKIE}=${session.token}` } });
      assert.equal(detailResponse.status, 200);
      const detail = await detailResponse.json() as any;
      const record = detail.data.financialRecords.find((row: any) => row.id === invoiceId);
      assert.equal(record.draftDetails.systemInvoiceNumber, 'permitted-partial');
      assert.equal(record.draftDetails.sepidarAmount, '');
      assert.equal(record.financiallyApprovedAt, null);
      console.log('Draft HTTP authorization and persistence: PASS');
    } finally {
      await db.authSession.deleteMany({ where: { userId: user.id } });
      await db.recognizedBrowserProfile.deleteMany({ where: { userId: user.id } });
      await db.featurePermission.deleteMany({ where: { userId: user.id } });
      await db.workspacePermission.deleteMany({ where: { userId: user.id } });
      await db.user.deleteMany({ where: { id: user.id } });
    }
    return;
  }
  if (directAccounting && !replacement) {
    await action({ kind: 'SAVE_INVOICE_DRAFT', invoiceId, systemInvoiceNumber: 'partial-number', systemInvoiceDate: '', sepidarAmount: '' });
    const { getAccountingContractDetail } = await import('../accountingService');
    const detail = await getAccountingContractDetail(contractId);
    const saved = (detail as any).financialRecords.find((record: any) => record.id === invoiceId);
    assert.equal(saved.draftDetails.systemInvoiceNumber, 'partial-number');
    assert.equal(saved.draftDetails.systemInvoiceDate, '');
    assert.equal(saved.systemInvoiceNumber, null, 'saving does not financially approve or reserve the number');
    await assert.rejects(action({ kind: 'APPROVE_FINANCIAL_INVOICE', invoiceId, systemInvoiceNumber: 'partial-number',
      systemInvoiceDate: '', sepidarAmount: '', idempotencyKey: `${runId}:incomplete`, correlationId: `${runId}:incomplete` }));
    assert.equal(await db.accountingAuditLog.count({ where: { recordId: invoiceId, action: 'SAVE_INVOICE_DRAFT' } }), 1);
    assert.equal(await db.accountingAuditLog.count({ where: { recordId: invoiceId, action: 'APPROVE_FINANCIAL_INVOICE' } }), 0);
  }
  const before = await db.salesContract.findUniqueOrThrow({ where: { id: contractId }, include: { items: true, productGraphState: true } });
  const draft = await db.accountingFinancialRecord.findUniqueOrThrow({ where: { id: invoiceId }, include: { invoiceItems: true } });
  if (staleZeroDiscountBase) {
    const flag = await db.accountingContractFlag.create({ data: {
      contractId, sourceFinancialRecordId: invoiceId, category: 'AMOUNT_PRICING', severity: 'BLOCKER',
      title: 'نیازمند بررسی شواهد مالی', trackingCode: `financial-evidence:${invoiceId}`, createdBy: actorId,
      evidence: { code: 'FINANCIAL_EVIDENCE_CONFLICT', remediationKind: 'TECHNICAL_SUPPORT',
        technicalDetail: 'Contract discount base subtotal conflicts with canonical eligible rows' },
    } });
    const recheckCommand = { kind: 'RECHECK_FINANCIAL_EVIDENCE_REVIEW', contractId, reviewCaseId: flag.id };
    if (!directAccounting) {
      const user = await db.user.create({ data: {
        username: `${runId}-draft-auth`, email: `${runId}-recheck@example.invalid`,
        password: 'non-login-fixture', firstName: 'QA', lastName: 'Evidence review', role: 'USER',
        isActive: true, mustChangePassword: false,
      } });
      const workspace = 'accounting';
      await db.workspacePermission.create({ data: { userId: user.id, workspace, permissionLevel: 'edit' } });
      await db.featurePermission.createMany({ data: ['accounting_actions_manage', 'accounting_contracts_view']
        .map(feature => ({ userId: user.id, workspace, feature, permissionLevel: 'edit' })) });
      const userSession = await createAuthoritativeSession(db, user.id, { userAgent: 'financial-recheck-test', ipAddress: '127.0.0.1' });
      const headers = { cookie: `${SESSION_COOKIE}=${userSession.token}` };
      const api = 'http://127.0.0.1:5000/api/accounting';
      const getReview = async () => {
        const response = await fetch(`${api}/contracts/${contractId}`, { headers });
        assert.equal(response.status, 200);
        const result = await response.json() as any;
        return result.data.financialEvidenceReviewCases.find((item: any) => item.id === flag.id);
      };
      assert.equal((await getReview()).canRetryReconciliation, false);
      const denied = await fetch(`${api}/actions`, { method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(recheckCommand) });
      assert.equal(denied.status, 403, await denied.text());
      assert.equal((await db.accountingContractFlag.findUniqueOrThrow({ where: { id: flag.id } })).status, 'OPEN');
      await db.workspacePermission.update({
        where: { userId_workspace: { userId: user.id, workspace } }, data: { permissionLevel: 'admin' },
      });
      assert.equal((await getReview()).canRetryReconciliation, true);
      if (recheckBrowser) {
        const { chromium, expect } = await import('@playwright/test');
        const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL });
        try {
          const origin = 'http://localhost:3000';
          const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
          await context.addCookies([{ name: SESSION_COOKIE, value: userSession.token, url: origin }]);
          const page = await context.newPage();
          await page.goto(`${origin}/dashboard/accounting/contracts/${contractId}/financial-evidence-reviews/${flag.id}`);
          const [response] = await Promise.all([
            page.waitForResponse(result => result.url().endsWith('/api/accounting/actions') &&
              result.request().method() === 'POST'),
            page.getByRole('button', { name: 'بازآزمایی شواهد' }).click(),
          ]);
          assert.equal(response.status(), 200);
          await expect(page.getByRole('link', { name: 'ادامه تأیید مالی' })).toBeVisible();
          await expect(page.getByText('آماده ادامه تأیید مالی', { exact: true })).toBeVisible();
          await expect(page.getByRole('button', { name: 'بازآزمایی شواهد' })).toHaveCount(0);
        } finally {
          await browser.close();
        }
      } else {
        const response = await fetch(`${api}/actions`, { method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(recheckCommand) });
        assert.equal(response.status, 200, await response.clone().text());
        assert.equal((await response.json() as any).data.status, 'APPLIED');
      }
      const rechecked = await getReview();
      assert.equal(rechecked.canRetryReconciliation, false);
      assert.equal(rechecked.readyForFinancialApproval, true);
      assert.equal(rechecked.audit.lastRecheckedBy, 'QA Evidence review');
    } else {
      await action(recheckCommand);
    }
    const resolved = await db.accountingContractFlag.findUniqueOrThrow({ where: { id: flag.id } });
    assert.equal(resolved.status, 'RESOLVED');
    assert.equal(object(resolved.evidence).resolutionMode, 'RECONCILED_BY_EVIDENCE_RECHECK');
    assert.deepEqual(await db.accountingFinancialRecord.findUniqueOrThrow({
      where: { id: invoiceId }, include: { invoiceItems: true },
    }), draft);
  }
  await action({ kind: 'APPROVE_FINANCIAL_INVOICE', invoiceId,
    systemInvoiceNumber: `QA-SLAB-${randomUUID()}`, systemInvoiceDate: new Date().toISOString().slice(0, 10),
    sepidarAmount: String(payable * 10), idempotencyKey: `${runId}:approve`, correlationId: `${runId}:approve` });
  const approved = await db.accountingFinancialRecord.findUniqueOrThrow({ where: { id: invoiceId }, include: { invoiceItems: true } });
  assert.equal(approved.status, 'ISSUED');
  assert(approved.financiallyApprovedAt);
  assert.equal(approved.amount.toString(), String(payable * 10));
  assert.equal(approved.sepidarAmount!.toString(), String(payable * 10));
  assert.deepEqual(approved.sourceSnapshot, draft.sourceSnapshot);
  assert.deepEqual(approved.invoiceItems, draft.invoiceItems);
  const after = await db.salesContract.findUniqueOrThrow({ where: { id: contractId }, include: { items: true, productGraphState: true } });
  assert.deepEqual(after.contractData, before.contractData);
  assert.deepEqual(after.items, before.items);
  assert.deepEqual(after.productGraphState, before.productGraphState);
  assert.equal(after.totalAmount!.toString(), String(payable));
  const version = await db.contractApprovedPricingVersion.findFirstOrThrow({ where: { contractId }, include: { rows: true } });
  assert.equal(version.rows.length, 1);
  assert.equal(version.rows[0].contractedQuantity.toString(), '15.4875');
  assert.equal(version.rows[0].canonicalAllInTotal.toString(), '358203750');
  if (withService) {
    assert.equal(version.grossAmount.toString(), '358203750');
    assert.equal(version.netAmount.toString(), '358203750');
    assert.equal(object(version.sourceEvidence).financialApproval.payable.serviceAmount, '1500000.000000000000');
    assert.equal(object(version.sourceEvidence).financialApproval.payable.amount, '359703750.000000000000');
  }
  if (staleZeroDiscountBase) {
    const discount = object(version.sourceEvidence).discount;
    assert.equal(discount.rawBaseSubtotal, '351000000.000000000000');
    assert.equal(discount.baseSubtotal, '350460000.000000000000');
    assert.equal(version.discountAmount.toString(), '0');
  }
  const normalization = object(version.sourceEvidence).quantityPrecisionEvidence[0];
  assert.equal(normalization.rawSnapshotAreaSquareMeters, '15.4875');
  assert.equal(normalization.rawCanonicalAreaSquareMeters, '15.4875');
  assert.equal(normalization.differenceSquareMeters, '0');
  assert.equal(await db.accountingContractFlag.count({ where: { contractId, status: 'OPEN' } }), 0);
  const readiness = await db.contractPricingReadinessResult.findFirstOrThrow({ where: { contractId, status: 'READY' } });
  assert.equal(readiness.quantityTotal!.toString(), '15.4875');
  const shipmentQuantity = await db.shipmentQuantityEvidence.findFirstOrThrow({ where: { contractId, kind: 'CONTRACTED_SET' } });
  assert.equal(shipmentQuantity.quantity.toString(), '15.4875');
  assert.equal(await db.shipmentQuantityEvidence.count({ where: { contractId, kind: 'EVIDENCE_CONFLICT' } }), 0);
  assert.equal(await db.accountingAuditLog.count({ where: { contractId, action: 'APPROVE_FINANCIAL_INVOICE' } }), 1);
  if (directAccounting) {
    console.log(`Real accounting service and database approval${withService ? ' with independent service' : ''}: PASS`);
    return;
  }
  const finalized: Array<{ id: string; lines: any[]; finalizedAt: Date }> = [];
  for (const [index, amount] of ['5.1625', '10.325'].entries()) {
    const driverId = randomUUID(), vehicleId = randomUUID(), loadingId = randomUUID(), turnId = randomUUID();
    const expiresAt = new Date(Date.now() + 86_400_000 * 365);
    await db.externalDriver.create({ data: { id: driverId, firstName: 'QA', lastName: runId,
      nationalCode: createHash('sha256').update(driverId).digest('hex').replace(/[a-f]/g, '1').slice(0, 10),
      phone: `09${Date.now().toString().slice(-9)}`, licenceNumber: driverId, licenceClass: '1', licenceExpiresAt: expiresAt,
      status: 'ACTIVE', statusRecordedBy: actorId, createdBy: actorId,
      documents: { create: { documentType: 'DRIVING_LICENCE', reference: runId, expiresAt, recordedBy: actorId } } } });
    await db.externalVehicle.create({ data: { id: vehicleId, vehicleType: 'QA truck', status: 'ACTIVE',
      statusRecordedBy: actorId, createdBy: actorId,
      plates: { create: { plate: vehicleId, normalizedPlate: vehicleId, effectiveFrom: new Date(), reason: runId, recordedBy: actorId } },
      documents: { create: { documentType: 'VEHICLE_REGISTRATION', reference: runId, expiresAt, recordedBy: actorId } } } });
    await db.externalDriverVehicleAssignment.create({ data: { driverId, vehicleId, effectiveFrom: new Date(), reason: runId, recordedBy: actorId } });
    await db.driverBiometricEnrollment.create({ data: { externalDriverId: driverId, status: 'ACTIVE',
      confirmationPhone: '09120000000', enrolledBy: actorId } });
    await db.logisticsLoading.create({ data: { id: loadingId, loadingNumber: `${runId}-${index}`, customerId: template.customerId,
      projectId, createdBy: actorId, lines: { create: { sourceContractId: contractId, sourceContractItemId: after.items[0].id,
        productRowId: rowId, productId, quantity: amount, unit: 'squareMeter' } } } });
    await db.guardDriverQueueTurn.create({ data: { id: turnId, driverSource: 'EXTERNAL', status: 'RESERVED_FOR_LOADING',
      externalDriverId: driverId, externalVehicleId: vehicleId, admittedAt: new Date(), admittedBy: actorId,
      admissionSnapshot: { schemaVersion: 1, externalDriverId: driverId, externalVehicleId: vehicleId },
      integrityHash: createHash('sha256').update(turnId).digest('hex'), loadingId,
      availableAt: new Date(), availableBy: actorId, reservedAt: new Date(), reservedBy: actorId } });
    const saveDraft = (quantity: string) => request(`logistics/loadings/${loadingId}/canonical-allocations/${turnId}`,
      { lines: [{ sourceContractItemId: after.items[0].id, quantity, unit: 'squareMeter' }] }, 'PUT');
    if (index === 1) {
      await saveDraft('10.3251');
      await request(`logistics/loadings/${loadingId}/finalize`, { idempotencyKey: `${runId}:over` }, 'POST', 409);
      assert.equal(await db.logisticsAllocationRevision.count({ where: { loadingId } }), 0);
    }
    await saveDraft(amount);
    const result = await request(`logistics/loadings/${loadingId}/finalize`, { idempotencyKey: `${runId}:finalize:${index}` });
    const revision = await db.logisticsAllocationRevision.findUniqueOrThrow({ where: { id: result.revisions[0].id }, include: { lines: true } });
    assert.equal(revision.lines[0].quantity.toString(), amount);
    finalized.push(revision);
  }
  const projection = await readShipmentQuantityProjection(db, { contractId });
  assert.equal(projection.rows[0].quantities!.contracted, '15.4875');
  assert.equal(projection.rows[0].quantities!.finalizedReserved, '15.4875');
  assert.equal(projection.rows[0].quantities!.availableToLoad, '0.000');
  if (documentsConcurrency || documentsBrowser) {
    for (const revision of finalized) {
      const existing = await db.accountingDispatchCandidate.findUnique({ where: { allocationRevisionId: revision.id }, include: { workItem: true } });
      if (existing) {
        assert.equal(existing.status, 'PENDING');
        assert.equal(existing.workItem?.status, 'OPEN');
      } else {
        await db.accountingDispatchCandidate.create({ data: { allocationRevisionId: revision.id, workItem: { create: {} } } });
      }
    }
    if (documentsConcurrency) execFileSync(process.execPath, [require.resolve('tsx/cli'), path.join(__dirname, 'dispatchDocumentsIssuanceConcurrency.test.ts')], {
      cwd: path.resolve(__dirname, '../../..'), env: { ...process.env, CUSTOMER_SHIPMENT_STATEMENTS_ENABLED: 'true' },
      stdio: 'inherit', timeout: 240_000,
    });
    if (documentsBrowser) execFileSync('npm', ['run', 'test:accounting-dispatch-documents:e2e:real'], {
      cwd: path.resolve(__dirname, '../../../..'), env: process.env, stdio: 'inherit', timeout: 240_000,
    });
  }
  // Exercise the persisted financial/logistics binding without activating the
  // globally paused statement workflow for other local contracts.
  const rollback = Symbol('isolated priced ledger rollback');
  const controlsBefore = [await db.shipmentStatementCutover.findUnique({ where: { id: 'customer-shipment-statements' } }),
    await db.shipmentStatementOperationsControl.findUnique({ where: { id: 'customer-shipment-statements' } })];
  const existingEvents = await db.dispatchPricedAllocationEvent.findMany({ where: { allocationRevisionId: { in: finalized.map(row => row.id) } } });
  const boundDuringFinalization = existingEvents.length > 0;
  if (boundDuringFinalization) {
    assert.equal(existingEvents.length, 2);
    assert.equal(existingEvents.reduce((sum, event) => sum.plus(event.quantity), new Prisma.Decimal(0)).toString(), '15.4875');
    assert.equal(existingEvents.reduce((sum, event) => sum.plus(event.grossAmount), new Prisma.Decimal(0)).toString(), '358203750');
    assert.equal(await db.logisticsAllocationRevisionPricing.count({ where: { allocationRevisionId: { in: finalized.map(row => row.id) }, contractId } }), 2);
  } else try {
    await db.$transaction(async tx => {
      const manifest = await tx.shipmentStatementMigrationManifest.create({ data: { migrationName: runId,
        schemaVersion: 1, sourceSchemaHash: 'e'.repeat(64), createdBy: actorId } });
      await tx.shipmentStatementCutover.update({ where: { id: 'customer-shipment-statements' }, data: { enabled: true,
        cutoverAt: new Date(0), activatedAt: new Date(), activatedBy: actorId, manifestId: manifest.id, integrityHash: 'f'.repeat(64) } });
      await tx.shipmentStatementOperationsControl.update({ where: { id: 'customer-shipment-statements' }, data: { paused: false } });
      for (const revision of finalized) {
        await bindFinalizedAllocationPricing(createPrismaAllocationPricingBindingPort(tx), {
          allocationRevisionId: revision.id, finalizedAt: revision.finalizedAt, actorId,
          scope: { customerId: template.customerId, projectId, destination: project.address }, expectedCurrency: 'تومان',
          lines: revision.lines.map(line => ({ allocationRevisionLineId: line.id, contractId, contractItemId: after.items[0].id,
            productRowId: rowId, quantity: line.quantity.toString(), unit: 'squareMeter' })),
        }, { CUSTOMER_SHIPMENT_STATEMENTS_ENABLED: 'true' });
      }
      const events = await tx.dispatchPricedAllocationEvent.findMany({ where: { allocationRevisionId: { in: finalized.map(row => row.id) } } });
      assert.equal(events.length, 2);
      assert.equal(events.reduce((sum, event) => sum.plus(event.quantity), new Prisma.Decimal(0)).toString(), '15.4875');
      assert.equal(events.reduce((sum, event) => sum.plus(event.grossAmount), new Prisma.Decimal(0)).toString(), '358203750');
      throw rollback;
    }, { timeout: 30_000 });
  } catch (error) { if (error !== rollback) throw error; }
  assert.deepEqual([await db.shipmentStatementCutover.findUnique({ where: { id: 'customer-shipment-statements' } }),
    await db.shipmentStatementOperationsControl.findUnique({ where: { id: 'customer-shipment-statements' } })], controlsBefore);
  const templateAfter = await db.salesContract.findUniqueOrThrow({ where: { id: template.id }, include: { items: true, customer: true } });
  assert.deepEqual(templateAfter, template, 'the existing source contract must remain untouched');
  console.log(JSON.stringify({ result: 'PASS', path: 'HTTP /api/accounting/actions', runId,
    status: approved.status, exactArea: product.squareMeters, accountingArea: version.rows[0].contractedQuantity.toString(),
    amountToman: after.totalAmount!.toString(), invoiceRial: approved.amount.toString(), readiness: readiness.status,
    normalization, immutableContractAndGraph: true, immutableInvoiceSnapshotAndItems: true,
    logistics: { partialQuantities: ['5.1625', '10.325'], reserved: '15.4875', available: '0.000',
      overAllocationRejected: true, pricedGrossToman: '358203750', boundDuringFinalization, pricedBindingRolledBack: !boundDuringFinalization } }));
}

async function main() {
  if (cleanupRunId) {
    contractId = (await db.salesContract.findUniqueOrThrow({ where: { contractNumber: runId } })).id;
    actorId = (await db.user.findUniqueOrThrow({ where: { username: runId } })).id;
    projectId = (await db.projectAddress.findFirst({ where: { projectName: runId } }))?.id || projectId;
    return;
  }
  await run();
}

main().finally(async () => {
  try { await cleanup(); console.log('Synthetic contract, financial records, pricing and actor cleanup: PASS'); }
  finally { await db.$disconnect(); }
}).catch(error => { console.error(error); process.exitCode = 1; });
