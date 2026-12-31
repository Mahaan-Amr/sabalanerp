import { customerBalanceCutoff, readCustomerBalances } from '../services/customerBalances';
import { createHash, randomUUID } from 'node:crypto';
import express, { type RequestHandler, Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { protect } from '../middleware/auth';
import { FEATURES, FEATURE_PERMISSIONS, requireFeatureAccess, requireNarrowFeatureAccess } from '../middleware/feature';
import { requireWorkspaceAccessWithClient, WORKSPACE_PERMISSIONS, WORKSPACES, type WorkspaceRequest } from '../middleware/workspace';
import { createAccountingLedgerAdministration } from '../services/accountingLedgerAdministration';
import { AccountingLedgerError, accountingAccessProfileFromPermission, createAccountingLedgerApplication, type AccountingAccessProfile } from '../services/accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository, listLedgerVouchers, listPostedJournal, listPostedTrialBalance, readLedgerVoucherEvidence, verifyLedgerAuditChain } from '../services/accountingLedgerPrismaRepository';
import { AccountingCustomerTreasuryError } from '../services/accountingCustomerTreasury';
import { attributeCustomerOpening } from '../services/accountingCustomerOpeningAttribution';
import { importBankStatementFilePrisma, resolveBankFileExceptionPrisma } from '../services/accountingBankFileImport';
import { resolveNarrowFeatureAccess } from '../services/narrowFeatureAccess';
import { customerCollectionHistory, recordCustomerCollection } from '../services/accountingCustomerCollections';
import { resolveCustomerWorkspace, listCustomerWorkspaceAccounts, readCustomerWorkspace, readCustomerWorkspaceContext, readCustomerAllocationCommandStatus, recordCustomerAccountOperation, recordCustomerWorkspaceTreasury } from '../services/accountingCustomerWorkspace';
import { customerCommandArray, parseCustomerAccountOperation, signedRials, validDate, wholeRials } from '../services/parseCustomerAccountOperation';
import { cancelCustomerAllocationIntent, prepareCustomerAllocationIntent, readCustomerAllocationIntent, readCustomerAllocationIntentByCommand, reconcileCustomerAllocationIntent } from '../services/accountingCustomerAllocationIntent';
import {
  allocateCustomerReceiptPrisma,
  backfillApprovedSalesContractCustomers,
  bindTaxOutboxChannelPrisma,
  cancelCustomerAccountingRelationship,
  confirmBankMatchPrisma,
  configureTaxSubmissionChannelPrisma,
  createAccountingTaxRulePrisma,
  createBankImportMappingPrisma,
  createControlTransferPolicyPrisma,
  createCustomerPostingRulePrisma,
  createReceivableCheckPrisma,
  readCustomerStatement, exportCustomerStatementPrisma,
  importBankStatementLinePrisma,
  issuePettyCashAdvancePrisma,
  listCustomerAccountsPrisma,
  listTaxOverviewPrisma,
  readTaxInvoiceAttemptsPrisma,
  listTreasuryOverviewPrisma,
  listTreasuryBankLinesPrisma,
  listTreasurySummaryPrisma,
  searchTreasuryCustomerProfilesPrisma,
  projectCustomerAccountPrisma,
  publishDestinationAcceptanceEvidencePrisma,
  publishVatInputEvidencePrisma,
  proposeBankMatchesPrisma,
  recognizeCustomerSalePrisma,
  recognizeCustomerReturnPrisma,
  recordCashCountPrisma,
  recordCustomerReceiptPrisma,
  recordInternalTreasuryTransferPrisma,
  reconcileVatPeriodPrisma,
  reverseBankMatchPrisma,
  settlePettyCashAdvancePrisma,
  reverseCustomerAllocationPrisma,
  transitionReceivableCheckPrisma,
} from '../services/accountingCustomerTreasuryPrisma';

const router = express.Router();
const administration = createAccountingLedgerAdministration(prisma);
const ledger = createAccountingLedgerApplication(createAccountingLedgerPrismaRepository(prisma, false, 'manual'), {
  now: () => new Date(),
  nextReference: () => `عطف-${randomUUID()}`,
});

const auditAccessDenial = async ({ req, requiredPermission, effectivePermission, reason }: {
  req: WorkspaceRequest; requiredPermission: string; effectivePermission: string | null; reason: string;
}) => createAccountingLedgerPrismaRepository(prisma).transaction((tx) => tx.appendAudit({
  action: 'ACCOUNTING_ACCESS_DENIED', result: 'DENIED', actorId: req.user?.id || 'ناشناس',
  effectiveProfile: effectivePermission === 'admin' ? 'ACCOUNTING_MANAGER' : effectivePermission === 'edit' ? 'ACCOUNTANT' : 'VIEWER',
  entityType: 'ACCOUNTING_ROUTE', entityId: req.path,
  correlationId: String(req.get('X-Correlation-ID') || randomUUID()),
  reason: `رد دسترسی: ${reason}`,
  payloadHash: createHash('sha256').update(`${req.method}:${req.path}:${requiredPermission}:${effectivePermission || 'none'}`).digest('hex'),
  sessionContext: { method: req.method, path: req.path, requiredPermission, effectivePermission, reason },
}));

const accountingAccess = (requiredPermission: 'view' | 'edit' | 'admin') => [
  protect,
  requireWorkspaceAccessWithClient(prisma, WORKSPACES.ACCOUNTING, requiredPermission, auditAccessDenial),
];
const viewAccess = accountingAccess(WORKSPACE_PERMISSIONS.VIEW);
const editAccess = accountingAccess(WORKSPACE_PERMISSIONS.EDIT);
const managerAccess = accountingAccess(WORKSPACE_PERMISSIONS.ADMIN);
const customerPostingAccess = [...editAccess, requireFeatureAccess(FEATURES.ACCOUNTING_CUSTOMER_POSTING_MANAGE, FEATURE_PERMISSIONS.EDIT)];
const treasuryCommandAccess = [...editAccess, requireFeatureAccess(FEATURES.ACCOUNTING_TREASURY_MANAGE, FEATURE_PERMISSIONS.EDIT)];
const preventPrivateReadCaching: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
};
const treasuryReadAccess = [preventPrivateReadCaching, ...viewAccess];
const taxCommandAccess = [...viewAccess, requireNarrowFeatureAccess(FEATURES.ACCOUNTING_TAX_SUBMISSIONS_MANAGE, FEATURE_PERMISSIONS.EDIT)];
const taxManagerAccess = [...managerAccess, requireNarrowFeatureAccess(FEATURES.ACCOUNTING_TAX_SUBMISSIONS_MANAGE, FEATURE_PERMISSIONS.EDIT)];
const exportAccess = [...viewAccess, requireNarrowFeatureAccess(FEATURES.ACCOUNTING_CUSTOMER_STATEMENTS_EXPORT, FEATURE_PERMISSIONS.VIEW)];
const evidenceCommandAccess = [...viewAccess, requireNarrowFeatureAccess(FEATURES.ACCOUNTING_EVIDENCE_MANAGE, FEATURE_PERMISSIONS.EDIT)];

const profileOf = (req: WorkspaceRequest): AccountingAccessProfile => accountingAccessProfileFromPermission(req.workspacePermission);
const actorOf = (req: WorkspaceRequest) => {
  const featurePermission = (req as WorkspaceRequest & { featurePermission?: string }).featurePermission;
  const workspaceProfile = profileOf(req);
  const profile: AccountingAccessProfile = featurePermission === FEATURE_PERMISSIONS.ADMIN
    ? 'ACCOUNTING_MANAGER'
    : featurePermission === FEATURE_PERMISSIONS.EDIT && workspaceProfile === 'VIEWER'
      ? 'ACCOUNTANT'
      : workspaceProfile;
  return ({
  id: req.user!.id,
  profile,
  isGlobalAdmin: req.user?.role === 'ADMIN',
  });
};

const serialize = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, item) => (
  typeof item === 'bigint' ? item.toString() : item
)));

const run = (handler: (req: WorkspaceRequest) => Promise<unknown>) => async (req: WorkspaceRequest, res: Response) => {
  try {
    res.json({ success: true, data: serialize(await handler(req)) });
  } catch (error) {
    const failure = error as { code?: string; meta?: { code?: string } } | undefined;
    if (failure?.code === 'P2034' || (failure?.code === 'P2010' && failure.meta?.code === '40001')) {
      res.status(409).json({ success: false, code: 'ACCOUNTING_CONCURRENT_CHANGE', error: 'حساب هم‌زمان تغییر کرده است؛ اطلاعات را به‌روز کنید و فرمان را دوباره بررسی کنید.' });
      return;
    }
    if (error instanceof AccountingLedgerError || error instanceof AccountingCustomerTreasuryError) {
      await createAccountingLedgerPrismaRepository(prisma).transaction((tx) => tx.appendAudit({
        action: 'ACCOUNTING_COMMAND_DENIED', result: 'DENIED', actorId: req.user?.id || 'ناشناس',
        effectiveProfile: profileOf(req), entityType: 'ACCOUNTING_COMMAND', entityId: req.params.id || req.path,
        correlationId: String(req.get('X-Correlation-ID') || randomUUID()), reason: error.message,
        payloadHash: createHash('sha256').update(`${req.method}:${req.path}:${error.code}`).digest('hex'),
        sessionContext: { method: req.method, path: req.path, code: error.code },
      }));
      res.status(error.status).json({ success: false, code: error.code, error: error.message });
      return;
    }
    console.error('Accounting ledger request failed:', error);
    res.status(500).json({ success: false, error: 'انجام عملیات دفترکل با خطا روبه‌رو شد.' });
  }
};

router.patch('/customer-relationships/:id/cancel', ...managerAccess, run((req) => cancelCustomerAccountingRelationship(prisma, {
  relationshipId: req.params.id, relationshipVersion: Number(req.body.relationshipVersion),
  cancelledAt: validDate(req.body.cancelledAt, 'تاریخ لغو رابطه فروش'), actor: actorOf(req),
})));

import { reconcileDispatchExit, dispatchReviews } from '../services/salesDispatchInvoice/settlement';
import { settleDiscount } from '../services/salesDispatchInvoice/settlementDiscount';
import { correctCommercialInvoice } from '../services/salesDispatchInvoice/financialCorrection';
import { completeDispatchCost } from '../services/salesDispatchInvoice/dispatchCost';

const dispatchManagerAccess = [...managerAccess,
  requireFeatureAccess(FEATURES.ACCOUNTING_CUSTOMER_POSTING_MANAGE, FEATURE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.ACCOUNTING_TREASURY_MANAGE, FEATURE_PERMISSIONS.EDIT)];
router.get('/customer-sales/dispatch-reviews', ...dispatchManagerAccess, preventPrivateReadCaching,
  run(req=>dispatchReviews(prisma,actorOf(req))));
router.post('/customer-sales/dispatch-reviews/:id/reconcile', ...dispatchManagerAccess,
  run(req=>reconcileDispatchExit(prisma,{exitId:req.params.id,invoiceId:String(req.body.invoiceId||''),
    reason:String(req.body.reason||''),actor:actorOf(req)})));
router.post('/customer-sales/dispatch-invoices/:id/discounts', ...dispatchManagerAccess,
  run(req=>settleDiscount(prisma,req.params.id,actorOf(req).id,req.body)));
router.post('/customer-sales/dispatch-invoices/:id/corrections', ...dispatchManagerAccess,
  run(req=>correctCommercialInvoice(prisma,req.params.id,actorOf(req).id,req.body)));
router.post('/customer-sales/dispatch-postings/:id/cost', ...dispatchManagerAccess,
  run(req=>completeDispatchCost(prisma,{invoiceId:req.params.id,actor:actorOf(req)})));
router.post('/customer-sales/dispatch-postings/:id/document', ...dispatchManagerAccess,
  requireNarrowFeatureAccess(FEATURES.ACCOUNTING_TAX_SUBMISSIONS_MANAGE, FEATURE_PERMISSIONS.EDIT),
  run(req=>completeDispatchCost(prisma,{invoiceId:req.params.id,actor:actorOf(req),reconcileDocument:true})));

router.post('/customer-sales/recognize', ...customerPostingAccess, run((req) => {
  const evidence = { ...req.body.evidence, occurredAt: validDate(req.body.evidence?.occurredAt, 'زمان شاهد انتقال کنترل') };
  return recognizeCustomerSalePrisma(prisma, {
    ...req.body,
    transferredAt: validDate(req.body.transferredAt, 'زمان انتقال کنترل'),
    dueAt: validDate(req.body.dueAt, 'سررسید صورتحساب'),
    evidence,
    lines: (req.body.lines || []).map((line: any) => ({ ...line, netRials: wholeRials(line.netRials),
      taxRials: wholeRials(line.taxRials), costRials: wholeRials(line.costRials) })),
    actor: actorOf(req),
  });
}));
router.post('/customer-sales/returns/recognize', ...customerPostingAccess, run((req) => recognizeCustomerReturnPrisma(prisma, {
  ...req.body, returnedAt: validDate(req.body.returnedAt, 'زمان برگشت تأییدشده'),
  evidenceIds: (req.body.evidenceIds || []).map(String),
  lines: (req.body.lines || []).map((line: any) => ({ ...line, netRials: wholeRials(line.netRials),
    taxRials: wholeRials(line.taxRials), costRials: wholeRials(line.costRials) })),
  correlationId: String(req.body.correlationId || req.get('X-Correlation-ID') || randomUUID()), actor: actorOf(req),
})));

router.post('/customer-sales/control-transfer-policies', ...managerAccess, run((req) => createControlTransferPolicyPrisma(prisma, {
  ...req.body, version: Number(req.body.version), effectiveFrom: validDate(req.body.effectiveFrom, 'تاریخ اثر سیاست انتقال کنترل'),
  effectiveTo: req.body.effectiveTo ? validDate(req.body.effectiveTo, 'پایان اثر سیاست انتقال کنترل') : undefined,
  exceptionOccurredAt: req.body.exceptionOccurredAt ? validDate(req.body.exceptionOccurredAt, 'زمان وقوع استثنای قراردادی') : undefined,
  actor: actorOf(req),
})));
router.get('/customer-sales/posting-rules', ...viewAccess, run(async () => {
  const context = await administration.getContext();
  return context ? prisma.accountingCustomerPostingRule.findMany({ where: { legalEntityId: context.id }, orderBy: { effectiveFrom: 'desc' } }) : [];
}));
router.post('/customer-sales/posting-rules', ...managerAccess, run((req) => createCustomerPostingRulePrisma(prisma, {
  ...req.body, version: Number(req.body.version), effectiveFrom: validDate(req.body.effectiveFrom, 'تاریخ اثر قاعده ثبت مشتری'),
  effectiveTo: req.body.effectiveTo ? validDate(req.body.effectiveTo, 'پایان اثر قاعده ثبت مشتری') : undefined,
  actor: actorOf(req),
})));
router.post('/evidence/destination-acceptances', ...evidenceCommandAccess, run((req) => publishDestinationAcceptanceEvidencePrisma(prisma, {
  sourceId: String(req.body.sourceId || ''), sourceVersion: Number(req.body.sourceVersion),
  contractId: String(req.body.contractId || ''), contractVersion: Number(req.body.contractVersion),
  pricingVersionId: String(req.body.pricingVersionId || ''), occurredAt: validDate(req.body.occurredAt, 'زمان پذیرش مقصد'),
  productRows: (req.body.productRows || []).map((row: any) => ({ id: String(row.id || ''), quantity: String(row.quantity || '') })),
  actorId: req.user?.id || 'ناشناس',
})));
router.post('/evidence/vat-inputs', ...evidenceCommandAccess, run((req) => publishVatInputEvidencePrisma(prisma, {
  legalEntityId: String(req.body.legalEntityId || ''), fiscalYearId: String(req.body.fiscalYearId || ''),
  periodId: String(req.body.periodId || ''), kind: req.body.kind, amountRials: signedRials(req.body.amountRials),
  sourceType: String(req.body.sourceType || ''), sourceId: String(req.body.sourceId || ''),
  sourceVersion: Number(req.body.sourceVersion), payload: req.body.payload,
  occurredAt: validDate(req.body.occurredAt, 'زمان شاهد ارزش افزوده'),
})));

router.get('/customer-balances', ...viewAccess, preventPrivateReadCaching, run(async req => {
  const { customerId, search, page, pageSize, asOf } = req.query;
  const report = await readCustomerBalances(prisma, { actorId:req.user!.id,
    customerId:customerId===undefined ? undefined : String(customerId), search:String(search ?? ''),
    all:req.query.all==='true', page:Number(page ?? 1), pageSize:Number(pageSize ?? 25), asOf:customerBalanceCutoff(asOf),
  });
  const access = await resolveNarrowFeatureAccess(prisma, { userId:req.user!.id, role:req.user!.role,
    workspace:WORKSPACES.ACCOUNTING, feature:FEATURES.ACCOUNTING_CUSTOMER_STATEMENTS_EXPORT,
    requiredPermission:FEATURE_PERMISSIONS.VIEW });
  return { ...report, canExport:access.allowed };
}));

router.get('/customer-accounts', ...viewAccess, preventPrivateReadCaching, run(async req => {
  const canReviewDispatch=profileOf(req)==='ACCOUNTING_MANAGER' && (await Promise.all(
    [FEATURES.ACCOUNTING_TREASURY_MANAGE, FEATURES.ACCOUNTING_CUSTOMER_POSTING_MANAGE].map(feature=>
      resolveNarrowFeatureAccess(prisma,{userId:req.user!.id,role:req.user!.role,workspace:WORKSPACES.ACCOUNTING,
        feature,requiredPermission:FEATURE_PERMISSIONS.EDIT})))).every(access=>access.allowed);
  return {canReviewDispatch,...await listCustomerWorkspaceAccounts(prisma, {actorId:req.user!.id,
  search: String(req.query.search || ''), page: Number(req.query.page), pageSize: Number(req.query.pageSize),
  asOf: validDate(req.query.asOf || new Date().toISOString(), 'زمان گزارش'),
})};
}));
router.post('/customer-accounts/:id/collections', ...customerPostingAccess, preventPrivateReadCaching, run(req =>
  recordCustomerCollection(prisma, req.params.id, actorOf(req), req.body)));
router.get('/customer-accounts/:id', ...viewAccess, preventPrivateReadCaching, run(async req => {
  const asOf = validDate(req.query.asOf || new Date().toISOString(), 'زمان گزارش');
  const [data, exportCapability, treasuryCapability, postingCapability] = await Promise.all([
    readCustomerWorkspace(prisma, { id: req.params.id, userId: req.user!.id, asOf,
      openingBasisAt: req.query.openingBasisAt == null ? undefined : validDate(req.query.openingBasisAt, 'تاریخ مبنای افتتاحیه') }),
    resolveNarrowFeatureAccess(prisma, { userId: req.user!.id, role: req.user!.role, workspace: WORKSPACES.ACCOUNTING, feature: FEATURES.ACCOUNTING_CUSTOMER_STATEMENTS_EXPORT, requiredPermission: FEATURE_PERMISSIONS.VIEW }),
    resolveNarrowFeatureAccess(prisma, { userId: req.user!.id, role: req.user!.role, workspace: WORKSPACES.ACCOUNTING, feature: FEATURES.ACCOUNTING_TREASURY_MANAGE, requiredPermission: FEATURE_PERMISSIONS.EDIT }),
    resolveNarrowFeatureAccess(prisma, { userId: req.user!.id, role: req.user!.role, workspace: WORKSPACES.ACCOUNTING, feature: FEATURES.ACCOUNTING_CUSTOMER_POSTING_MANAGE, requiredPermission: FEATURE_PERMISSIONS.EDIT }),
  ]);
  const editable = data.partyWritable && ['edit', 'admin'].includes(req.workspacePermission || '');
  const collections = data.profile ? await customerCollectionHistory(prisma, data.profile.id, asOf) : [];
  return { ...data, collections, capabilities: { canViewEvidence: req.workspacePermission === WORKSPACE_PERMISSIONS.ADMIN, canExport: Boolean(data.profile && exportCapability.allowed),
    canReverseSettlement: editable && profileOf(req) === 'ACCOUNTING_MANAGER' && treasuryCapability.allowed,
    canReviewDispatch: editable && profileOf(req)==='ACCOUNTING_MANAGER' && postingCapability.allowed && treasuryCapability.allowed,
    canManageTreasury: editable && treasuryCapability.allowed, canManageAccount: editable && postingCapability.allowed, canRefund: editable && postingCapability.allowed && treasuryCapability.allowed } };
}));
router.get('/customer-accounts/:id/context', ...editAccess, run(req => readCustomerWorkspaceContext(prisma, req.params.id,
  req.query.operation === undefined && req.query.supplierPartyId === undefined ? undefined : {
    operation: String(req.query.operation ?? ''),
    supplierPartyId: typeof req.query.supplierPartyId === 'string' ? req.query.supplierPartyId : undefined,
  }, req.user!.id)));
const managerOperations = new Set(['TRANSFER', 'REVERSE_TRANSFER', 'DISCOUNT', 'REVERSE_DISCOUNT']);
const treasuryOperations = new Set([...managerOperations, 'REFUND', 'REVERSE_REFUND']);
router.post('/customer-accounts/:id/operations', ...customerPostingAccess,
  (req, res, next) => treasuryOperations.has(req.body.kind)
    ? requireFeatureAccess(FEATURES.ACCOUNTING_TREASURY_MANAGE, FEATURE_PERMISSIONS.EDIT)(req, res, next) : next(),
  run(req => {
    const actor = actorOf(req);
    return recordCustomerAccountOperation(prisma, req.params.id, parseCustomerAccountOperation(req.body,
      managerOperations.has(req.body.kind) ? { ...actor, profile: profileOf(req) } : actor));
  }));
function parseCustomerChequeReceipt(value: unknown): NonNullable<Parameters<typeof recordCustomerWorkspaceTreasury>[2]['cheque']> {
  if (!value || Array.isArray(value) || typeof value !== 'object') {
    throw new AccountingCustomerTreasuryError('INVALID_CHECK_RECEIPT', 'در این فرمان فقط یک چک ثبت می‌شود.', 400);
  }
  const cheque = Object.fromEntries(Object.entries(value));
  const assetLedgerId = typeof cheque.assetLedgerId === 'string' ? cheque.assetLedgerId.trim() : '';
  const hasExisting = Object.prototype.hasOwnProperty.call(cheque, 'existingCheckId');
  const keys = hasExisting ? ['assetLedgerId', 'existingCheckId'] : ['assetLedgerId', 'serialNumber', 'bankName', 'dueAt'];
  if (!assetLedgerId || Object.keys(cheque).some(key => !keys.includes(key) && (hasExisting || key !== 'sayadId'))
    || keys.some(key => typeof cheque[key] !== 'string') || (cheque.sayadId !== undefined && typeof cheque.sayadId !== 'string')) {
    throw new AccountingCustomerTreasuryError('INVALID_CHECK_RECEIPT', 'اطلاعات ثبت یک چک معتبر نیست.', 400);
  }
  if (hasExisting) return { assetLedgerId, existingCheckId: cheque.existingCheckId.trim() };
  return { assetLedgerId, serialNumber: cheque.serialNumber.trim(), bankName: cheque.bankName.trim(), sayadId: cheque.sayadId?.trim() || undefined,
    dueAt: validDate(cheque.dueAt, 'سررسید چک') };
}

const customerTreasuryInput = (req: WorkspaceRequest): Parameters<typeof recordCustomerWorkspaceTreasury>[2] => ({
  kind: req.body.kind, amountRials: wholeRials(req.body.amountRials || '0'), occurredAt: validDate(req.body.occurredAt, 'تاریخ عملیات'),
  periodId: String(req.body.periodId || ''), postingRuleId: String(req.body.postingRuleId || ''), financialAccountId: req.body.financialAccountId,
  bankLedgerId: req.body.bankLedgerId, receiptId: req.body.receiptId, creditItemId: req.body.creditItemId, allocationId: req.body.allocationId, supplierPartyId: req.body.supplierPartyId,
  ...(req.body.replacesCancellationVoucherId === undefined ? {} : { replacesCancellationVoucherId: req.body.replacesCancellationVoucherId }),
  ...(req.body.cheque === undefined ? {} : { cheque: parseCustomerChequeReceipt(req.body.cheque) }),
  allocations: customerCommandArray(req.body.allocations || [], 'ریز تخصیص').map(line => ({ openItemId: String(line.openItemId || ''), amountRials: wholeRials(line.amountRials) })),
  ...(req.body.allocationVersion == null ? {} : { allocationVersion: String(req.body.allocationVersion) }),
  ...(req.body.designations == null ? {} : { designations: customerCommandArray(req.body.designations, 'سهم قرارداد').map(row => ({
    receiptId: row.receiptId, creditItemId: row.creditItemId, contractId: String(row.contractId || ''),
    ...(row.originId == null ? {} : { originId: String(row.originId) }),
    ...(row.release == null ? {} : { release: row.release }),
    version: String(row.version || ''), amountRials: wholeRials(row.amountRials),
  })) }),
  sourceAllocations: req.body.sourceAllocations == null ? undefined : customerCommandArray(req.body.sourceAllocations, 'سهم منابع').map(row => ({
    receiptId: row.receiptId, creditItemId: row.creditItemId,
    allocations: customerCommandArray(row.allocations, 'ریز سهم منبع').map(line => ({ openItemId: String(line.openItemId || ''), amountRials: wholeRials(line.amountRials) })),
  })),
  resolvedShares: req.body.resolvedShares == null ? undefined : customerCommandArray(req.body.resolvedShares, 'تطبیق سهم ابزار').map(row => ({
    partKey: String(row.partKey || ''), allocations: customerCommandArray(row.allocations || [], 'مصرف قبلی ابزار').map(line => ({ openItemId: String(line.openItemId || ''), amountRials: wholeRials(line.amountRials) })),
    refunds: customerCommandArray(row.refunds || [], 'استرداد قبلی ابزار').map(line => ({ refundId: String(line.refundId || ''), amountRials: wholeRials(line.amountRials) })),
  })),
  reason: String(req.body.reason || ''), reference: String(req.body.reference || ''), confirmed: req.body.confirmed === true,
  idempotencyKey: String(req.body.idempotencyKey || ''), actor: { ...actorOf(req), profile: profileOf(req) },
  expectedAmountRials: req.body.expectedAmountRials == null ? undefined : wholeRials(req.body.expectedAmountRials),
  expectedSequence: req.body.expectedSequence == null ? undefined : Number(req.body.expectedSequence),
  ...(req.body.feeRials != null ? { feeRials: wholeRials(req.body.feeRials), feeLedgerAccountId: req.body.feeLedgerAccountId } : {}),
  ...(req.body.kind === 'CHECK_REPLACE' ? { disposition: req.body.disposition,
    replacements: customerCommandArray(req.body.replacements, 'دریافت‌های جایگزین').map(row => ({
      receiptId: String(row.receiptId || ''), amountRials: wholeRials(row.amountRials),
    })) } : {}),
  collectionLedgerId: req.body.collectionLedgerId, unpaidRials: req.body.unpaidRials == null ? undefined : wholeRials(req.body.unpaidRials),
  reversals: req.body.reversals == null ? undefined : customerCommandArray(req.body.reversals, 'برگشت مصرف').map(row => ({
    allocationId: String(row.allocationId || ''), lines: customerCommandArray(row.lines, 'ریز برگشت').map(line => ({ openItemId: String(line.openItemId || ''), amountRials: wholeRials(line.amountRials) })),
  })),
  parts: req.body.parts == null ? undefined : customerCommandArray(req.body.parts, 'اجزای دریافت').map(part => ({
    ...(part.payerName == null ? {} : { payerName: typeof part.payerName === 'string' ? part.payerName.trim() : '' }),
    key: String(part.key || ''), kind: part.kind, amountRials: wholeRials(part.amountRials), financialAccountId: String(part.financialAccountId || ''),
    ledgerAccountId: String(part.ledgerAccountId || ''), existingCheckId: part.existingCheckId || undefined, collectedLedgerAccountId: part.collectedLedgerAccountId || undefined, feeRials: part.feeRials == null ? undefined : wholeRials(part.feeRials), feeLedgerAccountId: part.feeLedgerAccountId,
    check: part.check == null ? undefined : { serialNumber: String(part.check.serialNumber || ''), bankName: String(part.check.bankName || ''), sayadId: part.check.sayadId,
      dueAt: validDate(part.check.dueAt, 'سررسید چک') },
  })),
});
const customerReceiptAccess = requireNarrowFeatureAccess(FEATURES.ACCOUNTING_TREASURY_MANAGE, FEATURE_PERMISSIONS.EDIT);
const customerTreasuryAccess = requireFeatureAccess(FEATURES.ACCOUNTING_TREASURY_MANAGE, FEATURE_PERMISSIONS.EDIT);
router.post('/customer-accounts/:id/treasury', ...editAccess, (req, res, next) => {
  const authorize = req.body?.cheque !== undefined || (req.body?.kind === 'RECEIPT' && req.body.parts != null)
    ? customerReceiptAccess : customerTreasuryAccess;
  return authorize(req, res, next);
}, run(req => recordCustomerWorkspaceTreasury(prisma, req.params.id, customerTreasuryInput(req))));
const readCustomerAllocationStatus = run(req => readCustomerAllocationCommandStatus(prisma, req.params.id, customerTreasuryInput(req)));
router.post('/customer-accounts/:id/treasury/status', ...treasuryCommandAccess, (req: WorkspaceRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  return readCustomerAllocationStatus(req, res);
});

const privateAllocationIntent = (handler: (req: WorkspaceRequest) => Promise<unknown>) => {
  const respond = run(handler);
  return (req: WorkspaceRequest, res: Response) => {
    res.set('Cache-Control', 'private, no-store');
    return respond(req, res);
  };
};
const allocationIntentPath = '/customer-accounts/:id/treasury/allocation-intent';
router.get(allocationIntentPath, ...treasuryCommandAccess, privateAllocationIntent(req =>
  readCustomerAllocationIntent(prisma, req.params.id, { ...actorOf(req), profile: profileOf(req) })));
router.post(allocationIntentPath, ...treasuryCommandAccess, privateAllocationIntent(req =>
  prepareCustomerAllocationIntent(prisma, req.params.id, customerTreasuryInput(req))));
router.post(`${allocationIntentPath}/status`, ...treasuryCommandAccess, privateAllocationIntent(req =>
  readCustomerAllocationIntentByCommand(prisma, req.params.id, customerTreasuryInput(req))));
router.post(`${allocationIntentPath}/cancel`, ...treasuryCommandAccess, privateAllocationIntent(req =>
  cancelCustomerAllocationIntent(prisma, req.params.id, customerTreasuryInput(req))));
router.post(`${allocationIntentPath}/reconcile`, ...managerAccess,
  requireFeatureAccess(FEATURES.ACCOUNTING_TREASURY_MANAGE, FEATURE_PERMISSIONS.EDIT), privateAllocationIntent(req =>
    reconcileCustomerAllocationIntent(prisma, req.params.id, {
      intentId: String(req.body?.intentId ?? ''), reason: String(req.body?.reason ?? ''), actor: actorOf(req),
    })));

router.post('/customer-accounts/:id/opening-attribution', ...customerPostingAccess, run(req => attributeCustomerOpening(prisma, req.params.id, {
  ...(req.body.usageConfirmed === true ? { usageConfirmed: true } : {}),
  lineKey: String(req.body.lineKey || ''), expectedSequence: Number(req.body.expectedSequence), expectedSnapshotHash: String(req.body.expectedSnapshotHash || ''),
  contractId: req.body.contractId || undefined, financialRecordId: req.body.financialRecordId || undefined,
  reason: String(req.body.reason || ''), reference: String(req.body.reference || ''), confirmed: req.body.confirmed === true,
  idempotencyKey: String(req.body.idempotencyKey || ''), actor: actorOf(req),
})));

router.get('/customer-profiles/:id/projection', ...viewAccess, run(async (req) => {
  await resolveCustomerWorkspace(prisma,req.params.id,{actorId:req.user!.id});
  const exportCapability = await resolveNarrowFeatureAccess(prisma, { userId: req.user!.id, role: req.user!.role,
    workspace: WORKSPACES.ACCOUNTING, feature: FEATURES.ACCOUNTING_CUSTOMER_STATEMENTS_EXPORT,
    requiredPermission: FEATURE_PERMISSIONS.VIEW });
  return {
    ...await projectCustomerAccountPrisma(prisma, {
    profileId: req.params.id, asOf: validDate(req.query.asOf || new Date().toISOString(), 'زمان گزارش'),
    }),
    capabilities: { canExport: exportCapability.allowed },
  };
}));
const statementDates = (req: WorkspaceRequest) => ({
  detailed:req.query.detailed==='true',
  ...Object.fromEntries(['direction','contracts','project','dispatch','document'].flatMap(key=>
    typeof req.query[key]==='string'?[[key,req.query[key]]]:[])),
  kind: typeof req.query.kind === 'string' ? req.query.kind : undefined,
  search: typeof req.query.search === 'string' ? req.query.search : undefined,
  asOf: validDate(req.query.asOf || new Date().toISOString(), 'زمان گزارش'),
  from: req.query.from == null ? undefined : validDate(req.query.from, 'شروع دوره'),
  through: req.query.through == null ? undefined : validDate(req.query.through, 'پایان دوره'),
});

router.get('/customer-profiles/:id/statement', ...treasuryReadAccess, run(async req => {
  const resolved = await resolveCustomerWorkspace(prisma, req.params.id,{actorId:req.user!.id});
  if (!resolved.profile) throw new AccountingCustomerTreasuryError('CUSTOMER_PROFILE_NOT_FOUND', 'پرونده مالی مشتری پیدا نشد.', 404);
  const profileId = resolved.profile.id;
  return prisma.$transaction(tx => readCustomerStatement(tx, { profileId, actorId:req.user!.id, ...statementDates(req) }), { isolationLevel: 'RepeatableRead' });
}));
router.post('/customer-balances/export.:format', ...exportAccess, preventPrivateReadCaching, async (req: WorkspaceRequest,res:Response) => {
  try {
    const { exportCustomerBalances } = await import('../services/exportCustomerBalances');
    const artifact=await exportCustomerBalances(prisma,req.user!.id,req.params.format,req.body);
    res.type(artifact.type).attachment('customer-balances.'+req.params.format).send(artifact.bytes);
  } catch(error) {
    if(error instanceof AccountingCustomerTreasuryError || error instanceof AccountingLedgerError){
      res.status(error.status).json({success:false,code:error.code,error:error.message}); return;
    }
    res.status(500).json({success:false,error:'ساخت گزارش مانده‌ها انجام نشد.'});
  }
});

router.get('/customer-profiles/:id/export.:format', ...exportAccess, async (req: WorkspaceRequest, res: Response) => {
  try {
    const format = req.params.format;
    if (format !== 'xlsx' && format !== 'pdf') throw new AccountingCustomerTreasuryError('INVALID_EXPORT_FORMAT', 'قالب خروجی باید PDF یا Excel باشد.', 400);
    const artifact = await exportCustomerStatementPrisma(prisma, { profileId: req.params.id,
      ...statementDates(req), format, actorId: req.user?.id || 'ناشناس' });
    res.setHeader('Content-Type', artifact.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="customer-statement-${req.params.id}.${artifact.extension}"`);
    res.send(artifact.bytes);
  } catch (error) {
    if (error instanceof AccountingCustomerTreasuryError || error instanceof AccountingLedgerError) {
      res.status(error.status).json({ success: false, code: error.code, error: error.message }); return;
    }
    console.error('Customer statement export failed:', error);
    res.status(500).json({ success: false, error: 'ساخت خروجی صورتحساب مشتری انجام نشد.' });
  }
});
router.get('/customer-profiles', ...viewAccess, run((req) => listCustomerAccountsPrisma(prisma, {
  asOf: validDate(req.query.asOf || new Date().toISOString(), 'زمان گزارش'), search: String(req.query.search || ''),
})));
const treasuryCapabilities = async (req: WorkspaceRequest) => {
  const feature = await resolveNarrowFeatureAccess(prisma, { userId: req.user!.id, role: req.user!.role,
    workspace: WORKSPACES.ACCOUNTING, feature: FEATURES.ACCOUNTING_TREASURY_MANAGE,
    requiredPermission: FEATURE_PERMISSIONS.EDIT });
  return { canManage: feature.allowed && ['edit', 'admin'].includes(req.workspacePermission || ''),
    canConfigure: feature.allowed && req.workspacePermission === WORKSPACE_PERMISSIONS.ADMIN };
};
router.get('/treasury/overview', ...viewAccess, run(async (req) => {
  const capabilities = await treasuryCapabilities(req);
  return { ...await listTreasuryOverviewPrisma(prisma, { bankLinePage: Number(req.query.bankLinePage ?? 1), checkId: req.query.checkId ? String(req.query.checkId) : undefined }),
    capabilities };
}));
router.get('/treasury/summary', ...treasuryReadAccess, run(async (req) => {
  const capabilities = await treasuryCapabilities(req);
  return { ...await listTreasurySummaryPrisma(prisma, req.query.checkId ? String(req.query.checkId) : undefined), capabilities };
}));
router.get('/treasury/bank-lines', ...treasuryReadAccess, run(req => listTreasuryBankLinesPrisma(prisma, Number(req.query.page ?? 1))));
router.get('/treasury/customer-profiles', ...treasuryReadAccess, run(req => searchTreasuryCustomerProfilesPrisma(prisma, String(req.query.search || ''))));
router.get('/treasury/customer-profiles/:id/balance', ...treasuryReadAccess, run(async req => {
  await resolveCustomerWorkspace(prisma,req.params.id,{actorId:req.user!.id});
  const asOf = validDate(req.query.asOf || new Date().toISOString(), 'زمان گزارش');
  const { receivableRials, unallocatedCreditRials, openItems } = await prisma.$transaction(
    tx => projectCustomerAccountPrisma(tx, { profileId: req.params.id, asOf }),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 },
  );
  return { asOf, receivableRials, unallocatedCreditRials, netBalanceRials: receivableRials - unallocatedCreditRials,
    openItems: openItems.filter(item => item.kind === 'RECEIVABLE').map(({ id, invoiceNumber, remainingRials }) => ({ id, invoiceNumber, remainingRials })) };
}));
router.get('/tax/overview', preventPrivateReadCaching, ...viewAccess, run(async (req) => {
  const feature = await resolveNarrowFeatureAccess(prisma, { userId: req.user!.id, role: req.user!.role,
    workspace: WORKSPACES.ACCOUNTING, feature: FEATURES.ACCOUNTING_TAX_SUBMISSIONS_MANAGE,
    requiredPermission: FEATURE_PERMISSIONS.EDIT });
  return { ...await listTaxOverviewPrisma(prisma), capabilities: {
    canManage: feature.allowed,
    canConfigure: feature.allowed && req.workspacePermission === WORKSPACE_PERMISSIONS.ADMIN,
  } };
}));
router.get('/tax/invoices/:id/attempts', preventPrivateReadCaching, ...viewAccess,
  run(req => readTaxInvoiceAttemptsPrisma(prisma, req.params.id)));

router.post('/treasury/receipts', ...treasuryCommandAccess, run((req) => recordCustomerReceiptPrisma(prisma, {
  ...req.body, amountRials: wholeRials(req.body.amountRials), occurredAt: validDate(req.body.occurredAt, 'زمان دریافت'),
  correlationId: String(req.body.correlationId || req.get('X-Correlation-ID') || randomUUID()), actor: actorOf(req),
})));
router.post('/treasury/internal-transfers', ...treasuryCommandAccess, run((req) => recordInternalTreasuryTransferPrisma(prisma, {
  ...req.body, amountRials: wholeRials(req.body.amountRials), occurredAt: validDate(req.body.occurredAt, 'زمان انتقال داخلی'),
  correlationId: String(req.body.correlationId || req.get('X-Correlation-ID') || randomUUID()), actor: actorOf(req),
})));

router.post('/treasury/allocations', ...treasuryCommandAccess, run((req) => allocateCustomerReceiptPrisma(prisma, {
  ...req.body, documentDate: validDate(req.body.documentDate, 'تاریخ تخصیص'),
  allocations: (req.body.allocations || []).map((item: any) => ({ openItemId: String(item.openItemId), amountRials: wholeRials(item.amountRials) })),
  correlationId: String(req.body.correlationId || req.get('X-Correlation-ID') || randomUUID()), actor: actorOf(req),
})));

router.post('/treasury/allocations/:id/reverse', ...managerAccess,
  requireFeatureAccess(FEATURES.ACCOUNTING_TREASURY_MANAGE, FEATURE_PERMISSIONS.EDIT), run((req) => reverseCustomerAllocationPrisma(prisma, {
  ...req.body, allocationId: req.params.id, documentDate: validDate(req.body.documentDate, 'تاریخ برگشت تخصیص'),
  correlationId: String(req.body.correlationId || req.get('X-Correlation-ID') || randomUUID()), actor: actorOf(req),
})));

router.post('/treasury/bank-lines/import', ...treasuryCommandAccess, run((req) => importBankStatementLinePrisma(prisma, {
  ...req.body, mappingVersion: Number(req.body.mappingVersion),
  bookedAt: req.body.adapterType === 'MANUAL' ? validDate(req.body.bookedAt, 'تاریخ ردیف بانکی') : new Date(0),
  amountRials: req.body.adapterType === 'MANUAL' ? wholeRials(req.body.amountRials) : 0n,
})));
router.post('/treasury/bank-lines/import-file', ...treasuryCommandAccess, run((req) => importBankStatementFilePrisma(prisma, {
  financialAccountId: String(req.body.financialAccountId || ''),
  adapterType: req.body.adapterType,
  mappingVersion: Number(req.body.mappingVersion),
  fileBase64: String(req.body.fileBase64 || ''),
  actorId: req.user!.id,
  actorProfile: actorOf(req).profile,
})));
router.post('/treasury/bank-file-exceptions/:id/resolve', ...treasuryCommandAccess, run((req) => resolveBankFileExceptionPrisma(prisma, {
  exceptionId: req.params.id, correctedRunId: String(req.body.correctedRunId || ''),
  correctedRowNumber: Number(req.body.correctedRowNumber), reason: String(req.body.reason || ''), actorId: req.user!.id,
  actorProfile: actorOf(req).profile, attestUnlinkedCorrection: req.body.attestUnlinkedCorrection === true,
})));
router.post('/treasury/bank-mappings', ...managerAccess, run((req) => createBankImportMappingPrisma(prisma, {
  financialAccountId: String(req.body.financialAccountId || ''), adapterType: req.body.adapterType,
  version: Number(req.body.version), columnMapping: req.body.columnMapping,
  effectiveFrom: validDate(req.body.effectiveFrom, 'تاریخ اثر نگاشت بانکی'),
  effectiveTo: req.body.effectiveTo ? validDate(req.body.effectiveTo, 'پایان اثر نگاشت بانکی') : undefined,
  actor: actorOf(req),
})));

router.post('/treasury/bank-lines/:id/propose-matches', ...treasuryCommandAccess, run((req) => proposeBankMatchesPrisma(prisma, req.params.id)));
router.post('/treasury/bank-matches/:id/confirm', ...treasuryCommandAccess, run((req) => confirmBankMatchPrisma(prisma, {
  matchId: req.params.id, actor: actorOf(req), reason: String(req.body.reason || ''),
})));
router.post('/treasury/bank-matches/:id/reverse', ...treasuryCommandAccess, run((req) => reverseBankMatchPrisma(prisma, {
  matchId: req.params.id, actor: actorOf(req), reason: String(req.body.reason || ''),
})));

router.post('/treasury/checks', ...treasuryCommandAccess, run((req) => createReceivableCheckPrisma(prisma, {
  ...req.body, amountRials: wholeRials(req.body.amountRials), dueAt: validDate(req.body.dueAt, 'سررسید چک'),
  actor: actorOf(req),
})));
router.post('/treasury/checks/:id/events', ...treasuryCommandAccess, run((req) => transitionReceivableCheckPrisma(prisma, {
  ...req.body, checkId: req.params.id, occurredAt: validDate(req.body.occurredAt, 'زمان رویداد چک'), actor: actorOf(req),
})));

router.post('/treasury/cash-counts', ...treasuryCommandAccess, run((req) => recordCashCountPrisma(prisma, {
  ...req.body, countedAt: validDate(req.body.countedAt, 'زمان شمارش صندوق'), expectedRials: wholeRials(req.body.expectedRials),
  countedRials: wholeRials(req.body.countedRials), actor: actorOf(req),
})));
router.post('/treasury/petty-cash-advances', ...treasuryCommandAccess, run((req) => issuePettyCashAdvancePrisma(prisma, {
  ...req.body, amountRials: wholeRials(req.body.amountRials), limitRials: wholeRials(req.body.limitRials),
  issuedAt: validDate(req.body.issuedAt, 'تاریخ پرداخت تنخواه'), settlementDueAt: validDate(req.body.settlementDueAt, 'سررسید تسویه تنخواه'),
  actor: actorOf(req),
})));
router.post('/treasury/petty-cash-advances/:id/settle', ...treasuryCommandAccess, run((req) => settlePettyCashAdvancePrisma(prisma, {
  ...req.body, advanceId: req.params.id, settledRials: wholeRials(req.body.settledRials),
  settledAt: validDate(req.body.settledAt, 'تاریخ تسویه تنخواه'), actor: actorOf(req),
})));

router.post('/tax-channels', ...taxManagerAccess, run((req) => configureTaxSubmissionChannelPrisma(prisma, {
  ...req.body, effectiveFrom: validDate(req.body.effectiveFrom, 'تاریخ اثر کانال مالیاتی'),
  effectiveTo: req.body.effectiveTo ? validDate(req.body.effectiveTo, 'پایان اثر کانال مالیاتی') : undefined,
  actor: actorOf(req),
})));
router.post('/tax-rules', ...taxManagerAccess, run((req) => createAccountingTaxRulePrisma(prisma, {
  legalEntityId: String(req.body.legalEntityId || ''), code: String(req.body.code || ''), version: Number(req.body.version),
  effectiveFrom: validDate(req.body.effectiveFrom, 'تاریخ اثر قاعده مالیاتی'),
  effectiveTo: req.body.effectiveTo ? validDate(req.body.effectiveTo, 'پایان اثر قاعده مالیاتی') : undefined,
  citation: String(req.body.citation || ''), invoiceType: String(req.body.invoiceType || ''),
  invoicePattern: String(req.body.invoicePattern || ''), exempt: Boolean(req.body.exempt),
  exemptionReason: req.body.exemptionReason ? String(req.body.exemptionReason) : undefined,
  rateBasisPoints: Number(req.body.rateBasisPoints), allocationRule: String(req.body.allocationRule || ''),
  roundingRule: String(req.body.roundingRule || ''), actor: actorOf(req),
})));
router.post('/tax-outbox/:id/channel', ...taxCommandAccess, run((req) => bindTaxOutboxChannelPrisma(prisma, {
  outboxMessageId: req.params.id, channelId: String(req.body.channelId || ''),
})));
router.post('/tax/vat-reconciliations', ...taxCommandAccess, run((req) => reconcileVatPeriodPrisma(prisma, {
  legalEntityId: String(req.body.legalEntityId || ''), fiscalYearId: String(req.body.fiscalYearId || ''),
  periodId: String(req.body.periodId || ''), actor: actorOf(req),
})));

router.get('/context', ...viewAccess, run(async (req) => {
  const context = await administration.getContext();
  return context
    ? { ...context, configured: true, accessProfile: profileOf(req), isGlobalAdmin: req.user?.role === 'ADMIN' }
    : { configured: false, accessProfile: profileOf(req), isGlobalAdmin: req.user?.role === 'ADMIN' };
}));

router.post('/setup', ...managerAccess, run(async (req) => {
  const setup = await administration.setup({ legalEntity: {
    code: String(req.body.legalEntity?.code || '').trim(),
    namePersian: String(req.body.legalEntity?.namePersian || '').trim(),
    nationalId: req.body.legalEntity?.nationalId,
    economicCode: req.body.legalEntity?.economicCode,
    activeFrom: validDate(req.body.legalEntity?.activeFrom, 'تاریخ شروع فعالیت'),
  },
  book: { code: String(req.body.book?.code || '').trim(), namePersian: String(req.body.book?.namePersian || '').trim() },
  scheme: req.body.scheme,
    actorId: req.user!.id,
  });
  await backfillApprovedSalesContractCustomers(prisma, { actorId: req.user!.id });
  return setup;
}));

router.post('/fiscal-years', ...managerAccess, run((req) => administration.createFiscalYear({
  ...req.body,
  startsAt: validDate(req.body.startsAt, 'تاریخ شروع سال مالی'),
  endsAt: validDate(req.body.endsAt, 'تاریخ پایان سال مالی'),
  periods: (req.body.periods || []).map((period: any) => ({
    ...period, startsAt: validDate(period.startsAt, 'تاریخ شروع دوره'), endsAt: validDate(period.endsAt, 'تاریخ پایان دوره'),
  })),
  actorId: req.user!.id,
})));

router.patch('/periods/:id/status', ...managerAccess, run((req) => administration.updatePeriodStatus({
  periodId: req.params.id, status: req.body.status, actorId: req.user!.id, reason: req.body.reason,
})));

router.post('/accounts', ...managerAccess, run((req) => administration.createAccount({
  ...req.body,
  effectiveFrom: validDate(req.body.effectiveFrom, 'تاریخ اثر حساب'),
  actorId: req.user!.id,
})));

router.post('/accounts/:id/retire', ...managerAccess, run((req) => administration.retireAccount({
  accountId: req.params.id, actorId: req.user!.id, reason: req.body.reason,
  successorAccountId: req.body.successorAccountId,
})));

router.post('/dimensions', ...managerAccess, run((req) => administration.createDimensionType({
  bookId: req.body.bookId, code: String(req.body.code || '').trim(),
  titlePersian: String(req.body.titlePersian || '').trim(), sourceKind: String(req.body.sourceKind || 'دستی').trim(),
  effectiveFrom: validDate(req.body.effectiveFrom, 'تاریخ اثر بُعد'), actorId: req.user!.id,
})));

router.post('/dimensions/:id/members', ...managerAccess, run((req) => administration.ensureDimensionMember({
  dimensionTypeId: req.params.id, sourceId: String(req.body.sourceId || '').trim(), code: req.body.code,
  titlePersian: String(req.body.titlePersian || '').trim(), effectiveFrom: validDate(req.body.effectiveFrom, 'تاریخ اثر مقدار تفصیلی'), actorId: req.user!.id,
})));

router.post('/financial-accounts', ...managerAccess, run((req) => administration.createFinancialAccount({
  ...req.body, activeFrom: validDate(req.body.activeFrom, 'تاریخ شروع حساب مالی'), actorId: req.user!.id,
})));

router.post('/vouchers', ...editAccess, run((req) => ledger.createManualDraft({
  bookId: req.body.bookId,
  fiscalYearId: req.body.fiscalYearId,
  periodId: req.body.periodId,
  idempotencyKey: String(req.get('Idempotency-Key') || req.body.idempotencyKey || ''),
  correlationId: String(req.get('X-Correlation-ID') || req.body.correlationId || randomUUID()),
  description: req.body.description,
  documentDate: validDate(req.body.documentDate, 'تاریخ سند'),
  occurredAt: validDate(req.body.occurredAt || req.body.documentDate, 'تاریخ وقوع'),
  discoveredAt: req.body.discoveredAt ? validDate(req.body.discoveredAt, 'تاریخ کشف') : undefined,
  source: req.body.source,
  actor: actorOf(req),
  override: req.body.override,
  lines: (req.body.lines || []).map((line: any) => ({
    ...line,
    debitRials: wholeRials(line.debitRials ?? 0),
    creditRials: wholeRials(line.creditRials ?? 0),
    exchangeRateDate: line.exchangeRateDate ? validDate(line.exchangeRateDate, 'تاریخ نرخ ارز') : undefined,
  })),
})));

router.post('/vouchers/:id/post', ...editAccess, run((req) => ledger.postVoucher({
  voucherId: req.params.id,
  actor: actorOf(req),
  reason: req.body.reason,
  override: req.body.override,
})));

router.post('/vouchers/:id/reverse', ...editAccess, run((req) => ledger.reverseVoucher({
  voucherId: req.params.id,
  actor: actorOf(req),
  idempotencyKey: String(req.get('Idempotency-Key') || req.body.idempotencyKey || ''),
  reason: req.body.reason,
  targetFiscalYearId: String(req.body.targetFiscalYearId || ''),
  targetPeriodId: String(req.body.targetPeriodId || ''),
  documentDate: validDate(req.body.documentDate, 'تاریخ سند برگشت'),
  override: req.body.override,
})));

router.get('/journal', ...viewAccess, run((req) => listPostedJournal(prisma, {
  bookId: String(req.query.bookId || ''),
  fiscalYearId: String(req.query.fiscalYearId || ''),
  periodId: req.query.periodId ? String(req.query.periodId) : undefined,
})));

router.get('/vouchers', ...viewAccess, run((req) => listLedgerVouchers(prisma, {
  bookId: String(req.query.bookId || ''),
  fiscalYearId: String(req.query.fiscalYearId || ''),
  periodId: req.query.periodId ? String(req.query.periodId) : undefined,
  status: req.query.status ? String(req.query.status) as 'DRAFT' | 'POSTED' | 'REVERSED' : undefined,
})));

router.get('/vouchers/:id/evidence', ...managerAccess, run((req) => readLedgerVoucherEvidence(prisma, {
  voucherId: req.params.id,
  actorId: req.user!.id,
  effectiveProfile: profileOf(req),
  correlationId: String(req.get('X-Correlation-ID') || randomUUID()),
  reason: String(req.query.reason || 'بازبینی شواهد سند حسابداری'),
})));

router.get('/trial-balance', ...viewAccess, run((req) => listPostedTrialBalance(prisma, {
  bookId: String(req.query.bookId || ''),
  fiscalYearId: String(req.query.fiscalYearId || ''),
  periodId: req.query.periodId ? String(req.query.periodId) : undefined,
})));

router.get('/audit/verify', ...managerAccess, run(() => verifyLedgerAuditChain(prisma)));

export default router;
