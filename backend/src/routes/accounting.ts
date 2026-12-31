import { createDispatchConfirmationService } from '../services/dispatchConfirmationRuntime';
import { DispatchConfirmationConflictError } from '../services/dispatchConfirmation';
import { DispatchCommercialPricingError } from '../services/dispatchCommercialPricing';
import { listDispatchFinancialFollowups } from '../services/dispatchFinancialFollowup';
import { authorizeSellerDispatch, closeSellerDispatchDuties, hasOpenSellerDispatchDuty, readSellerDispatchDuty, sellerDispatchLoadingContext, sellerDispatchLoadingParts, sellerDispatchSource } from '../services/sellerDispatchWork';
import { readSellerDispatchInvoicePdf } from '../services/salesDispatchInvoice/sellerAccess';
import { dispatchDeliveryReceiptsAreActive } from '../services/dispatchDeliveryReceipts';
import { buyerInvoiceResendAvailableAt, resendBuyerInvoiceCodeByInvoice } from '../services/salesDispatchInvoice/buyerConfirmation';
import { DispatchPickupVerificationError, processPickupVerification } from '../services/dispatchPickupVerification';
import smsService from '../services/smsService';
import { reportAccountingRequestFailure } from '../middleware/accountingRequestObserver';
import { databaseWriteFailure, reportWriteRequestFailure } from '../middleware/writeRequestObserver';
import { isDispatchDocumentQueueState, readDispatchDocumentQueueSummary } from '../services/dispatchDocuments/queueSummary';
import { prisma } from '../lib/prisma';
import { AccountingDispatchContinuityError, mayManageAccountingDispatchContinuity,
  readAccountingDispatchContinuity, setAccountingDispatchContinuity } from '../services/accountingDispatchContinuity';
import { createSalesInvoiceRouter } from '../services/salesDispatchInvoice/routes';
import { createSalesInvoiceService } from '../services/salesDispatchInvoice/service';
import { SalesInvoiceError } from '../services/salesDispatchInvoice/source';
import { classifyLoadingDocumentPart, issueLoadingDocuments, LoadingDocumentIssuanceError } from '../services/loadingDocumentIssuance';
import { DispatchMergeUnavailableError, mergeDispatchPdfs } from '../services/mergeDispatchPdfs';
import { completeHandoffs } from '../services/dispatchDocuments/completeHandoffs';
import { readLegacyWaybillReconstruction, recordLegacyReconstructionHandoff,
  reconstructLegacyWaybill, LegacyWaybillReconstructionError } from '../services/legacyWaybillReconstruction';
import { isShipmentStatementFlowActive, isPostCutoverFinalization } from '../services/dispatchDocuments/featureGate';
import { lockPartnerOperationsControl } from '../services/partnerSales/authorization/technicalRollout';
import { markCustomerAcceptance, isOrdinaryCommercialFlow, commercialDeadlinePassed, lockOrdinaryContract } from '../services/ordinaryContractLifecycle';
import { ordinaryFinancialActionsAllowed, OrdinaryAccountingCommercialError } from '../services/ordinaryAccountingCommercialGate';
import express, { Request, Response } from 'express';
import { hasManagerialLoadingAuthority, managerialLoadingReason } from '../services/managerialLoadingAuthority';
import path from 'path';
import { body, validationResult } from 'express-validator';
import { protect, AuthRequest } from '../middleware/auth';
import { requireWorkspaceAccess, WorkspaceRequest, WORKSPACE_PERMISSIONS, WORKSPACES } from '../middleware/workspace';
import { FeatureRequest, FEATURE_PERMISSIONS, FEATURES, requireAnyNarrowFeatureAccess, requireFeatureAccess, requireNarrowFeatureAccess, type Feature } from '../middleware/feature';
import { generatePdfFromHtml, generatePdfBufferFromHtml, pdfBrowserAvailable } from '../utils/pdf';
import { renderContractHtml } from '../utils/printTemplate';
import { renderAccountingContractHtml } from '../utils/accountingPrintTemplate';
import { readPartnerInternalDocument, renderPartnerInternalDocumentHtml,
  withPartnerInternalAccountingTarget } from '../services/partnerSales/accounting/internalDocument';
import {
  buildSalesContractPdfDownloadName,
  buildSalesContractPdfFingerprint,
  ensureStoredSalesContractPdfExists,
  generateSalesContractPdf,
  isSalesContractPdfCacheFresh,
  resolveStoredSalesContractPdfPath,
  resolveSalesContractPdfUrl,
  salesContractPrintableInclude
} from '../utils/salesContractPdf';
import {
  executeAccountingAction,
  AccountingVoidBlockedError,
  getAccountantPerformanceReport,
  getAccountingSettings,
  getAccountingContractDetail,
  getAccountingFinancialTrend,
  getAccountingDashboard,
  getAccountingDashboardChange,
  getAccountingDashboardWorkspace,
  getAccountingWorkspace,
  listAccountingContracts,
  listAuditLogs,
  listCorrectionRequests,
  listFinancialRecords,
  listPaymentStatuses,
  listReceivables,
  listTaxRecords,
  recordFinancialEvidenceReviewCase,
  updateAccountingSettings
} from '../services/accountingService';
import { FinancialEvidenceConflictError } from '../services/approvedPricing';
import { ShipmentReturnConflictError } from '../services/shipmentQuantityProjectionStore';
import type { ContractCustomPrintOptions, ContractPrintVariant } from '../utils/printTemplate';
import { publishNotificationEvent } from '../services/notificationService';
import { listDispatchDocumentRecoveryAudit } from '../services/dispatchDocumentAuditRecovery';
import {
  decideAccountingDispatchCandidate,
  DispatchAllocationConflictError,
  DispatchAllocationValidationError,
  LoadingCancellationAccountingAccessError,
  recoverLegacyLoadingWaybill,
  replaceAccountingDispatchWaybill,
  voidAccountingDispatchWaybill,
} from '../services/dispatchAllocation';
import {
  approveManualOutageExit,
  createDispatchCorrection,
  createManualOutageExit,
  DispatchRecoveryConflictError,
  DispatchRecoveryValidationError,
  endErpWideOutage,
  postDispatchCorrection,
  verifyErpWideOutage,
} from '../services/dispatchCorrectionOutage';
import { PilotSafetyPauseError } from '../services/dispatchCutover';
import { configureDispatchDocumentsRuntime, createAccountingDispatchDocumentRouter,
  bindPrintHandoffCompletion, DispatchDocumentAuthorizationError, dispatchDocumentHttpStatus } from '../services/dispatchDocuments';
import { renderDispatchDocumentPdf } from '../documents/dispatch/dispatchDocumentPdf';
import { versionedDispatchDocumentFiles } from '../services/dispatchFileRuntime';
import { getStatementAdjustmentArtifactPreparer } from '../services/statementAdjustmentRuntime';
import { resolveNarrowFeatureAccess } from '../services/narrowFeatureAccess';
import { ContractLifecycleRequestKind, Prisma } from '@prisma/client';
import { mayDirectlyPerformContractLifecycleAction, type ContractLifecycleAction } from '../services/contractLifecyclePolicy';
import {
  ContractLifecycleBlockedError,
  createContractLifecycleRequest,
  decideContractLifecycleRequest,
  executeContractLifecycleAction,
  getContractLifecyclePreview,
  listContractLifecycleRequests,
} from '../services/contractLifecycleService';
import { requestAccountingSalesContractCorrection } from '../services/salesContractCorrectionDuty';
import { canAccessSharedCrossWorkspaceDuty } from '../services/crossWorkspaceDutyModule';
import { getEffectiveUserAccess } from '../services/effectiveAccessService';
import { PartnerAccountingCommandError, PartnerAccountingTechnicalError } from '../services/partnerSales/accounting/errors';
import { readPartnerSnapshot } from '../services/partnerSales/authorization/readSnapshot';
import { createAuditedPartnerAuthorization } from '../services/partnerSales/authorization/audited';
import { createHash, randomUUID } from 'node:crypto';
import { projectAccountingDispatchCandidateSummary, projectAccountingDispatchLines } from '../services/accountingDispatchCandidatePresentation';
import { parseSepidarInvoices, presentSepidarInvoices, readSepidarLoadingTotal,
  sepidarInvoiceFields, sepidarInvoiceTotalsMatch } from '../services/sepidarDispatchInvoices';
import { readPartnerDispatchAccountingCapability, readPartnerDispatchAccountingViewCapability } from '../services/partnerSales/accounting/capabilities';
import { DispatchDeliveryRecoveryError, manageAccountingDeliveryCode } from '../services/dispatchDeliveryRecovery';
import { parseDriverDistributionCursor, parseDriverDistributionFilters, readDriverDistribution } from '../services/driverDistribution';
import accountingLedgerRouter from './accountingLedger';
import accountingPeriodEndRouter from './accountingPeriodEnd';
import accountingSupplyChainRouter from './accountingSupplyChain';
import accountingReplacementRouter from './accountingReplacement';

import accountingProjectReturnsRouter from './accountingProjectReturns';
import { accountingStoneReturnsRouter } from './stoneReturns';

const router = express.Router();
router.get('/dispatch-continuity', protect, async (req: AuthRequest, res: Response, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!await mayManageAccountingDispatchContinuity(prisma, req.user!.id)) return res.sendStatus(403);
    const state = await readAccountingDispatchContinuity(prisma);
    return res.json({ data: { enabled: Boolean(state.activatedAt), revision: state.revision } });
  } catch (error) { next(error); }
});
router.put('/dispatch-continuity', protect, async (req: AuthRequest, res: Response, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const { enabled, expectedRevision } = req.body ?? {};
  if (typeof enabled !== 'boolean' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    return res.status(400).json({ error: 'وضعیت حالت نبود حسابدار معتبر نیست.' });
  }
  try {
    const state = await setAccountingDispatchContinuity(prisma, { actorId: req.user!.id, enabled, expectedRevision });
    return res.json({ data: { enabled: Boolean(state.activatedAt), revision: state.revision } });
  } catch (error) {
    if (error instanceof AccountingDispatchContinuityError) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});
router.use('/stone-returns', accountingStoneReturnsRouter);
router.use('/project-returns', accountingProjectReturnsRouter);
router.use('/ledger', accountingLedgerRouter);
router.use('/period-end', accountingPeriodEndRouter);
router.use('/supply-chain', accountingSupplyChainRouter);
router.use('/replacement', accountingReplacementRouter);
const ACCOUNTING_PDF_DIR = path.join(process.cwd(), 'storage', 'accounting-contracts');

const canManageAccountingReview = (role: string, workspacePermission?: string) =>
  role === 'ADMIN' || workspacePermission === WORKSPACE_PERMISSIONS.ADMIN;

const accountingActionFeature: Record<string, string[]> = {
  START_ACCOUNTING_VOID_CASE: [FEATURES.ACCOUNTING_RECORDS_APPROVE_VOID],
  CANCEL_ACCOUNTING_VOID_CASE: [FEATURES.ACCOUNTING_RECORDS_APPROVE_VOID],
  CREATE_INVOICE: [FEATURES.ACCOUNTING_INVOICE_CANDIDATES_MANAGE],
  SAVE_INVOICE_DRAFT: [FEATURES.ACCOUNTING_INVOICE_CANDIDATES_MANAGE],
  CREATE_REPLACEMENT_INVOICE: [FEATURES.ACCOUNTING_RECORDS_APPROVE_VOID],
  CREATE_RECEIVABLE: [FEATURES.ACCOUNTING_RECEIVABLES_MANAGE],
  APPROVE_FINANCIAL_INVOICE: [FEATURES.ACCOUNTING_RECORDS_APPROVE_VOID],
  REGISTER_RECEIPT: [FEATURES.ACCOUNTING_PAYMENTS_MANAGE],
  REVERSE_RECEIPT: [FEATURES.ACCOUNTING_RECORDS_APPROVE_VOID],
  UPDATE_CHECK_STATUS: [FEATURES.ACCOUNTING_PAYMENTS_MANAGE],
  MARK_TAX_READY: [FEATURES.ACCOUNTING_TAX_MANAGE],
  TRACK_TAX_SUBMISSION: [FEATURES.ACCOUNTING_TAX_MANAGE],
  RESOLVE_TAX_FOR_VOID: [FEATURES.ACCOUNTING_RECORDS_APPROVE_VOID],
  APPROVE_CORRECTION_FOR_SALES_EDIT: [FEATURES.ACCOUNTING_CORRECTIONS_APPROVE],
  DECLINE_CORRECTION: [FEATURES.ACCOUNTING_CORRECTIONS_APPROVE],
  RESOLVE_CORRECTION: [FEATURES.ACCOUNTING_CORRECTIONS_VERIFY],
  FLAG_CONTRACT: [FEATURES.ACCOUNTING_ACTIONS_MANAGE],
  RECHECK_FINANCIAL_EVIDENCE_REVIEW: [FEATURES.ACCOUNTING_ACTIONS_MANAGE],
  RESOLVE_CONTRACT_FLAG: [FEATURES.ACCOUNTING_ACTIONS_MANAGE],
  CANCEL_CONTRACT_FLAG: [FEATURES.ACCOUNTING_ACTIONS_MANAGE],
  VOID_ACCOUNTING_RECORD: [FEATURES.ACCOUNTING_RECORDS_APPROVE_VOID],
  VOID_ACCOUNTING_RECEIVABLE: [FEATURES.ACCOUNTING_RECORDS_APPROVE_VOID],
  DELETE_DRAFT_ACCOUNTING_RECORD: [FEATURES.ACCOUNTING_RECORDS_APPROVE_VOID],
};

const getAccountingActionCapabilities = async (userId: string, role: string) => {
  const effective = await getEffectiveUserAccess(prisma, { userId, userRole: role });
  const workspaceLevel = effective.workspaces.find(({ workspace }) => workspace === WORKSPACES.ACCOUNTING)?.permission;
  const canEditWorkspace = Boolean(workspaceLevel && ({ view: 1, edit: 2, admin: 3 }[workspaceLevel] >= 2));
  const resolveFeatures = async (features: string[]) => (
    await Promise.all(features.map((feature) => resolveNarrowFeatureAccess(prisma, {
      userId, role, workspace: WORKSPACES.ACCOUNTING, feature,
      requiredPermission: FEATURE_PERMISSIONS.EDIT,
    })))
  ).some(({ allowed }) => allowed) && canEditWorkspace;
  const entries = await Promise.all(Object.entries(accountingActionFeature)
    .map(async ([kind, features]) => [kind, await resolveFeatures(features) &&
      (kind !== 'RECHECK_FINANCIAL_EVIDENCE_REVIEW' || canManageAccountingReview(role, workspaceLevel))] as const));
  return Object.fromEntries([
    ...entries,
    ['RECORD_CUSTOMER_PAPER_SIGNATURE', await resolveFeatures([FEATURES.ACCOUNTING_ACTIONS_MANAGE])],
    ['CREATE_CORRECTION_REQUEST', await resolveFeatures([FEATURES.ACCOUNTING_CORRECTIONS_CREATE, FEATURES.ACCOUNTING_CORRECTIONS_MANAGE])],
  ]) as Record<string, boolean>;
};

const projectAccountingActions = <T extends { sourceKind?: string; nextBestActions?: Array<Record<string, any>>;
  commercialFlowVersion?: number; status?: string; isInactive?: boolean }>(
  record: T,
  capabilities: Record<string, boolean>,
): T => ({
  ...record,
  capabilities: {
    canActFinancially: ordinaryFinancialActionsAllowed(record as any),
    canRecordPaperSignature: Boolean(capabilities.RECORD_CUSTOMER_PAPER_SIGNATURE)
      && isOrdinaryCommercialFlow(record as any) && !record.isInactive
      && (record as any).customerAcceptanceRevision !== (record as any).commercialRevision
      && !['CANCELLED', 'EXPIRED'].includes(record.status || '')
      && !commercialDeadlinePassed(record as any),
  },
  nextBestActions: [
    ...(record.nextBestActions || []),
    ...(record.sourceKind === 'PARTNER_INTERNAL_RECORD' ? [] : [{ kind: 'FLAG_CONTRACT', labelFa: 'ثبت پرچم حسابداری', enabled: true }]),
  ].map((action) => {
    const cancellationReview = action.kind === 'CREATE_CORRECTION_REQUEST'
      && record.status === 'CANCELLED' && !record.isInactive && action.enabled === true;
    const visible = Boolean(capabilities[action.kind]) && (ordinaryFinancialActionsAllowed(record as any) || cancellationReview);
    return {
      ...action,
      visible,
      enabled: visible && Boolean(action.enabled),
      reason: !visible
        ? 'مجوز انجام این عملیات برای شما فعال نیست.'
        : action.reason ?? action.disabledReason,
    };
  }),
});

export const readAccountingActionIdentities = (req: Pick<Request, 'body' | 'get'>) => ({
  idempotencyKey: String(
    req.get('X-Idempotency-Key')
    || req.get('Idempotency-Key')
    || req.body?.idempotencyKey
    || '',
  ).trim(),
  correlationId: String(
    req.get('X-Correlation-ID')
    || req.body?.correlationId
    || '',
  ).trim(),
});

const accountingView = [
  protect,
  requireWorkspaceAccess(WORKSPACES.ACCOUNTING, WORKSPACE_PERMISSIONS.VIEW),
  requireFeatureAccess(FEATURES.ACCOUNTING_DASHBOARD_VIEW, FEATURE_PERMISSIONS.VIEW)
];

const accountingEdit = [
  protect,
  requireWorkspaceAccess(WORKSPACES.ACCOUNTING, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.ACCOUNTING_ACTIONS_MANAGE, FEATURE_PERMISSIONS.EDIT)
];

const accountingFeatureView = (feature: Feature) => [
  protect,
  requireWorkspaceAccess(WORKSPACES.ACCOUNTING, WORKSPACE_PERMISSIONS.VIEW),
  requireFeatureAccess(feature, FEATURE_PERMISSIONS.VIEW),
];
const accountingContractsView = [...accountingFeatureView(FEATURES.ACCOUNTING_CONTRACTS_VIEW),
  async (req: AuthRequest, res: Response, next: express.NextFunction) => {
    if (!req.params.contractId) return next();
    try {
      const contract = await prisma.salesContract.findUnique({ where: { id: req.params.contractId },
        select: { partnerCaseId: true, partnerKind: true } });
      // Partner Accounting has an internal debtor/source. The retail projection
      // cannot enter ordinary detail, lifecycle or PDF handlers by a deep link.
      if (contract?.partnerCaseId || contract?.partnerKind === 'PARTNER_CUSTOMER') {
        res.status(404).json({ success: false, error: 'رکورد حسابداری در دسترس نیست.' }); return;
      }
      next();
    } catch (error) { next(error); }
  }];
const accountingFinancialRecordsView = accountingFeatureView(FEATURES.ACCOUNTING_RECORDS_APPROVE_VOID);
const accountingReceivablesView = accountingFeatureView(FEATURES.ACCOUNTING_RECEIVABLES_MANAGE);
const accountingPaymentsView = accountingFeatureView(FEATURES.ACCOUNTING_PAYMENTS_MANAGE);
const accountingTaxView = accountingFeatureView(FEATURES.ACCOUNTING_TAX_MANAGE);
const accountingCorrectionsView = [
  protect,
  requireWorkspaceAccess(WORKSPACES.ACCOUNTING, WORKSPACE_PERMISSIONS.VIEW),
  requireAnyNarrowFeatureAccess([
    FEATURES.ACCOUNTING_CORRECTIONS_MANAGE,
    FEATURES.ACCOUNTING_CORRECTIONS_APPROVE,
    FEATURES.ACCOUNTING_CORRECTIONS_VERIFY,
  ], FEATURE_PERMISSIONS.VIEW),
];
const accountingAuditView = accountingFeatureView(FEATURES.ACCOUNTING_AUDIT_VIEW);

const dispatchWorkspace = (permission: 'view' | 'edit'): express.RequestHandler => {
  const normal = requireWorkspaceAccess(WORKSPACES.ACCOUNTING, permission);
  return (request, res, next) => {
    const req = request as WorkspaceRequest;
    if (hasManagerialLoadingAuthority(req.user?.role)) {
      req.workspace = WORKSPACES.ACCOUNTING;
      req.workspacePermission = WORKSPACE_PERMISSIONS.ADMIN;
      return next();
    }
    return normal(req, res, next);
  };
};
const accountingDispatchView = [
  protect,
  dispatchWorkspace('view'),
  requireNarrowFeatureAccess(FEATURES.ACCOUNTING_DISPATCH_CANDIDATES_VIEW, FEATURE_PERMISSIONS.VIEW),
];

// Recovery evidence contains storage identities and incident details. It is deliberately
// not inherited from the broad Accounting workspace/dashboard permission.
const accountingRecoveryEvidenceView = [
  protect,
  requireNarrowFeatureAccess(FEATURES.ACCOUNTING_AUDIT_VIEW, FEATURE_PERMISSIONS.VIEW),
];

const accountingDispatchEdit = [
  protect,
  dispatchWorkspace('edit'),
  requireNarrowFeatureAccess(FEATURES.ACCOUNTING_DISPATCH_CANDIDATES_MANAGE, FEATURE_PERMISSIONS.EDIT),
];

const dispatchDocuments = configureDispatchDocumentsRuntime({
  prisma,
  filePublication: versionedDispatchDocumentFiles(),
  templateVersion: 'dispatch-documents-v1',
  generatorVersion: 'chromium-pdf-v1',
  publisher: { async publish(input) {
    const rendered = await renderDispatchDocumentPdf(input);
    return { bytes: rendered.bytes, mediaType: rendered.metadata.mimeType };
  } },
});
router.use(createAccountingDispatchDocumentRouter({ service: dispatchDocuments, view: accountingDispatchView }));
router.use(createSalesInvoiceRouter({ db: prisma, workspace: 'accounting', view: accountingDispatchView, edit: accountingDispatchEdit }));

const accountingCorrectionsEdit = [
  protect,
  requireWorkspaceAccess(WORKSPACES.ACCOUNTING, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.ACCOUNTING_CORRECTIONS_MANAGE, FEATURE_PERMISSIONS.EDIT),
];
const shippingCorrectionsEdit = [
  protect,
  dispatchWorkspace('edit'),
  ((req: WorkspaceRequest, res, next) => hasManagerialLoadingAuthority(req.user?.role)
    ? next() : requireFeatureAccess(FEATURES.ACCOUNTING_CORRECTIONS_MANAGE, FEATURE_PERMISSIONS.EDIT)(req, res, next)) as express.RequestHandler,
];

const dispatchAuthority = (req: WorkspaceRequest & FeatureRequest) => ({ actorRole: req.user!.role,
  workspace: req.workspace || WORKSPACES.ACCOUNTING, workspacePermission: req.workspacePermission || WORKSPACE_PERMISSIONS.EDIT,
  feature: FEATURES.ACCOUNTING_CORRECTIONS_MANAGE, featurePermission: req.featurePermission || FEATURE_PERMISSIONS.EDIT });

const managerReviewActions = new Set([
  'APPROVE_CORRECTION_FOR_SALES_EDIT',
  'DECLINE_CORRECTION',
  'CREATE_REPLACEMENT_INVOICE',
  'APPROVE_FINANCIAL_INVOICE',
  'RESOLVE_CORRECTION',
  'RECHECK_FINANCIAL_EVIDENCE_REVIEW'
]);

const featuresForAccountingAction = (body: Record<string, unknown>) => (
  body.kind === 'UPDATE_CHECK_STATUS' && ['BOUNCED', 'RETURNED'].includes(String(body.status || ''))
    ? [FEATURES.ACCOUNTING_RECORDS_APPROVE_VOID]
    : accountingActionFeature[String(body.kind)] || []
);

const dispatchError = (res: Response, error: unknown) => {
  if (error instanceof DispatchPickupVerificationError || error instanceof DispatchConfirmationConflictError) return res.status(409).json({ success: false, error: error.message });
  if (error instanceof SalesInvoiceError) return res.status(error.status).json({ success: false, error: error.message });
  const documentStatus = dispatchDocumentHttpStatus(error);
  if (documentStatus) return res.status(documentStatus).json({ success: false, error: (error as Error).message });
  if (error instanceof PilotSafetyPauseError || error instanceof DispatchAllocationConflictError || error instanceof DispatchCommercialPricingError || error instanceof DispatchRecoveryConflictError) return res.status(409).json({ success: false, error: error.message });
  if (error instanceof DispatchAllocationValidationError || error instanceof DispatchRecoveryValidationError) return res.status(400).json({ success: false, error: error.message });
  reportAccountingRequestFailure(res, error);
  return res.status(500).json({ success: false, error: 'Accounting dispatch command failed.' });
};

router.post('/dispatch-waybills/:waybillId/reconstruct-legacy', accountingDispatchEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try {
    const waybill = await prisma.accountingDispatchWaybill.findUnique({ where: { id: req.params.waybillId },
      select: { candidate: { select: { allocationRevision: { select: { loadingId: true } } } } } });
    if (!waybill) throw new LegacyWaybillReconstructionError('بارنامه پیدا نشد.');
    await createSalesInvoiceService(prisma).list({ actorId: req.user!.id, workspace: 'accounting' }, waybill.candidate.allocationRevision.loadingId);
    const result = await reconstructLegacyWaybill(prisma, { waybillId: req.params.waybillId, actorId: req.user!.id,
      reason: managerialLoadingReason(req.user!.role, req.body.reason, 'بازسازی بارنامه') || '' });
    return res.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof LegacyWaybillReconstructionError) return res.status(409).json({ success: false, error: error.message });
    if (error instanceof SalesInvoiceError) return res.status(error.status).json({ success: false, error: error.message });
    return dispatchError(res, error);
  }
});

router.get('/dispatch-waybills/:waybillId/reconstruction/pdf', accountingDispatchView, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try {
    const waybill = await prisma.accountingDispatchWaybill.findUnique({ where: { id: req.params.waybillId },
      select: { candidate: { select: { allocationRevision: { select: { loadingId: true } } } } } });
    if (!waybill) throw new LegacyWaybillReconstructionError('بارنامه پیدا نشد.');
    await createSalesInvoiceService(prisma).list({ actorId: req.user!.id, workspace: 'accounting' }, waybill.candidate.allocationRevision.loadingId);
    const document = await readLegacyWaybillReconstruction(prisma, req.params.waybillId, req.query.original === 'true');
    const record = (status: 'SUCCEEDED' | 'FAILED') => recordLegacyReconstructionHandoff(prisma,
      { waybillId: req.params.waybillId, reconstructionId: document.id, actorId: req.user!.id, status, pdfSha256: document.pdfSha256 });
    bindPrintHandoffCompletion(res, { succeeded: () => record('SUCCEEDED'), failed: () => record('FAILED') });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="reconstructed-waybill.pdf"');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(Buffer.from(document.bytes));
  } catch (error) {
    if (error instanceof LegacyWaybillReconstructionError) return res.status(409).json({ success: false, error: error.message });
    if (error instanceof SalesInvoiceError) return res.status(error.status).json({ success: false, error: error.message });
    return dispatchError(res, error);
  }
});

const validLoadingIssueCommandId = (id: unknown): id is string =>
  typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);

router.get('/loadings/:loadingId/issue-dispatch-documents/:commandId', accountingDispatchEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const { loadingId, commandId } = req.params;
  if (!validLoadingIssueCommandId(commandId)) return res.status(400).json({ success: false });
  try {
    const invoice = await createSalesInvoiceService(prisma).loadingIssueReceipt(
      { actorId: req.user!.id, workspace: 'accounting' }, loadingId, commandId,
    );
    if (!invoice) return res.status(404).json({ success: false, code: 'LOADING_ISSUE_RECEIPT_MISSING' });
    return res.json({ success: true, data: { status: 'ISSUED', commandId, invoice } });
  } catch (error) {
    if (error instanceof SalesInvoiceError) return res.status(error.status).json({ success: false, error: error.message });
    return dispatchError(res, error);
  }
});

const issueDispatchDocumentsHandler = (sellerDelegation: boolean) => async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try {
    const loadingId = req.params.loadingId;
    const invoices = createSalesInvoiceService(prisma, undefined, dispatchDocuments.documentStorage);
    const queueTurnId = req.body?.queueTurnId;
    if (queueTurnId !== undefined && (typeof queueTurnId !== 'string' || !queueTurnId.trim())) return res.sendStatus(400);
    const context = { actorId: req.user!.id, workspace: 'accounting' as const, sellerDelegation, queueTurnId };
    if (!sellerDelegation && await hasOpenSellerDispatchDuty(prisma, loadingId))
      return res.status(409).json({ success: false, error: 'ابتدا بارگیری را از صف فروشنده به حسابداری برگردانید.' });
    const { commandId, recovery } = req.body ?? {};
    if (sellerDelegation && recovery !== undefined) return res.sendStatus(403);
    const presentReceipt = (invoice: { id: string; number: string }) => sellerDelegation ? { id: invoice.id } : invoice;

    if (commandId !== undefined && !validLoadingIssueCommandId(commandId)) {
      return res.status(400).json({ success: false, error: 'شناسه فرمان صدور معتبر نیست.' });
    }
    if (recovery !== undefined && (!recovery || typeof recovery.waybillId !== 'string' ||
        typeof recovery.invoiceId !== 'string' || typeof recovery.reason !== 'string')) {
      return res.status(400).json({ success: false, error: 'اسناد باطل‌شده و دلیل صدور مجدد را مشخص کنید.' });
    }
    const command = commandId ? { id: commandId, fingerprint: createHash('sha256').update(JSON.stringify(
      queueTurnId ? [queueTurnId, recovery?.waybillId, recovery?.invoiceId, recovery?.reason.trim()]
        : recovery ? [recovery.waybillId, recovery.invoiceId, recovery.reason.trim()] : null,
    )).digest('hex') } : undefined;
    const receipt = await invoices.prepareLoadingIssue(context, loadingId, command);
    if (receipt) return res.json({ success: true, data: { status: 'ISSUED', commandId, invoice: presentReceipt(receipt) } });
    const invoiceState = await invoices.list(context, loadingId);
    if (invoiceState.invoices.some(invoice => invoice.status === 'INVALIDATED')) {
      throw new LoadingDocumentIssuanceError('فاکتور موجود نامعتبر است؛ ابتدا حسابداری باید آن را تعیین‌تکلیف کند.');
    }
    // Check before allocating a waybill number or replacing an existing document.
    if (!await pdfBrowserAvailable() && (!invoiceState.documentsComplete || !invoiceState.invoices.some(row => row.status === 'ISSUED'))) {
      return res.status(409).json({ success: false, code: 'DISPATCH_RENDERER_UNAVAILABLE',
        error: 'ابزار ساخت فایل اسناد در دسترس نیست. پشتیبانی باید مرورگر چاپ سرور را بررسی کند. سپس صدور را دوباره انجام دهید.' });
    }
    let recoveredWaybillId: string | undefined;
    if (recovery !== undefined) {
      recoveredWaybillId = await recoverLegacyLoadingWaybill(prisma, {
        loadingId, queueTurnId, actorId: context.actorId, waybillId: recovery.waybillId,
        invoiceId: recovery.invoiceId, reason: recovery.reason, commandId: command?.id,
      });
    }
    const [loading, cutover, control] = await Promise.all([
      prisma.logisticsLoading.findUnique({ where: { id: loadingId }, select: { status: true,
        canonicalAllocationRevisions: { where: { queueTurnId }, orderBy: [{ queueTurnId: 'asc' }, { revisionNumber: 'desc' }],
          include: { candidate: { include: { waybills: { include: { documentArtifacts: { select: { kind: true } },
            legacyReconstruction: { select: { id: true } } } } } } } } } }),
      prisma.shipmentStatementCutover.findUnique({ where: { id: 'customer-shipment-statements' }, select: { enabled: true, cutoverAt: true } }),
      prisma.shipmentStatementOperationsControl.findUnique({ where: { id: 'customer-shipment-statements' }, select: { paused: true } }),
    ]);
    if (!loading || loading.status !== 'FINALIZED') throw new LoadingDocumentIssuanceError('بارگیری نهایی‌شده و فعال پیدا نشد.');
    const latest = new Map<string, typeof loading.canonicalAllocationRevisions[number]>();
    for (const revision of loading.canonicalAllocationRevisions) if (!latest.has(revision.queueTurnId)) latest.set(revision.queueTurnId, revision);
    const gate = cutover ? { ...cutover, operationalPaused: control?.paused ?? true } : null;
    if (!gate || !control) throw new LoadingDocumentIssuanceError('وضعیت گذار اسناد قابل بررسی نیست.');
    const parts = [...latest.values()].map(revision => {
      const legacy = revision.sourceKind === 'SALES_CONTRACT' && (!gate?.cutoverAt || !isPostCutoverFinalization(revision.finalizedAt, gate.cutoverAt));
      return classifyLoadingDocumentPart(revision, revision.sourceKind === 'PARTNER_CASE' || Boolean(gate && gate.cutoverAt &&
        isShipmentStatementFlowActive(process.env, gate) && isPostCutoverFinalization(revision.finalizedAt, gate.cutoverAt)), legacy);
    });
    const invoice = await issueLoadingDocuments({ loadingId, parts, invoicePredecessorId: invoiceState.invoices[0]?.id ?? null,
      issueWaybill: async (candidateId, idempotencyKey) => {
        const result = await decideAccountingDispatchCandidate(prisma, { candidateId, action: 'ACCEPT', idempotencyKey,
          actorId: req.user!.id, effectiveAuthority: { actorRole: req.user!.role, workspace: req.workspace,
            workspacePermission: req.workspacePermission, feature: FEATURES.ACCOUNTING_DISPATCH_CANDIDATES_MANAGE,
            featurePermission: req.featurePermission, sellerDelegation } });
        if (!result || typeof result !== 'object' || !('status' in result) || result.status !== 'ACCEPTED') {
          throw new LoadingDocumentIssuanceError('بارنامه یکی از راننده‌ها صادر نشد؛ وضعیت پرونده را بررسی کنید.');
        }
      },
      reconstructWaybill: async candidateId => {
        const candidate = await prisma.accountingDispatchCandidate.findUnique({ where: { id: candidateId }, select: {
          waybills: { where: { status: { in: ['ISSUED', 'EXIT_RECORDED'] } }, select: { id: true } } } });
        if (!candidate || candidate.waybills.length !== 1 ||
            (recoveredWaybillId && candidate.waybills[0].id !== recoveredWaybillId)) {
          throw new LoadingDocumentIssuanceError('بارنامه معتبر راننده برای بازسازی پیدا نشد.');
        }
        await reconstructLegacyWaybill(prisma, { waybillId: candidate.waybills[0].id, actorId: req.user!.id,
          sellerDelegation, reason: 'ساخت نسخه بازسازی‌شده برای بارنامه قدیمی فاقد فایل' });
      },
      issueInvoice: idempotencyKey => invoices.issue({ ...context, requireDispatchDocumentGate: true,
        expectedRevisionIds: parts.map(part => part.revisionId), expectedWaybillId: recoveredWaybillId }, loadingId, idempotencyKey, command),
    });
    return res.json({ success: true, data: { status: 'ISSUED', commandId, invoice: presentReceipt(invoice) } });
  } catch (error) {
    if (error instanceof LoadingDocumentIssuanceError) return res.status(409).json({ success: false, error: error.message });
    if (error instanceof LegacyWaybillReconstructionError) return res.status(409).json({ success: false, error: error.message });
    if (error instanceof LoadingCancellationAccountingAccessError) return res.status(403).json({ success: false, error: error.message });
    if (error instanceof SalesInvoiceError) return res.status(error.status).json({ success: false, error: error.message });
    return dispatchError(res, error);
  }
};
router.post('/loadings/:loadingId/issue-dispatch-documents', accountingDispatchEdit, issueDispatchDocumentsHandler(false));
router.post('/seller-loadings/:loadingId/issue-dispatch-documents', protect, issueDispatchDocumentsHandler(true));

router.get('/seller-loadings/:loadingId', protect, async (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const data = await prisma.$transaction(async tx => {
      const actorId = req.user!.id;
      const duty = await readSellerDispatchDuty(tx, actorId, req.params.loadingId);
      if (!duty) return null;
      const { loading: allowed, canAct } = duty;
      const invoices = await tx.salesDispatchInvoice.findMany({ where: { loadingId: allowed.id, voidedAt: null },
        select: { queueTurnId: true, id: true, number: true, partnerCustomerInvoice: { select: { number: true } },
          buyerConfirmation: { select: { decidedAt: true, discrepancy: true, linkExpiresAt: true, codeGeneration: true, lastRequestedAt: true,
            initialSmsIntent: { select: { status: true } } } } } });
      const buyerLinksRetired = await dispatchDeliveryReceiptsAreActive(tx);
      const parts = sellerDispatchLoadingParts(allowed).map(part => {
        const invoice = invoices.find(row => !row.queueTurnId || row.queueTurnId === part.queueTurnId);
        const confirmation = invoice?.buyerConfirmation;
        return { ...part, invoice: invoice && (!allowed.partnerCaseId || invoice.partnerCustomerInvoice)
          ? { id: invoice.id, number: (invoice.partnerCustomerInvoice?.number ?? invoice.number).toString(),
            buyer: confirmation ? {
              status: confirmation.decidedAt ? (confirmation.discrepancy ? 'DISCREPANCY' : 'CONFIRMED')
                : buyerLinksRetired ? 'RETIRED' : confirmation.linkExpiresAt <= new Date() ? 'EXPIRED' : 'PENDING',
              smsStatus: confirmation.initialSmsIntent.status,
              resendAvailableAt: buyerLinksRetired ? null : buyerInvoiceResendAvailableAt(confirmation)?.toISOString() ?? null,
            } : null } : null };
      });
      return { buyerLinksRetired, loadingNumber: allowed.loadingNumber, contractId: allowed.contractId, canAct,
        invoice: parts.length === 1 ? parts[0].invoice : null,
        context: sellerDispatchLoadingContext(allowed), parts,
      };
    });
    return data ? res.json({ data }) : res.sendStatus(404);
  } catch (error) { return dispatchError(res, error); }
});
router.get('/seller-loadings/:loadingId/invoices/:invoiceId/pdf', protect, async (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const document = await prisma.$transaction(async tx => {
      const duty = await readSellerDispatchDuty(tx, req.user!.id, req.params.loadingId);
      if (!duty) return null;
      return readSellerDispatchInvoicePdf(tx, {
        where: { loadingId: duty.loading.id, voidedAt: null }, partner: Boolean(duty.loading.partnerCaseId),
      }, req.params.invoiceId);
    });
    if (!document) return res.sendStatus(404);
    return res.type('application/pdf').attachment(`dispatch-invoice-${document.number}.pdf`).send(document.pdf);
  } catch (error) { return dispatchError(res, error); }
});
router.post('/seller-loadings/:loadingId/invoices/:invoiceId/buyer-code/resend', protect, async (req: AuthRequest, res: Response) => {
  try {
    const result = await prisma.$transaction(async tx => {
      const duty = await readSellerDispatchDuty(tx, req.user!.id, req.params.loadingId, { lock: true });
      if (!duty) return 'FORBIDDEN';
      return await resendBuyerInvoiceCodeByInvoice(tx, req.params.invoiceId, duty.loading.id, req.user!.id)
        ? 'QUEUED' : 'UNAVAILABLE';
    });
    if (result === 'FORBIDDEN') return res.sendStatus(404);
    if (result === 'UNAVAILABLE') return res.status(409).json({ error: 'ارسال مجدد در این لحظه ممکن نیست. وضعیت تأیید خریدار و مهلت ارسال کد را بررسی کنید.' });
    return res.json({ data: { queued: true } });
  } catch (error) { return dispatchError(res, error); }
});
router.post('/seller-loadings/:loadingId/candidates/:candidateId/pickup/:command', protect, async (req: AuthRequest, res: Response) => {
  const { loadingId, candidateId, command } = req.params;
  if (command !== 'send' && command !== 'verify') return res.sendStatus(404);
  const actorId = req.user!.id;
  try {
    const result = await processPickupVerification(prisma, { candidateId, actorId, command: command === 'send' ? 'SEND' : 'VERIFY',
      waybillId: req.body?.waybillId, confirmation: createDispatchConfirmationService, sellerDelegation: true,
      code: req.body?.code, secret: process.env.DISPATCH_CONFIRMATION_OTP_SECRET || '',
      authorizePartnerCase: async () => true,
      authorizeLoading: async (tx, currentLoadingId) =>
        currentLoadingId === loadingId && Boolean((await authorizeSellerDispatch(tx, actorId, loadingId, { lock: true }))?.revisions
          .some(revision => revision.candidate?.id === candidateId)),
      sendSms: async (phoneNumber, code, dispatchNumber) =>
        (await smsService.sendDispatchConfirmationOtp({ phoneNumber, code, dispatchNumber })).success,
    });
    return result.denied ? res.sendStatus(403) : res.json({ data: result });
  } catch (error) { return dispatchError(res, error); }
});
router.post('/loadings/:loadingId/return-seller-duty', accountingDispatchEdit, async (req: AuthRequest, res: Response) => {
  try {
    const actorId = req.user!.id;
    const ok = await prisma.$transaction(async tx => {
      const loading = await tx.logisticsLoading.findUnique({ where: { id: req.params.loadingId }, select: { id: true, partnerCaseId: true } });
      if (!loading) return false;
      if (loading.partnerCaseId && !(await createAuditedPartnerAuthorization(tx, { actorId, purpose: 'ACCOUNTING', channel: 'API' },
        { correlationId: randomUUID(), reason: 'بازگشت وظیفه صدور اسناد به حسابداری' })
        .authorize('ACCOUNTING_WRITE', { kind: 'CASE', id: loading.partnerCaseId })).ok) return false;
      await closeSellerDispatchDuties(tx, actorId, 'CANCELLED', loading.id);
      return true;
    });
    return ok ? res.json({ success: true }) : res.sendStatus(404);
  } catch (error) { return dispatchError(res, error); }
});

router.post('/loadings/:loadingId/print-documents', accountingDispatchView, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  const handoffs: Array<Awaited<ReturnType<typeof dispatchDocuments.printHandoff>>> = [];
  const legacyHandoffs: Array<{ waybillId: string; reconstructionId: string; pdfSha256: string }> = [];
  try {
    const loadingId = req.params.loadingId;
    const queueTurnId = req.body?.queueTurnId;
    if (queueTurnId !== undefined && (typeof queueTurnId !== 'string' || !queueTurnId.trim())) return res.sendStatus(400);
    const context = { actorId: req.user!.id, workspace: 'accounting' as const, queueTurnId };
    const invoices = createSalesInvoiceService(prisma);
    const documents: Uint8Array[] = [];
    let targets = [loadingId];
    if (req.body?.visit === true) {
      if (!queueTurnId) return res.sendStatus(400);
      const members = await prisma.logisticsLoading.findMany({ where: { visitTurnId: queueTurnId, status: 'FINALIZED' },
        select: { id: true }, orderBy: [{ deliveryOrder: 'asc' }, { createdAt: 'asc' }] });
      if (!members.some(m => m.id === loadingId)) return res.sendStatus(409);
      targets = members.map(m => m.id);
    }
    for (const loadingId of targets) {
      const state = await invoices.list(context, loadingId, 'print');
      const issued = state.invoices.filter(invoice => invoice.status === 'ISSUED');
      if (issued.length !== 1) throw new SalesInvoiceError('برای چاپ همه اسناد، ابتدا فاکتور فروش معتبر صادر کنید.');
      const revisions = await prisma.logisticsAllocationRevision.findMany({ where: { loadingId, queueTurnId: issued[0].queueTurnId ?? undefined },
        orderBy: [{ queueTurnId: 'asc' }, { revisionNumber: 'desc' }],
        select: { queueTurnId: true, candidate: { select: { status: true, waybills: {
          where: { status: { in: ['ISSUED', 'EXIT_RECORDED'] } }, select: { id: true,
            legacyReconstruction: { select: { id: true } } } } } } } });
      const latest = new Map<string, typeof revisions[number]>();
      for (const revision of revisions) if (!latest.has(revision.queueTurnId)) latest.set(revision.queueTurnId, revision);
      if (!latest.size || latest.size > 100 || [...latest.values()].some(revision =>
        revision.candidate?.status !== 'ACCEPTED' || revision.candidate.waybills.length !== 1)) {
        throw new SalesInvoiceError('بارنامه معتبر همه راننده‌ها برای چاپ لازم است.');
      }
      const waybillBytes: Uint8Array[] = [];
      for (const revision of latest.values()) {
        const waybill = revision.candidate!.waybills[0];
        if (waybill.legacyReconstruction) {
          const document = await readLegacyWaybillReconstruction(prisma, waybill.id);
          legacyHandoffs.push({ waybillId: waybill.id, reconstructionId: document.id, pdfSha256: document.pdfSha256 });
          waybillBytes.push(document.bytes);
        } else {
          const handoff = await dispatchDocuments.printHandoff({ waybillId: waybill.id,
            kinds: ['WAYBILL'], idempotencyKey: randomUUID(), correlationId: randomUUID(), actorId: req.user!.id });
          handoffs.push(handoff);
          if (handoff.documents.length !== 1) throw new SalesInvoiceError('فایل بارنامه یکی از راننده‌ها معتبر نیست.');
          waybillBytes.push(handoff.documents[0].bytes);
        }
      }
      const invoice = await invoices.download(context, loadingId, issued[0].id, true);
      documents.push(invoice.bytes, ...waybillBytes);
    }
    const pdf = await mergeDispatchPdfs(documents);
    const complete = (status: 'SUCCEEDED' | 'FAILED') => completeHandoffs([
      ...handoffs.map(handoff => () => status === 'SUCCEEDED' ? handoff.complete.succeeded() : handoff.complete.failed('RESPONSE_FAILED')),
      ...legacyHandoffs.map(handoff => () => recordLegacyReconstructionHandoff(prisma, { ...handoff, actorId: req.user!.id, status })),
    ]);
    bindPrintHandoffCompletion(res, { succeeded: () => complete('SUCCEEDED'), failed: () => complete('FAILED') });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="loading-documents.pdf"');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(pdf);
  } catch (error) {
    try { await completeHandoffs([
      ...handoffs.map(handoff => () => handoff.complete.failed('COMBINED_PRINT_FAILED')),
      ...legacyHandoffs.map(handoff => () => recordLegacyReconstructionHandoff(prisma, { ...handoff, actorId: req.user!.id, status: 'FAILED' })),
    ]); } catch (auditError) { console.error('Combined print failure audit failed:', auditError); }
    if (error instanceof DispatchMergeUnavailableError) return res.status(503).json({ success: false, error: error.message });
    if (error instanceof LegacyWaybillReconstructionError) return res.status(409).json({ success: false, error: error.message });
    if (error instanceof SalesInvoiceError) return res.status(error.status).json({ success: false, error: error.message });
    return dispatchError(res, error);
  }
});

router.get('/dispatch-corrections', accountingDispatchView, async (_req: AuthRequest, res: Response) => {
  try { return res.json({ success: true, data: await prisma.dispatchCorrection.findMany({ include: { lines: true, waybill: true }, orderBy: { createdAt: 'desc' } }) }); }
  catch (error) { return dispatchError(res, error); }
});

router.post('/dispatch-corrections', shippingCorrectionsEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try { return res.status(201).json({ success: true, data: await createDispatchCorrection(prisma, { waybillId: req.body.waybillId,
    reason: managerialLoadingReason(req.user!.role, req.body.reason, 'اصلاح سند ارسال') || '',
    effectiveAt: new Date(req.body.effectiveAt), lines: req.body.lines, reversalOfId: req.body.reversalOfId,
    reattributions: req.body.reattributions,
    actorId: req.user!.id, authority: dispatchAuthority(req) }) }); }
  catch (error) { return dispatchError(res, error); }
});

router.post('/dispatch-corrections/:id/post', shippingCorrectionsEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try { return res.json({ success: true, data: await postDispatchCorrection(prisma, { correctionId: req.params.id,
    actorId: req.user!.id, authority: dispatchAuthority(req),
    idempotencyKey: String(req.get('Idempotency-Key') || req.body.idempotencyKey || ''),
    correlationId: String(req.get('X-Correlation-Id') || req.body.correlationId || '') }, {
      artifactPreparer: getStatementAdjustmentArtifactPreparer() || undefined,
    }) }); }
  catch (error) { return dispatchError(res, error); }
});

router.post('/dispatch-outages/verify', accountingCorrectionsEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try { return res.status(201).json({ success: true, data: await verifyErpWideOutage(prisma, { reason: req.body.reason,
    verification: req.body.verification || {}, actualStartedAt: new Date(req.body.actualStartedAt),
    actorId: req.user!.id, authority: dispatchAuthority(req) }) }); }
  catch (error) { return dispatchError(res, error); }
});

router.post('/dispatch-outages/:id/end', accountingCorrectionsEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try { return res.json({ success: true, data: await endErpWideOutage(prisma, { outageId: req.params.id,
    actualEndedAt: new Date(req.body.actualEndedAt), actorId: req.user!.id, authority: dispatchAuthority(req) }) }); }
  catch (error) { return dispatchError(res, error); }
});

router.post('/manual-outage-exits', accountingCorrectionsEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try { return res.status(201).json({ success: true, data: await createManualOutageExit(prisma, { outageId: req.body.outageId,
    waybillId: req.body.waybillId, paperNumber: req.body.paperNumber, actualOccurredAt: new Date(req.body.actualOccurredAt),
    paperEvidence: req.body.paperEvidence || {}, actorId: req.user!.id, authority: dispatchAuthority(req) }) }); }
  catch (error) { return dispatchError(res, error); }
});

router.post('/manual-outage-exits/:id/accounting-approval', shippingCorrectionsEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try { return res.json({ success: true, data: await approveManualOutageExit(prisma, { id: req.params.id, role: 'ACCOUNTING',
    actorId: req.user!.id, authority: dispatchAuthority(req) }) }); }
  catch (error) { return dispatchError(res, error); }
});

router.get('/dispatch-evidence-exceptions', accountingDispatchView, async (_req: AuthRequest, res: Response) => {
  try { return res.json({ success: true, data: await prisma.dispatchEvidenceException.findMany({ orderBy: { createdAt: 'desc' } }) }); }
  catch (error) { return dispatchError(res, error); }
});

const sepidarReferenceAuditActions = ['REGISTER_SEPIDAR_LOADING_REFERENCE', 'CORRECT_SEPIDAR_LOADING_REFERENCE'];
const sepidarReferenceAuditOrder = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.AccountingAuditLogOrderByWithRelationInput[];
const sepidarReferenceAuditFields = { id: true, beforeState: true, afterState: true, actorId: true, createdAt: true, note: true } as const;

const normalizeDispatchSearch = (value: unknown) => String(value ?? '').toLowerCase().trim()
  .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 1776))
  .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 1632))
  .replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/[\u200c\u200f\u200e]/g, ' ').replace(/\s+/g, ' ').trim();

const dispatchCandidateStatusFilters = new Set([
  'PENDING', 'ACCEPTED', 'REJECTED', 'RETURNED', 'WITHDRAWN', 'STALE_REQUIRES_SUCCESSOR', 'EVIDENCE_CONFLICT', 'CANCELLED',
]);
const dispatchInvoiceFilters = new Set(['registered', 'legacy', 'missing']);
const dispatchSearchStatusLabels: Record<string, string> = {
  PENDING: 'در انتظار بررسی',
  ACCEPTED: 'پذیرفته‌شده',
  REJECTED: 'برای اصلاح بازگردانده‌شده',
  RETURNED: 'برای اصلاح بازگردانده‌شده',
  CANCELLED: 'بارگیری لغوشده',
};

router.get('/dispatch-financial-followups', accountingDispatchView, async (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const data = await readPartnerSnapshot(prisma, tx => listDispatchFinancialFollowups(tx, req.user!.id));
    return res.json({ data });
  } catch (error) { return dispatchError(res, error); }
});

router.get('/driver-distribution', accountingDispatchView, async (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const before = parseDriverDistributionCursor(req.query.before);
  const filters = parseDriverDistributionFilters(req.query);
  if ((req.query.before !== undefined && !before) || !filters) return res.sendStatus(400);
  const request = new AbortController();
  const onClose = () => request.abort();
  res.once('close', onClose);
  try {
    const data = await readDriverDistribution(prisma, { actorId: req.user!.id, performance: req.query.performance === '1', before: before ?? undefined,
      correlationId: randomUUID(), signal: request.signal, ...filters });
    if (!request.signal.aborted) return res.json({ data });
  } catch (error) {
    if (!request.signal.aborted) return dispatchError(res, error);
  } finally { res.off('close', onClose); }
});

for (const action of ['detail', 'resend', 'correct-phone'] as const) {
  const path = '/driver-distribution/:receiptId';
  const handler = async (req: AuthRequest, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const binding = { receiptId: req.params.receiptId, actorId: req.user!.id, correlationId: randomUUID() };
    try {
      const data = await manageAccountingDeliveryCode(prisma, action === 'correct-phone'
        ? { ...binding, action, phoneNumber: req.body?.phoneNumber } : { ...binding, action });
      return data ? res.json({ data }) : res.status(404).json({ error: 'رسید خروج یافت نشد.' });
    } catch (error) {
      if (error instanceof DispatchDeliveryRecoveryError) return res.status(error.status).json({ error: error.message });
      console.error('Accounting delivery recovery failed', { errorName: error instanceof Error ? error.name : 'Unknown' });
      return res.status(500).json({ error: 'پیگیری کد تحویل انجام نشد.' });
    }
  };
  if (action === 'detail') router.get(path, accountingDispatchEdit, handler);
  else router.post(`${path}/${action}`, accountingDispatchEdit, handler);
}

router.get('/dispatch-candidates', accountingDispatchView, async (req: AuthRequest, res: Response) => {
  const loadingId = typeof req.query.loadingId === 'string' ? req.query.loadingId.trim() : undefined;
  if (req.query.loadingId !== undefined && !loadingId) return res.sendStatus(400);
  const documentQueue = req.query.documentQueue;
  const statusFilter = req.query.status;
  const invoiceFilter = req.query.sepidar;
  if ((statusFilter !== undefined && (typeof statusFilter !== 'string' || !dispatchCandidateStatusFilters.has(statusFilter)))
    || (invoiceFilter !== undefined && (typeof invoiceFilter !== 'string' || !dispatchInvoiceFilters.has(invoiceFilter)))
    || ((loadingId || documentQueue) && (statusFilter !== undefined || invoiceFilter !== undefined))) return res.sendStatus(400);
  if (documentQueue !== undefined && (documentQueue === 'GROUP'
    ? !loadingId || req.query.page !== undefined || req.query.pageSize !== undefined || req.query.search !== undefined
    : !isDispatchDocumentQueueState(documentQueue) || !!loadingId || req.query.search !== undefined)) return res.sendStatus(400);
  const paginated = req.query.page !== undefined || req.query.pageSize !== undefined || req.query.search !== undefined
    || statusFilter !== undefined || invoiceFilter !== undefined;
  const page = Number(req.query.page ?? 1);
  const pageSize = Number(req.query.pageSize ?? 50);
  const searchInput = req.query.search ?? '';
  if (paginated && (loadingId || !Number.isSafeInteger(page) || page < 1
    || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100
    || typeof searchInput !== 'string' || searchInput.length > 200)) return res.sendStatus(400);
  const search = normalizeDispatchSearch(searchInput).split(/[\s،,]+/).filter(Boolean);
  try {
    const { manage, confirmation, candidates, relatedCandidates, invoiceActionCandidateIds, pagination, documentSummary } = await readPartnerSnapshot(prisma, async tx => {
      const owners = await tx.accountingDispatchCandidate.findMany({
        where: loadingId ? { allocationRevision: { loadingId } } : undefined,
        orderBy: { id: 'asc' }, select: {
        id: true, allocationRevision: { select: { sourceKind: true, partnerCaseId: true, loadingId: true } },
      } });
      const authority = createAuditedPartnerAuthorization(tx, { actorId: req.user!.id, purpose: 'ACCOUNTING', channel: 'LIST' }, {
        correlationId: String(req.get('X-Correlation-Id') || randomUUID()), reason: 'بررسی دسترسی فهرست اسناد ارسال پرونده همکار',
      });
      const allowedPartnerCases = new Set<string>();
      const writablePartnerCases = new Set<string>();
      for (const caseId of [...new Set(owners.flatMap(owner => owner.allocationRevision.sourceKind === 'PARTNER_CASE'
        && owner.allocationRevision.partnerCaseId ? [owner.allocationRevision.partnerCaseId] : []))].sort()) {
        if ((await authority.authorize('ACCOUNTING_READ', { kind: 'CASE', id: caseId })).ok) {
          allowedPartnerCases.add(caseId);
          if ((await authority.authorize('ACCOUNTING_WRITE', { kind: 'CASE', id: caseId })).ok) writablePartnerCases.add(caseId);
        }
      }
      // With no Partner roots there is no central Case authorization above to
      // take the User -> authority fence, so take that same ordered fence here.
      if (!owners.some(owner => owner.allocationRevision.sourceKind === 'PARTNER_CASE')) {
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${req.user!.id} FOR UPDATE`;
        await tx.$queryRaw`SELECT revision FROM effective_authorization_state WHERE id = 1 FOR UPDATE`;
      }
      if (!await readPartnerDispatchAccountingViewCapability(tx, req.user!.id)) {
        throw new DispatchDocumentAuthorizationError('Current Accounting dispatch view authority is required.');
      }
      const manage = await resolveNarrowFeatureAccess(tx, { userId: req.user!.id, role: req.user!.role,
        workspace: WORKSPACES.ACCOUNTING, feature: FEATURES.ACCOUNTING_DISPATCH_CANDIDATES_MANAGE,
        requiredPermission: FEATURE_PERMISSIONS.EDIT });
      const confirmation = await resolveNarrowFeatureAccess(tx, { userId: req.user!.id, role: req.user!.role,
        workspace: WORKSPACES.ACCOUNTING, feature: FEATURES.ACCOUNTING_DISPATCH_CONFIRMATION_MANAGE,
        requiredPermission: FEATURE_PERMISSIONS.EDIT });
      const canManageOwner = (owner: typeof owners[number]['allocationRevision']) => manage.allowed &&
        (owner.sourceKind === 'SALES_CONTRACT' || (owner.sourceKind === 'PARTNER_CASE' &&
          owner.partnerCaseId !== null && writablePartnerCases.has(owner.partnerCaseId)));
      const blockedReferenceLoadingIds = new Set(owners.filter(owner => !canManageOwner(owner.allocationRevision))
        .map(owner => owner.allocationRevision.loadingId));
      // A Partner profile never receives internal wholesale documents even when a residual
      // grant permits the generic dispatch registry or a physical waybill.
      const partnerProfile = await tx.partnerProfile.findUnique({
        where: { userId: req.user!.id }, select: { id: true },
      });
      const allowedIds = owners.flatMap(owner => owner.allocationRevision.sourceKind === 'SALES_CONTRACT'
        || (owner.allocationRevision.sourceKind === 'PARTNER_CASE' && owner.allocationRevision.partnerCaseId
          && !(documentQueue && partnerProfile) && allowedPartnerCases.has(owner.allocationRevision.partnerCaseId)) ? [owner.id] : []);
      const partnerCases = allowedPartnerCases.size ? await tx.partnerSaleCase.findMany({
        where: { id: { in: [...allowedPartnerCases] } }, select: {
          id: true, caseNumber: true, customerContract: { select: { contractNumber: true } },
        },
      }) : [];
      const partnerCaseById = new Map(partnerCases.map(row => [row.id, row]));
      const allowedOwnerIds = new Set(allowedIds);
      const restrictedLoadingIds = new Set(owners.filter(owner => !allowedOwnerIds.has(owner.id))
        .map(owner => owner.allocationRevision.loadingId));
      if (partnerProfile) {
        for (const owner of owners) {
          if (owner.allocationRevision.sourceKind === 'PARTNER_CASE') restrictedLoadingIds.add(owner.allocationRevision.loadingId);
        }
      }
      const candidates = await tx.accountingDispatchCandidate.findMany({ where: { id: { in: allowedIds } }, select: {
        id: true, allocationRevisionId: true, status: true, createdAt: true, dispositionAt: true, dispositionReason: true,
        pickupVerification: { select: { verifiedAt: true } },
        allocationRevision: { select: { snapshot: true, loadingId: true, queueTurnId: true, revisionNumber: true,
          loading: { select: { status: true, loadingNumber: true, createdAt: true, visitTurnId: true, deliveryOrder: true, visitTurn: { select: { visitLoadings: { where: { status: 'DRAFT' }, take: 1, select: { id: true } }, addingLoading: true, visitVersion: true } } } } } },
        waybills: { orderBy: { issuedAt: 'asc' }, select: { id: true, number: true, status: true,
          exitAuthorizations: { where: { OR: [{ guardDiscrepancy: true }, { status: 'ACTIVE', validUntil: { gt: new Date() } }] }, select: { guardDiscrepancy: true, revocationReason: true, status: true } },
          issuedAt: true, voidedAt: true, replacesWaybillId: true,
          legacyReconstruction: { select: { id: true, createdAt: true } },
          physicalExit: { select: { recordedAt: true } },
          _count: { select: { documentArtifacts: { where: { kind: 'WAYBILL' } } } } } },
      } });
      const currentInvoices = await tx.salesDispatchInvoice.findMany({
        where: { loadingId: { in: [...new Set(candidates.map(candidate => candidate.allocationRevision.loadingId))] }, voidedAt: null },
        select: { loadingId: true, queueTurnId: true, id: true, number: true, issuedAt: true, buyerConfirmation: {
          select: { decidedAt: true, discrepancy: true, linkExpiresAt: true, initialSmsIntent: { select: { status: true } } },
        } },
      });
      const exitedLoadingIds = new Set<string>();
      const pendingExitLoadingIds = new Set<string>();
      for (const { allocationRevision, waybills } of candidates) {
        if (waybills.some(waybill => waybill.status === 'EXIT_RECORDED')) exitedLoadingIds.add(allocationRevision.loadingId).add(JSON.stringify([allocationRevision.loadingId, allocationRevision.queueTurnId]));
        if (waybills.some(waybill => waybill.status === 'ISSUED')) pendingExitLoadingIds.add(allocationRevision.loadingId).add(JSON.stringify([allocationRevision.loadingId, allocationRevision.queueTurnId]));
      }
      const buyerLinksRetired = await dispatchDeliveryReceiptsAreActive(tx);
      const currentInvoiceByLoading = new Map(currentInvoices.map(({ id, number, loadingId, queueTurnId, issuedAt, buyerConfirmation }) => [
        queueTurnId ? JSON.stringify([loadingId, queueTurnId]) : loadingId, { id, number: number.toString(), issuedAt, ...(restrictedLoadingIds.has(loadingId) ? {} : {
          buyerConfirmation: buyerConfirmation ? {
            decidedAt: buyerConfirmation.decidedAt,
            hasDiscrepancy: Boolean(buyerConfirmation.discrepancy),
            linkRetired: buyerLinksRetired,
            linkExpiresAt: buyerConfirmation.linkExpiresAt,
            smsStatus: buyerConfirmation.initialSmsIntent.status,
          } : null,
          buyerLinkMissingAfterExit: !buyerLinksRetired && !buyerConfirmation && exitedLoadingIds.has(queueTurnId ? JSON.stringify([loadingId, queueTurnId]) : loadingId) && !pendingExitLoadingIds.has(queueTurnId ? JSON.stringify([loadingId, queueTurnId]) : loadingId),
        }) },
      ]));
      const invoiceActivity = await tx.salesDispatchInvoice.groupBy({
        by: ['loadingId'],
        where: { loadingId: { in: [...new Set(candidates.map(candidate => candidate.allocationRevision.loadingId))] } },
        _max: { issuedAt: true, voidedAt: true },
      });
      const invoiceActivityByLoading = new Map(invoiceActivity.map(invoice => [invoice.loadingId, invoice._max]));
      const authorizedLoadingIds = [...new Set(candidates.map(candidate => candidate.allocationRevision.loadingId))]
        .filter(id => !restrictedLoadingIds.has(id));
      const sepidarRows = !documentQueue && authorizedLoadingIds.length ? await tx.sepidarDispatchInvoice.findMany({
        where: { loadingId: { in: authorizedLoadingIds } },
        select: { ...sepidarInvoiceFields, loadingId: true }, orderBy: { number: 'asc' },
      }) : [];
      const sepidarByLoading = new Map<string, typeof sepidarRows>();
      for (const invoice of sepidarRows) {
        const group = sepidarByLoading.get(invoice.loadingId) ?? [];
        group.push(invoice);
        sepidarByLoading.set(invoice.loadingId, group);
      }
      const time = (value?: Date | null) => value?.getTime() ?? 0;
      const ownerById = new Map(owners.map(owner => [owner.id, owner.allocationRevision]));
      const readLines = async (rows: Array<{ id: string; allocationRevisionId: string }>) => {
        const revisionIds = rows.filter(row => ownerById.get(row.id)?.sourceKind === 'SALES_CONTRACT')
          .map(row => row.allocationRevisionId);
        const lines = revisionIds.length ? await tx.logisticsAllocationRevisionLine.findMany({
          where: { revisionId: { in: revisionIds } },
          select: { revisionId: true, snapshot: true, quantity: true, unit: true },
        }) : [];
        const byRevision = new Map<string, typeof lines>();
        for (const line of lines) {
          const group = byRevision.get(line.revisionId) ?? [];
          group.push(line);
          byRevision.set(line.revisionId, group);
        }
        return byRevision;
      };
      // Only a contract-number search needs line snapshots beyond the returned page.
      const searchLines = search.length ? await readLines(candidates) : undefined;
      const sellerDelegated = new Set((await tx.crossWorkspaceDuty.findMany({
        where: { sourceType: sellerDispatchSource, status: 'OPEN', sourceId: { in: authorizedLoadingIds } },
        select: { sourceId: true },
      })).map(duty => duty.sourceId));
      const ordered = candidates.map(candidate => {
        const owner = ownerById.get(candidate.id);
        const { allocationRevision, waybills, ...candidateData } = candidate;
        const invoice = invoiceActivityByLoading.get(allocationRevision.loadingId);
        const lastActivityAt = new Date(Math.max(time(candidate.createdAt), time(candidate.dispositionAt),
          time(invoice?.issuedAt), time(invoice?.voidedAt), ...candidate.waybills.map(waybill => Math.max(
            time(waybill.issuedAt), time(waybill.voidedAt), time(waybill.legacyReconstruction?.createdAt), time(waybill.physicalExit?.recordedAt),
          ))));
        const maySeeInvoices = !restrictedLoadingIds.has(allocationRevision.loadingId);
        const sepidarInvoices = presentSepidarInvoices(sepidarByLoading.get(allocationRevision.loadingId) ?? []);
        const partnerCase = owner?.partnerCaseId ? partnerCaseById.get(owner.partnerCaseId) : undefined;
        const partnerContractNumber = !partnerProfile ? partnerCase?.customerContract?.contractNumber : undefined;
        return { ...candidateData, lastActivityAt, currentSalesInvoice: currentInvoiceByLoading.get(JSON.stringify([allocationRevision.loadingId, allocationRevision.queueTurnId])) ?? currentInvoiceByLoading.get(allocationRevision.loadingId) ?? null, loadingId: allocationRevision.loadingId,
          queueTurnId: allocationRevision.queueTurnId, revisionNumber: allocationRevision.revisionNumber,
          contractNumbers: partnerContractNumber ? [partnerContractNumber] : [],
          sepidarInvoices,
          sepidarLoadingReference: sepidarInvoices[0]?.number ?? null,
          visitTurnId: allocationRevision.loading.visitTurnId, visitAdding: allocationRevision.loading.visitTurn?.addingLoading || !!allocationRevision.loading.visitTurn?.visitLoadings.length,
          guardDiscrepancy: waybills.find(w => w.status === 'ISSUED')?.exitAuthorizations.find(a => a.guardDiscrepancy)?.revocationReason,
          visitAuthorized: waybills.some(w => w.status === 'ISSUED' && w.exitAuthorizations.some(a => a.status === 'ACTIVE')),
          visitVersion: allocationRevision.loading.visitTurn?.visitVersion, deliveryOrder: allocationRevision.loading.deliveryOrder,
          loadingCreatedAt: allocationRevision.loading.createdAt,
          loadingStatus: allocationRevision.loading.status,
          canManageSepidarLoadingReference: allocationRevision.loading.status === 'FINALIZED' &&
            maySeeInvoices && !blockedReferenceLoadingIds.has(allocationRevision.loadingId),
          summary: { ...projectAccountingDispatchCandidateSummary(allocationRevision.snapshot), loadingNumber: allocationRevision.loading.loadingNumber },
          partnerCaseNumber: partnerCase?.caseNumber ?? null,
          waybills: waybills.map(({ _count, exitAuthorizations, ...waybill }) => ({
            ...waybill, number: waybill.number.toString(), hasWaybillArtifact: _count.documentArtifacts === 1,
          })),
          sellerDelegated: sellerDelegated.has(allocationRevision.loadingId),
          canManage: Boolean(owner && canManageOwner(owner)) };
      }).sort((left, right) => right.lastActivityAt.getTime() - left.lastActivityAt.getTime()
        || right.createdAt.getTime() - left.createdAt.getTime() || left.id.localeCompare(right.id));
      if (documentQueue === 'GROUP' || isDispatchDocumentQueueState(documentQueue)) return {
        manage, confirmation, candidates: undefined, relatedCandidates: undefined, invoiceActionCandidateIds: undefined, pagination: undefined,
        documentSummary: await readDispatchDocumentQueueSummary(
          tx, ordered, new Map(candidates.map(row => [row.id, row.allocationRevision.snapshot])),
          { state: documentQueue, page, pageSize },
        ),
      };
      const contractNumbers = (lines: ReturnType<typeof projectAccountingDispatchLines>) =>
        [...new Set(lines.flatMap(line => line.contractNumber ? [line.contractNumber] : []))];
      const hydrate = async (rows: typeof ordered, related: typeof ordered = []) => {
        const returned = [...rows, ...related];
        const loadingIds = [...new Set(returned.map(row => row.loadingId))].filter(id => !restrictedLoadingIds.has(id));
        const [lineGroups, referenceHistory] = await Promise.all([
          searchLines ?? readLines(returned),
          loadingIds.length ? tx.accountingAuditLog.findMany({ where: {
            entityType: 'LogisticsLoading', entityId: { in: loadingIds },
            action: { in: sepidarReferenceAuditActions },
          }, select: { entityId: true, ...sepidarReferenceAuditFields }, orderBy: sepidarReferenceAuditOrder }) : [],
        ]);
        const historyByLoading = new Map<string, typeof referenceHistory>();
        for (const entry of referenceHistory) {
          if (!entry.entityId) continue;
          const history = historyByLoading.get(entry.entityId) ?? [];
          history.push(entry);
          historyByLoading.set(entry.entityId, history);
        }
        const project = ({ allocationRevisionId, ...row }: typeof ordered[number]) => {
          const lines = projectAccountingDispatchLines(lineGroups.get(allocationRevisionId) ?? []);
          return { ...row, lines, contractNumbers: [...new Set([...row.contractNumbers, ...contractNumbers(lines)])],
            sepidarLoadingReferenceHistory: historyByLoading.get(row.loadingId) ?? [] };
        };
        return { candidates: rows.map(project), relatedCandidates: related.map(project) };
      };
      if (!paginated) return {
        manage, confirmation, candidates: (await hydrate(ordered)).candidates,
        relatedCandidates: undefined, invoiceActionCandidateIds: undefined, pagination: undefined, documentSummary: undefined,
      };
      const matches = ordered.filter(row => {
        const status = row.loadingStatus === 'CANCELLED' ? 'CANCELLED' : row.status;
        if (statusFilter && statusFilter !== status && !(statusFilter === 'REJECTED' && status === 'RETURNED')) return false;
        const invoiceState = !row.sepidarInvoices.length ? 'missing'
          : row.sepidarInvoices.some(invoice => invoice.amountRial === null) ? 'legacy' : 'registered';
        if (invoiceFilter && invoiceState !== invoiceFilter) return false;
        if (!search.length) return true;
        const values = [
          row.summary.loadingNumber, ...row.sepidarInvoices.map(invoice => invoice.number), row.summary.driverName, row.summary.plate,
          row.summary.customerName, row.summary.projectName, row.summary.projectAddress, row.partnerCaseNumber,
          dispatchSearchStatusLabels[status], ...(row.summary.personalPickup?.partners ?? []).map(partner => partner.name),
          ...row.waybills.map(waybill => waybill.number), ...row.contractNumbers,
          ...contractNumbers(projectAccountingDispatchLines(searchLines?.get(row.allocationRevisionId) ?? [])),
        ].map(normalizeDispatchSearch);
        return search.every(token => values.some(value => value.includes(token)));
      });
      const groupKey = (r: typeof ordered[number]) =>
        r.visitTurnId && r.loadingStatus !== 'CANCELLED' && ['ACCEPTED','PENDING','RETURNED','REJECTED'].includes(r.status)
          ? 'visit:' + r.visitTurnId : 'row:' + r.id;
      const keys = [...new Set(matches.map(groupKey))];
      const currentPage = Math.min(page, Math.max(1, Math.ceil(keys.length / pageSize)));
      const start = (currentPage - 1) * pageSize;
      const pageKeys = new Set(keys.slice(start,start + pageSize));
      const selected = ordered.filter(r => pageKeys.has(groupKey(r)));
      const ids = new Set(selected.map(row => row.id));
      const loadingIds = new Set(selected.map(row => row.loadingId));
      const invoiceCandidatesByLoading = new Map<string, string>();
      for (const row of matches) {
        if (!loadingIds.has(row.loadingId) || !row.currentSalesInvoice) continue;
        const activeWaybill = row.waybills.find(waybill => waybill.status === 'ISSUED' || waybill.status === 'EXIT_RECORDED');
        if (!invoiceCandidatesByLoading.has(row.currentSalesInvoice.id) || activeWaybill?.status === 'ISSUED') {
          invoiceCandidatesByLoading.set(row.currentSalesInvoice.id, row.id);
        }
      }
      return {
        manage, confirmation,
        documentSummary: undefined,
        ...await hydrate(selected, ordered.filter(row => loadingIds.has(row.loadingId) && !ids.has(row.id))),
        invoiceActionCandidateIds: [...invoiceCandidatesByLoading.values()].filter(id => ids.has(id)),
        pagination: { page: currentPage, pageSize, total: keys.length },
      };
    });
    res.setHeader('X-Dispatch-Documents-Permission', manage.allowed ? 'MANAGE' : 'VIEW');
    if (documentSummary) {
      res.setHeader('Cache-Control', 'private, no-store');
      return res.json({ success: true, data: documentSummary });
    }
    return res.json({ success: true, data: candidates, relatedCandidates, invoiceActionCandidateIds, pagination, capabilities: {
      canManageAccountingCandidates: manage.allowed,
      canManageAccountingConfirmation: confirmation.allowed,
    } });
  } catch (error) { return dispatchError(res, error); }
});

const authorizeSepidarInvoices = async (tx: Prisma.TransactionClient, req: WorkspaceRequest & FeatureRequest, loadingId: string) => {
  const candidates = await tx.accountingDispatchCandidate.findMany({
    where: { allocationRevision: { loadingId } },
    select: { allocationRevision: { select: { sourceKind: true, partnerCaseId: true } } },
  });
  if (!candidates.length) return false;
  const partnerCases = [...new Set(candidates.flatMap(candidate => candidate.allocationRevision.sourceKind === 'PARTNER_CASE'
    ? candidate.allocationRevision.partnerCaseId ? [candidate.allocationRevision.partnerCaseId] : [''] : []))].sort();
  if (partnerCases.length) {
    if (partnerCases.includes('')) return false;
    const authority = createAuditedPartnerAuthorization(tx, { actorId: req.user!.id, purpose: 'ACCOUNTING', channel: 'API' }, {
      correlationId: String(req.get('X-Correlation-Id') || randomUUID()), reason: 'ثبت شماره فاکتور سپیدار',
    });
    for (const caseId of partnerCases) {
      if (!(await authority.authorize('ACCOUNTING_WRITE', { kind: 'CASE', id: caseId })).ok) return false;
    }
    const actor = await tx.user.findUnique({ where: { id: req.user!.id }, select: { partnerProfile: { select: { id: true } } } });
    if (actor?.partnerProfile) return false;
  } else {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${req.user!.id} FOR UPDATE`;
    await tx.$queryRaw`SELECT revision FROM effective_authorization_state WHERE id = 1 FOR UPDATE`;
  }
  return readPartnerDispatchAccountingCapability(tx, req.user!.id);
};

const recentSepidarChange = (tx: Prisma.TransactionClient, loadingId: string) =>
  tx.accountingAuditLog.findFirst({ where: {
    entityType: 'LogisticsLoading', entityId: loadingId, action: { in: sepidarReferenceAuditActions },
  }, select: { id: true, createdAt: true }, orderBy: sepidarReferenceAuditOrder });

const readSepidarInvoices = async (tx: Prisma.TransactionClient, loadingId: string) => presentSepidarInvoices(
  await tx.sepidarDispatchInvoice.findMany({ where: { loadingId }, select: sepidarInvoiceFields, orderBy: { number: 'asc' } }),
);

const sepidarInvoicePath = '/loadings/:loadingId/sepidar-reference';
const lockLoadingForSepidar = async (tx: Prisma.TransactionClient, loadingId: string) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'LOGISTICS_LOADING:' + loadingId}))`;
  await tx.$queryRaw`SELECT id FROM logistics_loadings WHERE id = ${loadingId} FOR UPDATE`;
};

router.get(sepidarInvoicePath, accountingDispatchEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const data = await prisma.$transaction(async tx => {
      const loadingId = req.params.loadingId;
      if (!await authorizeSepidarInvoices(tx, req, loadingId)) return null;
      await lockLoadingForSepidar(tx, loadingId);
      const loading = await tx.logisticsLoading.findUnique({ where: { id: loadingId }, select: { status: true } });
      if (loading?.status !== 'FINALIZED') return null;
      return { invoices: await readSepidarInvoices(tx, loadingId),
        expectedVersion: (await recentSepidarChange(tx, loadingId))?.id ?? null,
        totalRial: await readSepidarLoadingTotal(tx, loadingId) };
    });
    return data ? res.json({ success: true, data }) : res.sendStatus(404);
  } catch (error) { return dispatchError(res, error); }
});

router.post(sepidarInvoicePath, accountingDispatchEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  const invoices = parseSepidarInvoices(req.body?.invoices);
  if (!invoices) return res.status(400).json({ success: false, error: 'برای هر فاکتور سپیدار یک شماره یکتا و مبلغ معتبر به ریال وارد کنید.' });
  const expectedVersion = req.body?.expectedVersion ?? null;
  if (expectedVersion !== null && (typeof expectedVersion !== 'string' || !expectedVersion || expectedVersion.length > 64))
    return res.status(400).json({ success: false, error: 'نسخه فاکتورهای قبلی معتبر نیست.' });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (reason.length > 200) return res.status(400).json({ success: false, error: 'دلیل باید کوتاه باشد.' });
  try {
    const result = await prisma.$transaction(async tx => {
      const loadingId = req.params.loadingId;
      if (!await authorizeSepidarInvoices(tx, req, loadingId)) return 'missing' as const;
      await lockLoadingForSepidar(tx, loadingId);
      const loading = await tx.logisticsLoading.findUnique({ where: { id: loadingId }, select: { status: true } });
      if (!loading) return 'missing' as const;
      if (loading.status !== 'FINALIZED') return 'not-finalized' as const;
      const before = await readSepidarInvoices(tx, loadingId);
      const priorReference = await recentSepidarChange(tx, loadingId);
      if (expectedVersion !== (priorReference?.id ?? null)) return 'stale' as const;
      if (!before.length && !invoices.length) return 'empty' as const;
      const initial = !before.length && !priorReference;
      if (!initial && !reason) return 'reason-required' as const;
      const amountsByNumber = new Map(invoices.map(invoice => [invoice.number, invoice.amountRial]));
      const unchanged = before.length === invoices.length && before.every(entry => amountsByNumber.get(entry.number) === entry.amountRial);
      if (unchanged) return 'unchanged' as const;
      const totalRial = invoices.length ? await readSepidarLoadingTotal(tx, loadingId) : null;
      if (invoices.length && !sepidarInvoiceTotalsMatch(invoices, totalRial)) return 'amount' as const;
      await tx.sepidarDispatchInvoice.deleteMany({ where: { loadingId } });
      if (invoices.length) {
        await tx.sepidarDispatchInvoice.createMany({ data: invoices.map(invoice => ({ ...invoice, loadingId })) });
      }
      // The prior writer may have committed after this transaction started.
      const createdAt = new Date(Math.max(Date.now(), (priorReference?.createdAt.getTime() ?? 0) + 1));
      const auditEntry = await tx.accountingAuditLog.create({ data: {
        action: initial ? 'REGISTER_SEPIDAR_LOADING_REFERENCE' : 'CORRECT_SEPIDAR_LOADING_REFERENCE', actorId: req.user!.id,
        entityType: 'LogisticsLoading', entityId: loadingId, beforeState: { invoices: before },
        afterState: { invoices, totalRial }, note: initial ? null : reason, createdAt,
      }, select: sepidarReferenceAuditFields });
      return { initial, auditEntry };
    });
    if (result === 'missing') return res.sendStatus(404);
    if (result === 'not-finalized') return res.status(409).json({ success: false, error: 'بارگیری نهایی نشده است.' });
    if (result === 'stale') return res.status(409).json({ success: false, code: 'SEPIDAR_REFERENCE_STALE', error: 'فاکتورهای این بارگیری تغییر کرده‌اند. دوباره دریافت کنید.' });
    if (result === 'amount') return res.status(409).json({ success: false, code: 'SEPIDAR_AMOUNT_MISMATCH', error: 'جمع فاکتورها باید دقیقاً با جمع معتبر کل بارگیری برابر باشد.' });
    if (result === 'empty') return res.status(400).json({ success: false, error: 'حداقل یک فاکتور سپیدار وارد کنید.' });
    if (result === 'reason-required') return res.status(400).json({ success: false, code: 'SEPIDAR_REFERENCE_REASON_REQUIRED', error: 'دلیل اصلاح فاکتورهای سپیدار الزامی است.' });
    if (result === 'unchanged') return res.status(400).json({ success: false, error: 'فاکتورها تغییری نکرده‌اند.' });
    res.setHeader('X-Accounting-Commit-Acknowledged-Ms', Date.now().toString());
    return res.status(result.initial ? 201 : 200).json({ success: true, data: { invoices, auditEntry: result.auditEntry } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
      return res.status(409).json({ success: false, error: 'یکی از شماره‌ها برای بارگیری دیگری ثبت شده است.' });
    return dispatchError(res, error);
  }
});

router.post('/dispatch-candidates/:id/pickup-verification/:command', accountingDispatchEdit,
  requireNarrowFeatureAccess(FEATURES.ACCOUNTING_DISPATCH_CONFIRMATION_MANAGE, FEATURE_PERMISSIONS.EDIT), async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try {
    const command = req.params.command;
    if (command !== 'send' && command !== 'verify') return res.sendStatus(404);
    const actorId = req.user!.id;
    const result = await processPickupVerification(prisma, {
      waybillId: req.body?.waybillId, confirmation: createDispatchConfirmationService,
      candidateId: req.params.id, actorId, command: command === 'send' ? 'SEND' : 'VERIFY', code: req.body?.code,
      secret: process.env.DISPATCH_CONFIRMATION_OTP_SECRET || '',
      authorizePartnerCase: async (tx, caseId) => {
        const authority = createAuditedPartnerAuthorization(tx, { actorId, purpose: 'ACCOUNTING', channel: 'API' }, {
          correlationId: String(req.get('X-Correlation-Id') || randomUUID()), reason: 'تأیید پیامکی راننده متفرقه',
        });
        return (await authority.authorize('ACCOUNTING_WRITE', { kind: 'CASE', id: caseId })).ok &&
          await readPartnerDispatchAccountingCapability(tx, actorId);
      },
      sendSms: async (phoneNumber, code, dispatchNumber) =>
        (await smsService.sendDispatchConfirmationOtp({ phoneNumber, code, dispatchNumber })).success,
    });
    if (result.denied) return res.sendStatus(403);
    return res.json({ success: true, data: result });
  } catch (error) { return dispatchError(res, error); }
});

router.post('/dispatch-candidates/:id/decision', accountingDispatchEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try {
    const candidate = await prisma.accountingDispatchCandidate.findUnique({ where: { id: req.params.id },
      select: { allocationRevision: { select: { loadingId: true } } } });
    if (candidate && await hasOpenSellerDispatchDuty(prisma, candidate.allocationRevision.loadingId))
      return res.status(409).json({ success: false, error: 'ابتدا بارگیری را از صف فروشنده به حسابداری برگردانید.' });
    const data = await decideAccountingDispatchCandidate(prisma, {
      candidateId: req.params.id, action: req.body.action,
      reason: managerialLoadingReason(req.user!.role, req.body.reason, 'تصمیم درباره درخواست صدور اسناد بارگیری'),
      idempotencyKey: String(req.get('Idempotency-Key') || req.body.idempotencyKey || ''), actorId: req.user!.id,
      effectiveAuthority: { actorRole: req.user!.role, workspace: req.workspace, workspacePermission: req.workspacePermission,
        feature: FEATURES.ACCOUNTING_DISPATCH_CANDIDATES_MANAGE, featurePermission: req.featurePermission },
    });
    return res.json({ success: true, data });
  } catch (error) { return dispatchError(res, error); }
});

router.post('/dispatch-waybills/:id/void', accountingDispatchEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try {
    const { expectedInvoiceId } = req.body;
    if (expectedInvoiceId != null && (typeof expectedInvoiceId !== 'string' || !expectedInvoiceId.trim()))
      return res.status(400).json({ success: false, error: 'شناسه فاکتور معتبر نیست.' });
    const data = await voidAccountingDispatchWaybill(prisma, { waybillId: req.params.id,
      reason: managerialLoadingReason(req.user!.role, req.body.reason, 'ابطال سند بارگیری') || '', expectedInvoiceId,
      idempotencyKey: String(req.get('Idempotency-Key') || req.body.idempotencyKey || ''), actorId: req.user!.id,
      effectiveAuthority: { actorRole: req.user!.role, workspace: req.workspace, workspacePermission: req.workspacePermission,
        feature: FEATURES.ACCOUNTING_DISPATCH_CANDIDATES_MANAGE, featurePermission: req.featurePermission } });
    return res.json({ success: true, data });
  } catch (error) {
    if (error instanceof SalesInvoiceError) return res.status(error.status).json({ success: false, error: error.message });
    return dispatchError(res, error);
  }
});

router.post('/dispatch-waybills/:id/replace', accountingDispatchEdit, async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
  try {
    const data = await replaceAccountingDispatchWaybill(prisma, { waybillId: req.params.id,
      reason: managerialLoadingReason(req.user!.role, req.body.reason, 'جایگزینی بارنامه') || '',
      idempotencyKey: String(req.get('Idempotency-Key') || req.body.idempotencyKey || ''), actorId: req.user!.id,
      effectiveAuthority: { actorRole: req.user!.role, workspace: req.workspace, workspacePermission: req.workspacePermission,
        feature: FEATURES.ACCOUNTING_DISPATCH_CANDIDATES_MANAGE, featurePermission: req.featurePermission } });
    return res.json({ success: true, data });
  } catch (error) { return dispatchError(res, error); }
});

const handleValidation = (req: AuthRequest, res: Response) => {
  const errors = validationResult(req);
  if (errors.isEmpty()) return false;
  res.status(400).json({
    success: false,
    error: 'Validation failed',
    details: errors.array()
  });
  return true;
};

const resolveAccountingPdfUrl = (req: AuthRequest, pdfPath: string): string | null => {
  const fileName = path.basename(pdfPath);
  if (!fileName) return null;

  const host = req.get('host');
  const protocol = req.protocol || 'http';
  return `${protocol}://${host}/files/accounting-contracts/${encodeURIComponent(fileName)}`;
};

type SalesContractPdfVariant = ContractPrintVariant;

const salesContractPdfVariantFromQuery = (value: unknown): SalesContractPdfVariant => {
  if (value === 'accounting' || value === 'production' || value === 'workshop' || value === 'custom') return value;
  return 'original';
};

const salesContractPdfCacheKey = (variant: SalesContractPdfVariant): string => {
  if (variant === 'accounting') return 'accountingSalesPdfAccounting';
  if (variant === 'production') return 'accountingSalesPdfProduction';
  if (variant === 'workshop') return 'accountingSalesPdfWorkshop';
  if (variant === 'custom') return 'accountingSalesPdfCustom';
  return 'print';
};

const salesContractPdfDownloadName = (contract: any, variant: SalesContractPdfVariant): string => {
  const baseName = buildSalesContractPdfDownloadName(contract);
  if (variant === 'accounting') return baseName.replace(/\.pdf$/i, '_accounting.pdf');
  if (variant === 'production') return baseName.replace(/\.pdf$/i, '_production.pdf');
  if (variant === 'workshop') return baseName.replace(/\.pdf$/i, '_workshop.pdf');
  if (variant === 'custom') return baseName.replace(/\.pdf$/i, '_custom.pdf');
  return baseName;
};

const booleanFromQuery = (value: unknown): boolean | undefined => {
  if (value === undefined) return undefined;
  const normalized = String(value).toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return undefined;
};

const customPrintOptionsFromQuery = (query: any): ContractCustomPrintOptions => {
  const columns: ContractCustomPrintOptions['columns'] = {};
  (['index', 'code', 'description', 'category', 'length', 'width', 'measurement', 'count', 'rate', 'total'] as const).forEach((key) => {
    const value = booleanFromQuery(query[`column_${key}`]);
    if (value !== undefined) {
      columns[key] = value;
    }
  });

  const preset = ['accounting', 'workshop', 'detailed', 'summarized'].includes(String(query.preset))
    ? String(query.preset) as ContractCustomPrintOptions['preset']
    : undefined;

  return {
    preset,
    productRowsMode: query.productRowsMode === 'summarized' ? 'summarized' : 'detailed',
    showCustomerSection: booleanFromQuery(query.showCustomerSection),
    showProductsSection: booleanFromQuery(query.showProductsSection),
    showPrices: booleanFromQuery(query.showPrices),
    showExplanatoryRows: booleanFromQuery(query.showExplanatoryRows),
    showDeliverySection: booleanFromQuery(query.showDeliverySection),
    showPaymentSection: booleanFromQuery(query.showPaymentSection),
    showTotals: booleanFromQuery(query.showTotals),
    showNotes: booleanFromQuery(query.showNotes),
    columns
  };
};

export const markOriginalSalesContractPrinted = async (
  req: AuthRequest,
  contract: any,
  currentSignatures: any,
  pdfPath: string,
  fingerprint: string,
  generatedAt: string | null,
  database: typeof prisma = prisma
) => {
  const printedAt = new Date();
  const timestamp = generatedAt || printedAt.toISOString();
  await database.$transaction(async tx => {
    const current = await lockOrdinaryContract(tx, contract.id);
    if (current.commercialFlowVersion !== contract.commercialFlowVersion
      || current.commercialRevision !== contract.commercialRevision
      || (!isOrdinaryCommercialFlow(current)
        && current.updatedAt.getTime() !== new Date(contract.updatedAt).getTime())) return;
    await tx.salesContract.update({ where: { id: current.id }, data: {
      ...(!isOrdinaryCommercialFlow(current) && current.status === 'SIGNED' ? { status: 'PRINTED' as const } : {}),
      printedAt, signatures: { ...((current.signatures as any) || {}), print: {
        by: req.user!.id, at: timestamp, generatedAt: timestamp, pdfPath, fingerprint, variant: 'original',
        ...(isOrdinaryCommercialFlow(current) ? { revision: current.commercialRevision } : {}),
      } },
    } });
  });
};

const accountingReadFailure = (res: Response, error: unknown) => {
  if (error instanceof PartnerAccountingCommandError) return res.status(error.status).json({
    success: false, code: error.code, error: error.message, message: error.message, actionUrl: error.actionUrl,
  });
  const trackingId = `ACC-${Date.now().toString(36).toUpperCase()}`;
  reportAccountingRequestFailure(res, error, trackingId);
  return res.status(500).json({ success: false, trackingId,
    error: 'دریافت اطلاعات حسابداری موقتاً ممکن نیست؛ دوباره تلاش کنید و در صورت تکرار، کد پیگیری را به پشتیبانی بدهید.' });
};

export const getAccountingWorkspaceResponse = async (req: AuthRequest, res: Response) => {
  try {
    const workspace = await getAccountingWorkspace(req.query, { userId: req.user!.id });
    res.json({ success: true, data: workspace });
  } catch (error) {
    accountingReadFailure(res, error);
  }
};

router.get('/workspace', accountingView, getAccountingWorkspaceResponse);

export const createAccountingDashboardResponse = (
  loadDashboard: typeof getAccountingDashboard = getAccountingDashboard,
) => async (req: AuthRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const dashboard = await loadDashboard(req.query, req.query.range, undefined, { userId: req.user!.id },
      error => reportAccountingRequestFailure(res, error));
    res.json({ success: true, data: dashboard });
  } catch (error) {
    accountingReadFailure(res, error);
  }
};

router.get('/dashboard', accountingView, createAccountingDashboardResponse());

export const createAccountingDashboardChangeResponse = (
  check: typeof getAccountingDashboardChange = getAccountingDashboardChange,
) => async (req: AuthRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    res.json({ success: true, data: await check(req.query, { userId: req.user!.id }) });
  } catch (error) {
    accountingReadFailure(res, error);
  }
};

router.get('/dashboard/change', accountingView, createAccountingDashboardChangeResponse());

router.get('/dashboard/workspace', accountingView, async (req: AuthRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    res.json({ success: true, data: await getAccountingDashboardWorkspace(req.query, { userId: req.user!.id }) });
  } catch (error) {
    accountingReadFailure(res, error);
  }
});

export const createAccountingFinancialTrendResponse = (
  loadTrend: typeof getAccountingFinancialTrend = getAccountingFinancialTrend,
) => async (req: AuthRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const trend = await loadTrend(req.query.range, undefined, { userId: req.user!.id });
    res.json({ success: true, data: trend });
  } catch (error) {
    accountingReadFailure(res, error);
  }
};

router.get('/financial-trend', accountingView, createAccountingFinancialTrendResponse());

export const createAccountingContractsResponse = (
  loadContracts: typeof listAccountingContracts = listAccountingContracts,
  loadCapabilities: typeof getAccountingActionCapabilities = getAccountingActionCapabilities,
) => async (req: AuthRequest, res: Response) => {
  try {
    const [data, capabilities] = await Promise.all([
      loadContracts(req.query as any, { userId: req.user!.id }),
      loadCapabilities(req.user!.id, req.user!.role),
    ]);
    res.json({ success: true, data: {
      ...data,
      items: data.items.map((record: any) => projectAccountingActions(record, capabilities)),
    } });
  } catch (error) {
    accountingReadFailure(res, error);
  }
};

router.get('/contracts', accountingContractsView, createAccountingContractsResponse());

router.get('/contracts/:contractId', accountingContractsView, async (req: AuthRequest, res: Response) => {
  try {
    const [data, capabilities] = await Promise.all([
      getAccountingContractDetail(req.params.contractId),
      getAccountingActionCapabilities(req.user!.id, req.user!.role),
    ]);
    const contract = projectAccountingActions((data as any).contract, capabilities);
    const correction = data.correctionRequests.find(request =>
      request.id === data.replacementWorkflow?.correctionRequestId && request.requestIdempotencyKey);
    const verificationDuty = correction && data.replacementWorkflow?.canResolve
      ? await prisma.crossWorkspaceDuty.findFirst({
        where: {
          sourceType: 'SALES_CONTRACT_CORRECTION',
          sourceId: correction.id,
          sourceActionCode: 'ACCOUNTING_VERIFY_CONTRACT_CORRECTION',
          sourceVersion: correction.dutySourceVersion,
          status: 'OPEN',
        },
        select: { id: true, sourceVersion: true, envelopeVersion: true },
      })
      : null;
    const correctionVerification = verificationDuty && await canAccessSharedCrossWorkspaceDuty(prisma, {
      dutyId: verificationDuty.id,
      actorUserId: req.user!.id,
    }) ? { correctionRequestId: correction!.id, duty: verificationDuty } : null;
    res.json({ success: true, data: {
      ...(data as any),
      contract,
      correctionVerification,
      availableActions: contract.nextBestActions,
      financialEvidenceReviewCases: data.financialEvidenceReviewCases.map(reviewCase => ({
        ...reviewCase,
        canRetryReconciliation: reviewCase.canRetryReconciliation && capabilities.RECHECK_FINANCIAL_EVIDENCE_REVIEW,
      })),
    } });
  } catch (error: any) {
    console.error('Accounting contract detail error:', error);
    res.status(error.message === 'Contract not found' ? 404 : 500).json({
      success: false,
      error: error.message === 'Contract not found' ? 'Contract not found' : 'Server error'
    });
  }
});

router.post('/contracts/:contractId/customer-paper-signature',
  protect,
  requireWorkspaceAccess(WORKSPACES.ACCOUNTING, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.ACCOUNTING_CONTRACTS_VIEW, FEATURE_PERMISSIONS.VIEW),
  requireNarrowFeatureAccess(FEATURES.ACCOUNTING_ACTIONS_MANAGE, FEATURE_PERMISSIONS.EDIT),
  body('revision').isInt({ min: 1 }),
  async (req: AuthRequest, res: Response) => {
    if (!validationResult(req).isEmpty()) return res.status(400).json({ success: false, message: 'نسخه قرارداد معتبر نیست؛ صفحه را تازه‌سازی کنید.' });
    try {
      const contract = await prisma.$transaction(tx => markCustomerAcceptance(tx, {
        contractId: req.params.contractId, revision: Number(req.body.revision), actorId: req.user!.id, method: 'PAPER',
        note: 'حسابدار امضای مشتری روی نسخه کاغذی قرارداد را ثبت کرد.',
      }));
      return res.json({ success: true, data: contract, message: 'امضای کاغذی مشتری ثبت شد.' });
    } catch (error) {
      return res.status(409).json({ success: false, message: 'ثبت امضا انجام نشد؛ وضعیت و نسخه قرارداد را تازه‌سازی کنید.' });
    }
  });

router.get('/contracts/:contractId/lifecycle', accountingContractsView, async (req: AuthRequest, res: Response) => {
  try {
    const data = await getContractLifecyclePreview(req.params.contractId);
    res.json({ success: true, data });
  } catch (error: any) {
    res.status(error.message === 'Contract not found' ? 404 : 400).json({ success: false, error: error.message });
  }
});

router.get('/contract-lifecycle-requests', accountingView, async (req: AuthRequest, res: Response) => {
  try {
    const data = await listContractLifecycleRequests(req.query as any, { ordinaryOnly: true });
    res.json({ success: true, data });
  } catch (error: any) {
    res.status(400).json({ success: false, error: error.message });
  }
});

router.post(
  '/contracts/:contractId/lifecycle-requests',
  accountingEdit,
  [body('kind').isIn(Object.values(ContractLifecycleRequestKind)), body('reason').isString().isLength({ min: 3 })],
  async (req: AuthRequest, res: Response) => {
    if (handleValidation(req, res)) return;
    try {
      const data = await createContractLifecycleRequest({
        contractId: req.params.contractId,
        kind: req.body.kind,
        reason: req.body.reason,
        actorId: req.user!.id,
      });
      res.status(201).json({ success: true, data });
    } catch (error: any) {
      res.status(400).json({ success: false, error: error.message });
    }
  },
);

router.post(
  '/contracts/:contractId/lifecycle-actions',
  accountingEdit,
  [body('action').isIn(['DELETE', 'DEACTIVATE', 'REACTIVATE']), body('reason').isString().isLength({ min: 3 })],
  async (req: AuthRequest, res: Response) => {
    if (handleValidation(req, res)) return;
    const action = req.body.action as ContractLifecycleAction;
    if (!mayDirectlyPerformContractLifecycleAction(req.user!.role, action)) {
      res.status(403).json({ success: false, error: 'Direct lifecycle action is not permitted for this role' });
      return;
    }
    try {
      const data = await executeContractLifecycleAction({
        contractId: req.params.contractId,
        action,
        reason: req.body.reason,
        actorId: req.user!.id,
      });
      res.json({ success: true, data });
    } catch (error: any) {
      res.status(error instanceof ContractLifecycleBlockedError ? 409 : 400).json({
        success: false,
        error: error.message,
        blockers: error instanceof ContractLifecycleBlockedError ? error.blockers : undefined,
      });
    }
  },
);

router.post(
  '/contract-lifecycle-requests/:requestId/decision',
  accountingEdit,
  [body('decision').isIn(['APPROVE', 'REJECT']), body('reason').optional().isString().isLength({ min: 3 })],
  async (req: AuthRequest, res: Response) => {
    if (handleValidation(req, res)) return;
    const request = await prisma.contractLifecycleRequest.findUnique({ where: { id: req.params.requestId } });
    if (!request) {
      res.status(404).json({ success: false, error: 'Lifecycle request not found' });
      return;
    }
    const managerMayDecide = req.user!.role === 'MANAGER' && request.kind === ContractLifecycleRequestKind.DEACTIVATE;
    if (req.user!.role !== 'ADMIN' && !managerMayDecide) {
      res.status(403).json({ success: false, error: 'Admin approval is required for this lifecycle request' });
      return;
    }
    const linked = await prisma.salesContract.findUnique({ where: { id: request.contractId }, select: { partnerCaseId: true } });
    if (linked?.partnerCaseId && !await readPartnerInternalDocument(linked.partnerCaseId, req.user!.id)) {
      res.status(404).json({ success: false, error: 'Lifecycle request not found' }); return;
    }
    try {
      const data = await decideContractLifecycleRequest({
        requestId: request.id,
        decision: req.body.decision,
        reason: req.body.reason,
        actorId: req.user!.id,
      });
      res.json({ success: true, data: linked?.partnerCaseId ? { id: data.id, requestId: request.id, decision: req.body.decision } : data });
    } catch (error: any) {
      res.status(error instanceof ContractLifecycleBlockedError ? 409 : 400).json({
        success: false,
        error: error.message,
        blockers: error instanceof ContractLifecycleBlockedError ? error.blockers : undefined,
      });
    }
  },
);

// The Partner endpoint authorizes its Case and exposes only lifecycle metadata;
// customer retail projections remain outside ordinary Accounting routes.
async function partnerLifecycleContract(req: AuthRequest) {
  if (!await readPartnerInternalDocument(req.params.caseId, req.user!.id)) throw new Error('Contract not found');
  const root = await prisma.partnerSaleCase.findUnique({ where: { id: req.params.caseId }, select: { customerContractId: true } });
  if (!root?.customerContractId) throw new Error('Contract not found');
  return root.customerContractId;
}
router.get('/contracts/partner/:caseId/lifecycle', accountingContractsView, async (req: AuthRequest, res: Response) => {
  try {
    const preview = await getContractLifecyclePreview(await partnerLifecycleContract(req), true);
    res.json({ success: true, data: { ...preview, pendingRequests: preview.pendingRequests.map(({ id, kind, reason, status }) => ({ id, kind, reason, status })),
      permissions: { canDeactivate: mayDirectlyPerformContractLifecycleAction(req.user!.role, 'DEACTIVATE'),
        canReactivate: mayDirectlyPerformContractLifecycleAction(req.user!.role, 'REACTIVATE'), canDelete: mayDirectlyPerformContractLifecycleAction(req.user!.role, 'DELETE') } } });
  } catch (error: any) { res.status(error.message === 'Contract not found' ? 404 : 400).json({ success: false, error: error.message }); }
});
router.post('/contracts/partner/:caseId/lifecycle-requests', accountingEdit,
  [body('kind').isIn(Object.values(ContractLifecycleRequestKind)), body('reason').isString().isLength({ min: 3 })],
  async (req: AuthRequest, res: Response) => {
    if (handleValidation(req, res)) return;
    try {
      const request = await createContractLifecycleRequest({ contractId: await partnerLifecycleContract(req), kind: req.body.kind,
        reason: req.body.reason, actorId: req.user!.id, partnerLifecycle: true });
      res.status(201).json({ success: true, data: { id: request.id, kind: request.kind, status: request.status, reason: request.reason } });
    } catch (error: any) { res.status(400).json({ success: false, error: error.message }); }
  });
router.post('/contracts/partner/:caseId/lifecycle-actions', accountingEdit,
  [body('action').isIn(['DELETE', 'DEACTIVATE', 'REACTIVATE']), body('reason').isString().isLength({ min: 3 })],
  async (req: AuthRequest, res: Response) => {
    if (handleValidation(req, res)) return;
    if (!mayDirectlyPerformContractLifecycleAction(req.user!.role, req.body.action)) {
      res.status(403).json({ success: false, error: 'Direct lifecycle action is not permitted for this role' }); return;
    }
    try {
      const result = await executeContractLifecycleAction({ contractId: await partnerLifecycleContract(req), action: req.body.action,
        reason: req.body.reason, actorId: req.user!.id, partnerLifecycle: true });
      res.json({ success: true, data: { id: result.id, deleted: 'deleted' in result && result.deleted } });
    } catch (error: any) { res.status(error instanceof ContractLifecycleBlockedError ? 409 : 400).json({ success: false,
      error: error.message, blockers: error instanceof ContractLifecycleBlockedError ? error.blockers : undefined }); }
  });

router.get('/contracts/partner/:caseId/internal', accountingContractsView, async (req: AuthRequest, res: Response) => {
  try {
    const document = await readPartnerInternalDocument(req.params.caseId, req.user!.id);
    if (!document) return res.status(404).json({ success: false, error: 'سند داخلی در دسترس نیست.' });
    const access = await getEffectiveUserAccess(prisma, { userId: req.user!.id, userRole: req.user!.role });
    const canResolveFlag = ['edit', 'admin'].includes((req as WorkspaceRequest).workspacePermission || '')
      && access.features.some(feature => feature.workspace === WORKSPACES.ACCOUNTING
        && feature.feature === FEATURES.ACCOUNTING_ACTIONS_MANAGE
        && ['edit', 'admin'].includes(feature.permission));
    const capabilities = await getAccountingActionCapabilities(req.user!.id, req.user!.role);
    const writable = document.partnerContext.accountingWritable && (!document.commercial || document.commercial.status === 'FINAL');
    return res.json({ success: true, data: { ...document, actions: { canResolveFlag: canResolveFlag && writable,
      canVoidRecord: capabilities.START_ACCOUNTING_VOID_CASE,
      canDeleteDraft: capabilities.DELETE_DRAFT_ACCOUNTING_RECORD && Boolean(document.partnerContext.accountingDraftDeletionWritable),
      canCreateInvoice: capabilities.CREATE_INVOICE && (writable || 'canRegister' in document && document.canRegister), canFlag: capabilities.FLAG_CONTRACT && writable,
      canRequestCorrection: capabilities.CREATE_CORRECTION_REQUEST && ['COMMITTED', 'VOIDED'].includes(document.caseState || ''),
      canReviewInvoice: capabilities.APPROVE_FINANCIAL_INVOICE && writable,
      canCreateReceivable: capabilities.CREATE_RECEIVABLE && writable } } });
  } catch (error) {
    console.error('Partner internal document error:', error);
    return res.status(500).json({ success: false, error: 'نمایش سند داخلی انجام نشد.' });
  }
});

router.get('/contracts/partner/:caseId/internal-pdf', accountingContractsView, async (req: AuthRequest, res: Response) => {
  try {
    const document = await readPartnerInternalDocument(req.params.caseId, req.user!.id);
    if (!document) return res.status(404).json({ success: false, error: 'سند داخلی در دسترس نیست.' });
    const variant = ['original', 'accounting', 'production', 'workshop', 'custom'].includes(String(req.query.variant))
      ? String(req.query.variant) as ContractPrintVariant : 'accounting';
    if (['production', 'workshop'].includes(variant) && !await prisma.accountingFinancialRecord.findFirst({ where: {
      id: document.id, kind: 'INVOICE_CANDIDATE', status: { in: ['ISSUED', 'POSTED'] }, financiallyApprovedAt: { not: null },
    }, select: { id: true } })) {
      return res.status(409).json({ success: false, error: 'چاپ به رکورد مالی تأییدشده و معتبر نیاز دارد.' });
    }
    const printOptions = { variant, customPrint: variant === 'custom' ? customPrintOptionsFromQuery(req.query) : undefined };
    if (variant === 'production' || variant === 'workshop') {
      const bytes = await generatePdfBufferFromHtml({ htmlContent: renderPartnerInternalDocumentHtml(document, printOptions), displayHeaderFooter: false });
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="partner_${variant}.pdf"`);
      return res.send(bytes);
    }
    const pdfPath = await generatePdfFromHtml({ htmlContent: renderPartnerInternalDocumentHtml(document, printOptions),
      outputDir: ACCOUNTING_PDF_DIR, fileName: `partner_internal_${document.id}_${Date.now()}`,
      landscape: false, scale: 1, widthMm: 210, heightMm: 297, displayHeaderFooter: false,
      margin: { top: '5mm', right: '5mm', bottom: '5mm', left: '5mm' } });
    if (String(req.query.download || 'false').toLowerCase() === 'true') {
      return res.download(pdfPath, `partner_internal_${document.partnerContext.internalRecordNumber}.pdf`);
    }
    const url = resolveAccountingPdfUrl(req, pdfPath);
    if (!url) return res.status(500).json({ success: false, error: 'PDF در دسترس نیست.' });
    return res.json({ success: true, data: { url, generatedAt: new Date().toISOString(), fromCache: false } });
  } catch (error) {
    console.error('Partner internal PDF error:', error);
    return res.status(500).json({ success: false, error: 'ساخت سند داخلی انجام نشد.' });
  }
});

router.post('/contracts/partner/:caseId/edit-permission', protect,
  requireWorkspaceAccess(WORKSPACES.ACCOUNTING, WORKSPACE_PERMISSIONS.EDIT),
  requireAnyNarrowFeatureAccess([FEATURES.ACCOUNTING_CORRECTIONS_MANAGE, FEATURES.ACCOUNTING_CORRECTIONS_APPROVE], FEATURE_PERMISSIONS.EDIT),
  [body('reason').isString().trim().isLength({ min: 3 })], async (req: AuthRequest, res: Response) => {
    if (!validationResult(req).isEmpty()) return res.status(400).json({ success: false, message: 'دلیل بازکردن ویرایش را وارد کنید.' });
    const requestKey = String(req.get('X-Idempotency-Key') || '');
    if (!/^[0-9a-f-]{36}$/i.test(requestKey)) return res.status(400).json({ success: false, message: 'شناسه درخواست معتبر نیست.' });
    try {
      const permission = await prisma.$transaction(async tx => {
        await lockPartnerOperationsControl(tx);
        await tx.$queryRaw`SELECT id FROM partner_sale_cases WHERE id = ${req.params.caseId} FOR UPDATE`;
        const allowed = await createAuditedPartnerAuthorization(tx, { actorId: req.user!.id, purpose: 'ACCOUNTING', channel: 'API' },
          { correlationId: randomUUID(), reason: req.body.reason }).authorize('ACCOUNTING_WRITE', { kind: 'CASE', id: req.params.caseId });
        if (!allowed.ok) throw new Error('PARTNER_CONTRACT_NOT_AVAILABLE');
        const { hasSharedOperationAuthority } = await import('../services/partnerSales/authorization/sharedOperationAuthority');
        if (!await hasSharedOperationAuthority(tx, req.user!.id, 'accounting', FEATURES.ACCOUNTING_CORRECTIONS_MANAGE) &&
            !await hasSharedOperationAuthority(tx, req.user!.id, 'accounting', FEATURES.ACCOUNTING_CORRECTIONS_APPROVE)) {
          throw new Error('PARTNER_CONTRACT_NOT_AVAILABLE');
        }
        const root = await tx.partnerSaleCase.findUnique({ where: { id: req.params.caseId } });
        if (!root?.customerContractId) throw new Error('PARTNER_CONTRACT_NOT_AVAILABLE');
        const { openPartnerCommercialEditPermission } = await import('../services/crossWorkspaceDutyAdapters/salesContractCorrectionDutyAdapter');
        return openPartnerCommercialEditPermission(tx, { contractId: root.customerContractId, actorUserId: req.user!.id,
          reason: String(req.body.reason).trim(), requestKey, now: new Date() });
      });
      return res.json({ success: true, data: permission });
    } catch { return res.status(409).json({ success: false, message: 'مجوز ویرایش باز نشد؛ دسترسی و وضعیت قرارداد را بررسی کنید.' }); }
  });

router.post('/contracts/partner/:caseId/correction-requests', protect,
  requireWorkspaceAccess(WORKSPACES.ACCOUNTING, WORKSPACE_PERMISSIONS.EDIT),
  requireAnyNarrowFeatureAccess([FEATURES.ACCOUNTING_CORRECTIONS_CREATE,
    FEATURES.ACCOUNTING_CORRECTIONS_MANAGE], FEATURE_PERMISSIONS.EDIT),
  [body('reason').isString().trim().isLength({ min: 3 }),
    body('category').optional().isIn(['CUSTOMER_IDENTITY', 'AMOUNT_PRICING', 'PAYMENT_PLAN',
      'DELIVERY_SCHEDULE', 'TAX_INFO', 'DOCUMENT_SIGNATURE', 'OTHER']),
    body('priority').optional().isIn(['LOW', 'MEDIUM', 'HIGH', 'URGENT'])],
  async (req: AuthRequest, res: Response) => createAccountingCorrectionRequestHandler()(req, res));

router.post('/contracts/partner/:caseId/flags', accountingEdit,
  [body('note').isString().trim().isLength({ min: 3 }),
    body('category').optional().isIn(['CUSTOMER_IDENTITY', 'AMOUNT_PRICING', 'PAYMENT_PLAN',
      'DELIVERY_SCHEDULE', 'TAX_INFO', 'DOCUMENT_SIGNATURE', 'OTHER']),
    body('severity').optional().isIn(['LOW', 'MEDIUM', 'HIGH', 'BLOCKER'])],
  async (req: AuthRequest, res: Response) => {
    if (!validationResult(req).isEmpty()) return res.status(400).json({ success: false,
      message: 'متن پرچم را بررسی کنید.' });
    try {
      const data = await withPartnerInternalAccountingTarget(req.params.caseId, req.user!.id,
        async (database, target) => {
          const flag = await database.accountingContractFlag.create({ data: {
            contractId: target.customerContractId,
            sourceFinancialRecordId: target.invoiceRecordId,
            category: req.body.category || 'OTHER', severity: req.body.severity || 'MEDIUM',
            title: String(req.body.title || 'نیازمند بررسی حسابداری'),
            note: String(req.body.note), createdBy: req.user!.id,
          } });
          await database.accountingAuditLog.create({ data: {
            action: 'FLAG_PARTNER_INTERNAL_RECORD', actorId: req.user!.id,
            recordId: target.invoiceRecordId, entityType: 'AccountingContractFlag',
            entityId: flag.id, afterState: { id: flag.id, category: flag.category,
              severity: flag.severity, note: flag.note }, note: flag.note,
          } });
          return { id: flag.id };
        });
      if (!data) return res.status(404).json({ success: false, message: 'این سند داخلی در دسترس شما نیست.' });
      return res.status(201).json({ success: true, data });
    } catch (error) {
      console.error('Partner accounting flag failed:', error);
      return res.status(409).json({ success: false,
        message: 'پرچم ثبت نشد. وضعیت پرونده را تازه‌سازی و دوباره بررسی کنید.' });
    }
  });

router.post('/contracts/partner/:caseId/flags/:flagId/resolve', accountingEdit,
  [body('reason').isString().trim().isLength({ min: 3 })],
  async (req: AuthRequest, res: Response) => {
    if (!validationResult(req).isEmpty()) return res.status(400).json({ success: false,
      message: 'دلیل رفع پرچم را وارد کنید.' });
    try {
      const data = await withPartnerInternalAccountingTarget(req.params.caseId, req.user!.id,
        async (database, target) => {
          const flag = await database.accountingContractFlag.findUnique({ where: { id: req.params.flagId } });
          if (!flag || flag.sourceFinancialRecordId !== target.invoiceRecordId ||
            flag.contractId !== target.customerContractId || flag.status !== 'OPEN') return null;
          const changed = await database.accountingContractFlag.updateMany({ where: { id: flag.id,
            status: 'OPEN', sourceFinancialRecordId: target.invoiceRecordId }, data: {
            status: 'RESOLVED', resolvedBy: req.user!.id, resolvedAt: new Date(),
            resolutionNote: String(req.body.reason).trim(),
          } });
          if (changed.count !== 1) return null;
          await database.accountingAuditLog.create({ data: {
            action: 'RESOLVE_PARTNER_INTERNAL_FLAG', actorId: req.user!.id,
            recordId: target.invoiceRecordId, entityType: 'AccountingContractFlag', entityId: flag.id,
            beforeState: { status: flag.status }, afterState: { status: 'RESOLVED',
              resolutionNote: String(req.body.reason).trim() }, note: String(req.body.reason).trim(),
          } });
          return { id: flag.id };
        });
      if (!data) return res.status(404).json({ success: false, message: 'این پرچم در دسترس نیست یا قبلاً رفع شده است.' });
      return res.json({ success: true, data });
    } catch (error) {
      console.error('Partner internal flag resolution failed:', error);
      return res.status(409).json({ success: false,
        message: 'رفع پرچم ثبت نشد. وضعیت سند را تازه‌سازی و دوباره بررسی کنید.' });
    }
  });

router.get('/contracts/:contractId/pdf', accountingContractsView, async (req: AuthRequest, res: Response) => {
  try {
    const data = await getAccountingContractDetail(req.params.contractId);
    const html = renderAccountingContractHtml(data);
    const contractNumber = data.contract?.contractNumber || req.params.contractId;
    const timestamp = Date.now();
    const pdfPath = await generatePdfFromHtml({
      htmlContent: html,
      outputDir: ACCOUNTING_PDF_DIR,
      fileName: `accounting_contract_${contractNumber}_${timestamp}`,
      landscape: true,
      scale: 0.94,
      widthMm: 297,
      heightMm: 210,
      margin: { top: '6mm', right: '6mm', bottom: '6mm', left: '6mm' }
    });
    const url = resolveAccountingPdfUrl(req, pdfPath);
    const shouldDownload = String(req.query.download || 'false').toLowerCase() === 'true';

    if (shouldDownload) {
      res.download(pdfPath, `accounting_contract_${contractNumber}.pdf`);
      return;
    }

    if (!url) {
      res.status(500).json({ success: false, error: 'Failed to build PDF url' });
      return;
    }

    res.json({
      success: true,
      data: {
        url,
        generatedAt: new Date().toISOString(),
        fromCache: false
      }
    });
  } catch (error: any) {
    console.error('Accounting contract PDF error:', error);
    res.status(error.message === 'Contract not found' ? 404 : 500).json({
      success: false,
      error: error.message === 'Contract not found' ? 'Contract not found' : 'Server error'
    });
  }
});

router.get('/contracts/:contractId/sales-pdf', accountingContractsView, async (req: AuthRequest, res: Response) => {
  try {
    const contract = await prisma.salesContract.findUnique({
      where: { id: req.params.contractId },
      include: salesContractPrintableInclude
    });

    if (!contract) {
      res.status(404).json({ success: false, error: 'Contract not found' });
      return;
    }

    const variant = salesContractPdfVariantFromQuery(req.query.variant);
    if (['production', 'workshop'].includes(variant) && !await prisma.accountingFinancialRecord.findFirst({ where: {
      contractId: contract.id, kind: 'INVOICE_CANDIDATE', status: { in: ['ISSUED', 'POSTED'] }, financiallyApprovedAt: { not: null },
    }, select: { id: true } })) {
      return res.status(409).json({ success: false, error: 'چاپ به رکورد مالی تأییدشده و معتبر نیاز دارد.' });
    }
    const cacheKey = salesContractPdfCacheKey(variant);
    if (variant === 'production' || variant === 'workshop') {
      // These gated internal outputs have no public static-file copy or lifecycle/cache mutation.
      const bytes = await generatePdfBufferFromHtml({ htmlContent: renderContractHtml(contract, { variant }), displayHeaderFooter: false });
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="sales_contract_${variant}.pdf"`);
      return res.send(bytes);
    }
    const customPrintOptions = variant === 'custom' ? customPrintOptionsFromQuery(req.query) : undefined;
    const fresh = variant !== 'original' || String(req.query.fresh || 'false').toLowerCase() === 'true';
    const shouldDownload = String(req.query.download || 'false').toLowerCase() === 'true';
    const currentSignatures = (contract.signatures as any) || {};
    const printableContract = variant === 'original' && contract.status === 'SIGNED' && !isOrdinaryCommercialFlow(contract)
      ? { ...contract, status: 'PRINTED' }
      : contract;
    const pdfFingerprint = buildSalesContractPdfFingerprint(printableContract, variant, customPrintOptions);
    const cachedPdfCandidates = variant === 'original'
      ? [
          {
            pdfPath: currentSignatures?.print?.pdfPath as string | undefined,
            generatedAt: currentSignatures?.print?.generatedAt || currentSignatures?.print?.at || null,
            fingerprint: currentSignatures?.print?.fingerprint
          },
          {
            pdfPath: currentSignatures?.accountingSalesPdf?.pdfPath as string | undefined,
            generatedAt: currentSignatures?.accountingSalesPdf?.generatedAt ||
              currentSignatures?.accountingSalesPdf?.at ||
              null,
            fingerprint: currentSignatures?.accountingSalesPdf?.fingerprint
          }
        ]
      : [
          {
            pdfPath: currentSignatures?.[cacheKey]?.pdfPath as string | undefined,
            generatedAt: currentSignatures?.[cacheKey]?.generatedAt ||
              currentSignatures?.[cacheKey]?.at ||
              null,
            fingerprint: currentSignatures?.[cacheKey]?.fingerprint
          }
        ];
    const cachedPdf = fresh
      ? null
      : cachedPdfCandidates.find((candidate) =>
          candidate.pdfPath &&
          isSalesContractPdfCacheFresh(printableContract, candidate.fingerprint, pdfFingerprint) &&
          ensureStoredSalesContractPdfExists(candidate.pdfPath)
        );

    if (cachedPdf?.pdfPath) {
      if (variant === 'original') {
        await markOriginalSalesContractPrinted(req, contract, currentSignatures, cachedPdf.pdfPath, pdfFingerprint, cachedPdf.generatedAt);
      }

      if (shouldDownload) {
        res.download(
          resolveStoredSalesContractPdfPath(cachedPdf.pdfPath),
          salesContractPdfDownloadName(contract, variant)
        );
        return;
      }

      const cachedUrl = resolveSalesContractPdfUrl(req, cachedPdf.pdfPath);
      if (cachedUrl) {
        res.json({
          success: true,
          data: {
            url: cachedUrl,
            generatedAt: cachedPdf.generatedAt,
            fromCache: true,
            variant
          }
        });
        return;
      }
    }

    const pdfPath = await generateSalesContractPdf(printableContract, variant, customPrintOptions);
    const generatedAt = new Date().toISOString();

    if (variant === 'original') {
      await markOriginalSalesContractPrinted(req, contract, currentSignatures, pdfPath, pdfFingerprint, generatedAt);
    } else if (variant !== 'custom') {
      await prisma.salesContract.update({
        where: { id: contract.id },
        data: {
          signatures: {
            ...currentSignatures,
            [cacheKey]: {
              by: req.user!.id,
              at: generatedAt,
              generatedAt,
              pdfPath,
              fingerprint: pdfFingerprint,
              variant
            }
          }
        }
      });
    }

    if (shouldDownload) {
      res.download(
        resolveStoredSalesContractPdfPath(pdfPath),
        salesContractPdfDownloadName(contract, variant)
      );
      return;
    }

    const url = resolveSalesContractPdfUrl(req, pdfPath);
    if (!url) {
      res.status(500).json({ success: false, error: 'Failed to build PDF url' });
      return;
    }

    res.json({
      success: true,
      data: {
        url,
        generatedAt,
        fromCache: false,
        variant
      }
    });
  } catch (error) {
    console.error('Accounting sales contract PDF error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

router.get('/financial-records', accountingFinancialRecordsView, async (req: AuthRequest, res: Response) => {
  try {
    const data = await listFinancialRecords(req.query, { userId: req.user!.id });
    const capabilities = req.query.recordId
      ? await getAccountingActionCapabilities(req.user!.id, req.user!.role)
      : null;
    res.json({ success: true, data: {
      ...data,
      ...(capabilities ? { actionAvailability: {
        approve: capabilities.APPROVE_FINANCIAL_INVOICE,
      } } : {}),
    } });
  } catch (error) {
    console.error('Accounting records error:', error);
    accountingReadFailure(res, error);
  }
});

router.get('/receivables', accountingReceivablesView, async (req: AuthRequest, res: Response) => {
  try {
    const data = await listReceivables(req.query, { userId: req.user!.id });
    res.json({ success: true, data });
  } catch (error) {
    console.error('Accounting receivables error:', error);
    accountingReadFailure(res, error);
  }
});

router.get('/payments', accountingPaymentsView, async (req: AuthRequest, res: Response) => {
  try {
    const data = await listPaymentStatuses(req.query, { userId: req.user!.id });
    res.json({ success: true, data });
  } catch (error) {
    console.error('Accounting payments error:', error);
    accountingReadFailure(res, error);
  }
});

router.get('/tax', accountingTaxView, async (req: AuthRequest, res: Response) => {
  try {
    const data = await listTaxRecords(req.query, { userId: req.user!.id });
    res.json({ success: true, data });
  } catch (error) {
    console.error('Accounting tax error:', error);
    accountingReadFailure(res, error);
  }
});

router.get('/correction-requests', accountingCorrectionsView, async (req: AuthRequest, res: Response) => {
  try {
    const [data, capabilities] = await Promise.all([
      listCorrectionRequests(req.query, { userId: req.user!.id }),
      getAccountingActionCapabilities(req.user!.id, req.user!.role),
    ]);
    res.json({ success: true, data: { ...data, actionAvailability: {
      approve: { visible: capabilities.APPROVE_CORRECTION_FOR_SALES_EDIT, enabled: capabilities.APPROVE_CORRECTION_FOR_SALES_EDIT, reason: capabilities.APPROVE_CORRECTION_FOR_SALES_EDIT ? null : 'مجوز تصمیم‌گیری اصلاح فعال نیست.' },
      verify: { visible: capabilities.RESOLVE_CORRECTION, enabled: capabilities.RESOLVE_CORRECTION, reason: capabilities.RESOLVE_CORRECTION ? null : 'مجوز راستی‌آزمایی اصلاح فعال نیست.' },
    } } });
  } catch (error) {
    console.error('Accounting correction requests error:', error);
    accountingReadFailure(res, error);
  }
});

const correctionRequestFailure = (message: string) => ({
  DUTY_REASON_REQUIRED: { status: 400, message: 'متن درخواست اصلاح باید حداقل سه نویسه داشته باشد.' },
  DUTY_IDEMPOTENCY_KEY_REQUIRED: { status: 400, message: 'ثبت امن درخواست آماده نشد؛ صفحه را تازه‌سازی و دوباره تلاش کنید.' },
  DUTY_IDEMPOTENCY_CONFLICT: { status: 409, message: 'این شناسه ثبت قبلاً برای درخواست دیگری استفاده شده است؛ صفحه را تازه‌سازی کنید.' },
  DUTY_ACTIVE_CHAIN_CONFLICT: { status: 409, message: 'برای این قرارداد یک زنجیره اصلاح فعال وجود دارد؛ ابتدا همان درخواست را تکمیل کنید.' },
  PARTNER_CORRECTION_REQUIRES_FINANCIAL_VOID: { status: 409, message: 'پیش از بازکردن اصلاحیه قرارداد همکار، ابتدا رکورد مالی فعال را باطل کنید.' },
  CONTRACT_NOT_FOUND: { status: 404, message: 'قرارداد موردنظر پیدا نشد.' },
  CONTRACT_INACTIVE: { status: 409, message: 'قرارداد غیرفعال است؛ ابتدا آن را از مسیر رسمی فعال‌سازی مجدد بازگردانید.' },
  RESPONSIBLE_SELLER_REQUIRED: { status: 409, message: 'فروشنده مسئول قرارداد مشخص نیست؛ مدیر فروش باید ابتدا مسئول قرارداد را تعیین کند.' },
}[message]);

export const createAccountingCorrectionRequestHandler = (
  requestCorrection: typeof requestAccountingSalesContractCorrection = requestAccountingSalesContractCorrection,
  resolvePartnerContract: (caseId: string) => Promise<string | null> = async caseId => {
    const root = await prisma.partnerSaleCase.findUnique({ where: { id: caseId }, select: { customerContractId: true } });
    return root?.customerContractId ?? null;
  },
) => async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, message: 'اطلاعات درخواست اصلاح کامل یا معتبر نیست.' });
  }
  try {
    const contractId = req.params.caseId ? await resolvePartnerContract(req.params.caseId) : req.params.contractId;
    if (!contractId) throw new Error('CONTRACT_NOT_FOUND');
    const data = await requestCorrection(prisma, {
      contractId,
      actorUserId: req.user!.id,
      category: req.body.category || 'OTHER',
      priority: req.body.priority || 'MEDIUM',
      reason: String(req.body.reason || ''),
      idempotencyKey: String(req.get('X-Idempotency-Key') || req.get('Idempotency-Key') || req.body.idempotencyKey || ''),
    });
    return res.status(data.replayed ? 200 : 201).json({ success: true, data });
  } catch (error) {
    const internalMessage = error instanceof Error ? error.message : 'UNKNOWN';
    const known = correctionRequestFailure(internalMessage);
    if (known) return res.status(known.status).json({ success: false, message: known.message });
    const trackingId = `CORR-${Date.now().toString(36).toUpperCase()}`;
    console.error('Accounting-originated correction request failed:', { trackingId, error });
    return res.status(500).json({
      success: false,
      message: `ثبت درخواست اصلاح انجام نشد. کد پیگیری ${trackingId} را به پشتیبانی اعلام کنید.`,
      trackingId,
    });
  }
};

router.post(
  '/contracts/:contractId/correction-requests',
  protect,
  requireWorkspaceAccess(WORKSPACES.ACCOUNTING, WORKSPACE_PERMISSIONS.EDIT),
  requireAnyNarrowFeatureAccess([
    FEATURES.ACCOUNTING_CORRECTIONS_CREATE,
    FEATURES.ACCOUNTING_CORRECTIONS_MANAGE,
  ], FEATURE_PERMISSIONS.EDIT),
  [
    body('reason').isString().trim().isLength({ min: 3 }),
    body('category').optional().isIn([
      'CUSTOMER_IDENTITY', 'AMOUNT_PRICING', 'PAYMENT_PLAN', 'DELIVERY_SCHEDULE',
      'TAX_INFO', 'DOCUMENT_SIGNATURE', 'OTHER',
    ]),
    body('priority').optional().isIn(['LOW', 'MEDIUM', 'HIGH', 'URGENT']),
  ],
  createAccountingCorrectionRequestHandler(),
);

router.get('/audit/dispatch-documents/recovery', accountingRecoveryEvidenceView, async (req: AuthRequest, res: Response) => {
  try {
    const data = await listDispatchDocumentRecoveryAudit(prisma, req.query as Record<string, string>);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Dispatch document recovery audit error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

router.get('/audit', accountingAuditView, async (req: AuthRequest, res: Response) => {
  try {
    const data = await listAuditLogs(req.query, { userId: req.user!.id });
    res.json({ success: true, data });
  } catch (error) {
    console.error('Accounting audit error:', error);
    accountingReadFailure(res, error);
  }
});

router.get('/performance', accountingView, async (req: AuthRequest, res: Response) => {
  try {
    const data = await getAccountantPerformanceReport(req.query, { userId: req.user!.id });
    res.json({ success: true, data });
  } catch (error) {
    console.error('Accounting performance error:', error);
    accountingReadFailure(res, error);
  }
});

router.get('/settings', accountingView, async (req: AuthRequest, res: Response) => {
  try {
    const data = await getAccountingSettings();
    const editAccess = await resolveNarrowFeatureAccess(prisma, {
      userId: req.user!.id,
      role: req.user!.role,
      workspace: WORKSPACES.ACCOUNTING,
      feature: FEATURES.ACCOUNTING_ACTIONS_MANAGE,
      requiredPermission: FEATURE_PERMISSIONS.EDIT,
    });
    res.json({ success: true, data: {
      ...data,
      actionAvailability: {
        edit: {
          visible: editAccess.allowed,
          enabled: editAccess.allowed,
          reason: editAccess.allowed ? null : 'ویرایش تنظیمات به مجوز اقدام‌های حسابداری نیاز دارد.',
        },
      },
    } });
  } catch (error) {
    console.error('Accounting settings error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

router.put(
  '/settings',
  accountingEdit,
  [
    body('defaultVatRate').optional().isNumeric(),
    body('defaultInvoiceDueDays').optional().isInt({ min: 0 }),
    body('nextInvoiceSequence').optional().isInt({ min: 1 })
  ],
  async (req: AuthRequest, res: Response) => {
    if (handleValidation(req, res)) return;

    try {
      const data = await updateAccountingSettings(req.body, {
        userId: req.user!.id,
        role: req.user!.role
      });
      res.json({ success: true, data });
    } catch (error) {
      console.error('Update accounting settings error:', error);
      res.status(500).json({ success: false, error: 'Server error' });
    }
  }
);

export const createAccountingActionHandler = (
  executeAction: typeof executeAccountingAction = executeAccountingAction,
) => async (req: WorkspaceRequest & FeatureRequest, res: Response) => {
    if (handleValidation(req, res)) return;

  try {
      if (req.body.kind === 'REQUEST_CORRECTION') {
        console.warn('Rejected retired Accounting correction command.', {
          code: 'DUTY_LEGACY_ACCOUNTING_CORRECTION_WRITER_RETIRED',
          actorId: req.user!.id,
        });
        return res.status(410).json({
          success: false,
          message: 'درخواست اصلاح را از دکمه «درخواست اصلاح» در پرونده حسابداری قرارداد دوباره ثبت کنید.',
        });
      }
      const requiresManagerReview = managerReviewActions.has(req.body.kind);
      if (requiresManagerReview && !canManageAccountingReview(req.user!.role, req.workspacePermission)) {
        return res.status(403).json({
          success: false,
          error: 'برای انجام این بررسی، دسترسی مدیر فضای حسابداری لازم است.'
        });
      }

      const result = await executeAction({
        ...req.body,
        ...readAccountingActionIdentities(req),
      }, {
        userId: req.user!.id,
        role: req.user!.role,
        effectiveAuthority: { actorRole: req.user!.role, workspace: req.workspace, workspacePermission: req.workspacePermission,
          feature: featuresForAccountingAction(req.body)[0] || FEATURES.ACCOUNTING_ACTIONS_MANAGE,
          featurePermission: req.featurePermission },
      }, async (tx, notification) => {
        const correctionRequired = notification.kind === 'APPROVE_CORRECTION_FOR_SALES_EDIT';
        await publishNotificationEvent(tx, {
          type: correctionRequired ? 'ACCOUNTING_CORRECTION_REQUIRED' : 'ACCOUNTING_RECORD_SUBMITTED',
          deduplicationKey: correctionRequired
            ? `accounting-correction-required:${notification.contractId}:${notification.recordIdentity}`
            : `accounting-record:${notification.kind}:${notification.contractId}:${notification.recordIdentity}`,
          recipientIds: notification.recipientIds,
          actorId: req.user!.id,
          workspace: WORKSPACES.SALES,
          feature: correctionRequired ? FEATURES.SALES_CONTRACTS_EDIT : FEATURES.SALES_CONTRACTS_VIEW,
          resourceType: 'sales-contract',
          resourceId: notification.contractId,
          referenceId: notification.contractNumber,
          actionUrl: correctionRequired
            ? `/dashboard/sales/contracts/${notification.contractId}/edit`
            : `/dashboard/sales/contracts/${notification.contractId}`,
          payload: correctionRequired
            ? { contractNumber: notification.contractNumber }
            : { contractNumber: notification.contractNumber, actorName: req.user!.username },
        });
      });
      res.json({ success: true, data: result });
    } catch (error: any) {
      console.error('Accounting action error:', error);
      if (error instanceof PartnerAccountingCommandError) return res.status(error.status).json({
        success: false, code: error.code, error: error.message, message: error.message, actionUrl: error.actionUrl,
      });
      if (error instanceof PartnerAccountingTechnicalError) {
        const trackingId = `ACC-${Date.now().toString(36).toUpperCase()}`;
        console.error('Partner Accounting technical failure:', { trackingId, diagnostic: error.diagnostic });
        return res.status(500).json({ success: false, error: error.message, trackingId });
      }
      if (error instanceof AccountingVoidBlockedError) return res.status(error.status).json({
        success: false,
        code: 'ACCOUNTING_VOID_BLOCKED',
        message: error.message,
        workflow: error.workflow,
        actionUrl: error.actionUrl,
      });
      if (error instanceof ShipmentReturnConflictError) {
        return res.status(409).json({ success: false, message: error.message });
      }
      if (error instanceof OrdinaryAccountingCommercialError) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      if (error instanceof FinancialEvidenceConflictError && (req.body.invoiceId || req.body.recordId)) {
        const reviewCase = await recordFinancialEvidenceReviewCase({
          invoiceId: req.body.invoiceId || req.body.recordId,
          actorId: req.user!.id,
          conflict: error,
        });
        return res.status(409).json({
          success: false,
          code: error.code,
          error: reviewCase
            ? `تأیید مالی متوقف شد. ${error.userMessageFa} پرونده بررسی ایجاد شد.`
            : error.message,
          reviewCase,
          actionUrl: reviewCase?.actionUrl,
        });
      }
      const trackingId = `ACC-${Date.now().toString(36).toUpperCase()}`;
      const databaseFailure = databaseWriteFailure(error);
      const status = error.message === 'DUTY_LEGACY_ACCOUNTING_CORRECTION_WRITER_RETIRED' ? 410
        : databaseFailure ? 503 : 400;
      reportWriteRequestFailure(res, error);
      reportAccountingRequestFailure(res, error, trackingId, status);
      console.error('Accounting action rejected:', databaseFailure ? { trackingId, code: databaseFailure } : { trackingId, error });
      res.status(status).json({
        success: false,
        message: error.message === 'DUTY_LEGACY_ACCOUNTING_CORRECTION_WRITER_RETIRED'
          ? 'این عملیات از مسیر جدید درخواست اصلاح حسابداری انجام می‌شود.'
          : `اقدام حسابداری انجام نشد. کد پیگیری ${trackingId} را به پشتیبانی اعلام کنید.`,
        trackingId,
      });
    }
  };

const authorizeAccountingAction = async (req: WorkspaceRequest & FeatureRequest, res: Response, next: express.NextFunction) => {
  if (req.body.kind === 'REQUEST_CORRECTION') return next();
  const features = featuresForAccountingAction(req.body);
  if (features.length === 0) return res.status(400).json({
    success: false,
    message: 'اقدام درخواست‌شده در سامانه حسابداری تعریف نشده است. پشتیبان سامانه باید مسیر اقدام را بررسی کند.',
  });
  const decisions = await Promise.all(features.map((feature) => resolveNarrowFeatureAccess(prisma, {
    userId: req.user!.id,
    role: req.user!.role,
    workspace: WORKSPACES.ACCOUNTING,
    feature,
    requiredPermission: FEATURE_PERMISSIONS.EDIT,
  })));
  const grantedIndex = decisions.findIndex(({ allowed }) => allowed);
  if (grantedIndex < 0) return res.status(403).json({
    success: false,
    message: 'این اقدام متوقف شد چون مجوز اقدام حسابداری فعال نیست. مدیر حسابداری باید مجوز مرتبط را بررسی کند.',
  });
  req.featurePermission = decisions[grantedIndex].permissionLevel!;
  return next();
};

router.post(
  '/actions',
  protect,
  requireWorkspaceAccess(WORKSPACES.ACCOUNTING, WORKSPACE_PERMISSIONS.EDIT),
  authorizeAccountingAction,
  [
    body('kind').isString().notEmpty(),
    body('contractId').optional().isString(),
    body('recordId').optional().isString(),
    body('invoiceId').optional().isString(),
    body('receivableId').optional().isString(),
    body('paymentEventId').optional().isString(),
    body('correctionRequestId').optional().isString(),
    body('flagId').optional().isString(),
    body('reviewCaseId').optional().isString(),
    body('voidCaseId').optional().isString(),
    body('taxRecordId').optional().isString(),
    body('replacesRecordId').optional().isString(),
    body('retainedRecordId').optional().isString(),
    body('reasonKind').optional().isString(),
    body('effectiveAt').optional().isISO8601(),
    body('cancellationReason').optional().isString(),
    body('externalReference').optional().isString(),
    body('downstreamNote').optional().isString(),
    body('note').optional().isString(),
    body('resolutionNote').optional().isString(),
    body('reason').optional().isString(),
    body('systemInvoiceNumber').optional().isString(),
    body('systemInvoiceDate').optional().isString(),
    body('sepidarAmount').optional().if(body('kind').not().equals('SAVE_INVOICE_DRAFT')).isNumeric(),
    body('sepidarAmount').optional().if(body('kind').equals('SAVE_INVOICE_DRAFT')).custom(value =>
      typeof value === 'string' || typeof value === 'number')
  ],
  createAccountingActionHandler(),
);

export default router;
