import { isPartnerCommercialFlow, partnerContractCanRenew } from '../services/partnerSales/cases/commercialLifecycle';
import { salesContractAccessWhere } from '../services/salesContractAccess';
import { OperationMinimumError } from '../services/operationMinimumGuard';
import { casePdfContent, readCasePdfConfirmation } from '../services/partnerSales/customerOutput/casePdf';
import { partnerCustomerPrintDetails, readPartnerPrintCodes } from '../utils/partnerProductPrint';
import { readPartnerCommercialState } from '../services/partnerSales/cases/commercialLifecycle';
import { prisma } from '../lib/prisma';
import { readSellerDispatchInvoicePdf, sellerDispatchInvoiceScope } from '../services/salesDispatchInvoice/sellerAccess';
import { reactivateOrdinaryContract, readOrdinaryReactivationActions, OrdinaryContractReactivationError } from '../services/ordinaryContractReactivation';
import { isOrdinaryCommercialFlow, commercialDeadlinePassed, isCommerciallyFinal, renewOrdinaryContract, readCommercialExpiryDays, lockOrdinaryContract, canManageCommercialSettings } from '../services/ordinaryContractLifecycle';
import express, { Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import {
  parseCanonicalProductGraph,
  projectCanonicalGraphToLegacyProducts,
  projectCanonicalProductGraph
} from '@sabalanerp/contract-product-graph';
import { body, validationResult } from 'express-validator';
import { CorrectionRequestStatus, Prisma, PrismaClient } from '@prisma/client';
import { protect } from '../middleware/auth';
import { requireWorkspaceAccess, WORKSPACE_PERMISSIONS, WORKSPACES } from '../middleware/workspace';
import { requireFeatureAccess, FEATURE_PERMISSIONS, FEATURES } from '../middleware/feature';
import { createContractItem } from '../services/contractItemService';
import { resolveNarrowFeatureAccess } from '../services/narrowFeatureAccess';
import { getEffectiveUserAccess } from '../services/effectiveAccessService';
import { createDelivery, getDeliveries } from '../services/deliveryService';
import { createPayment, getPayments, validatePaymentData } from '../services/paymentService';
import {
  ContractItemSynchronizationError,
  ContractProductGraphValidationError,
  createContract,
  updateContract,
  getContract,
  validateContractAccess,
  approveContract,
  rejectContract
} from '../services/contractService';
import { getNextContractNumberPreview } from '../services/contractNumberService';
import { contractConfirmationService } from '../services/contractConfirmationService';
import { readContractCancellationNotice, retryContractCancellationNotice } from '../services/contractCancellationNotice';
import { buildAccountingSummaryForContracts } from '../services/accountingService';
import { getRequestEvidence } from '../utils/requestEvidence';
import {
  buildContractSearchConditions, missingContractProjectAddress, parseContractStatuses,
  readContractProjectText, readLegacyContractProjectText,
} from '../services/contractListQuery';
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
import type { ContractPrintVariant } from '../utils/printTemplate';
import { CustomerContractOutputSchema } from '@sabalanerp/partner-sales-contracts';
import { writeValidatedCustomerContractPdfFile } from '../utils/pdf';
import { assignLegacyRealizedCredit, reassignContractSeller, snapshotRealizedSale } from '../services/salesAttributionService';
import { ContractPayableTotalError } from '../services/contractPayableTotal';
import {
  migrateLegacyContractProductGraph,
  readContractProductGraphWithoutWriting
} from '../services/contractProductGraphMigration';
import { buildSellerProductHistory } from '../services/sellerProductHistory';
import { assertContractQuantityEvidenceReadyForFinalization } from '../services/contractQuantityEvidenceGuard';
import { ApprovedPricingEvidenceError, asApprovedPricingEvidenceError } from '../services/approvedPricing/evidenceError';
import {
  acquireSalesContractEditSession,
  assertSalesContractEditOwnership,
  checkpointSalesContractRecovery,
  discoverRecoverableSalesContractCreationDraft,
  discardSalesContractCreationDraft,
  heartbeatSalesContractEditSession,
  releaseSalesContractEditSession
} from '../services/contractEditSessionService';
import salesReportsRouter from './salesReports';
import sellerCommitmentsRouter from './sellerCommitments';
import { publishNotificationEvent } from '../services/notificationService';
import { resolveWorkspaceRecipientIds } from '../services/domainNotificationRecipients';
import { ContractPartyIdentityValidationError } from '../services/contractPartyIdentity';
import { createAuditedPartnerAuthorization } from '../services/partnerSales/authorization/audited';
import { readCurrentPartnerCaseViews } from '../services/partnerSales/cases/lifecycle';
import { readPartnerSalesContractDetail, partnerSalesContractDetailFailure, authorizePartnerSalesCaseRead } from '../services/partnerSales/cases/contractDetail';
import { applyPartnerContractListScope, canPartnerReadSalesContract,
  readPartnerProfileId, ownsPartnerCustomerContract } from '../services/partnerSales/contractVisibility';
import { ensureSalesErrorTracking, knownContractUpdateBusinessFailure, knownCustomerCreditFailure, salesBusinessErrorMessage, unexpectedSalesErrorResponse } from '../utils/salesOperationalError';

const sendUnexpectedSalesFailure = (
  res: Response,
  error: unknown,
  failedAction: string,
  code: string,
  preserveInput = false,
) => {
  if (error instanceof OperationMinimumError) return res.status(409).json({ success: false, code: error.code, error: error.message, details: error.details });
  const creditFailure = knownCustomerCreditFailure(error);
  if (creditFailure) return res.status(creditFailure.status).json(creditFailure.body);
  const trackingId = randomUUID();
  console.error('Unexpected sales route failure:', { code, trackingId, error });
  return res.status(500).json(unexpectedSalesErrorResponse({ code, failedAction, trackingId, preserveInput }));
};

const router = express.Router();

function contractQuantityFailure(error: unknown) {
  if (!(error instanceof ApprovedPricingEvidenceError) || error.reviewKind !== 'QUANTITY') return null;
  return {
    success: false, code: 'SALES_CONTRACT_QUANTITY_CONFLICT',
    error: error.remediationKind === 'RESPONSIBLE_SELLER_CORRECTION'
      ? 'متراژ ردیف قرارداد با اطلاعات تولید یا تحویل هم‌خوانی ندارد. متراژ محصول و جمع تحویل‌های آن را بررسی کنید.'
      : error.userMessageFa,
  };
}
router.get('/contracts/:id/dispatch-invoices', protect, async (req: any, res: Response, next: NextFunction) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const invoices = await prisma.$transaction(async tx => {
      const scope = await sellerDispatchInvoiceScope(tx, req.user.id, req.params.id);
      if (!scope) return null;
      const rows = await tx.salesDispatchInvoice.findMany({ where: scope.where, take: 100,
        orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }], select: { id: true, number: true, issuedAt: true,
          loading: { select: { loadingNumber: true } }, partnerCustomerInvoice: { select: { number: true } } } });
      return rows.map(row => ({ id: row.id, number: (row.partnerCustomerInvoice?.number ?? row.number).toString(),
        issuedAt: row.issuedAt, loadingNumber: row.loading.loadingNumber }));
    }, { isolationLevel: 'RepeatableRead' });
    return invoices ? res.json({ data: invoices }) : res.sendStatus(404);
  } catch (error) { return next(error); }
});
router.get('/contracts/:id/dispatch-invoices/:invoiceId/pdf', protect, async (req: any, res: Response, next: NextFunction) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const document = await prisma.$transaction(async tx => {
      const scope = await sellerDispatchInvoiceScope(tx, req.user.id, req.params.id);
      return scope ? readSellerDispatchInvoicePdf(tx, scope, req.params.invoiceId) : null;
    }, { isolationLevel: 'RepeatableRead' });
    if (!document) return res.sendStatus(404);
    res.set('Content-Disposition', `inline; filename="dispatch-invoice-${document.number}.pdf"`);
    return res.type('application/pdf').send(document.pdf);
  } catch (error) { return next(error); }
});
router.use((req: any, res: Response, next) => {
  const originalJson = res.json.bind(res);
  res.json = ((payload: unknown) => {
    const tracked = ensureSalesErrorTracking(payload, res.statusCode, req.get('x-correlation-id'), randomUUID);
    if (tracked !== payload) {
      console.error('Sales route failure reference:', {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        trackingId: (tracked as { trackingId: string }).trackingId,
      });
    }
    return originalJson(tracked);
  }) as Response['json'];
  next();
});
const rejectContractGraphWritesWhenReadOnly = (_req: any, res: Response, next: () => void) => {
  if (String(process.env.CONTRACT_PRODUCT_GRAPH_READ_ONLY || '').toLowerCase() === 'true') {
    res.status(503).json({
      success: false,
      error: 'ویرایش محصولات قرارداد موقتاً فقط‌خواندنی است؛ تغییرات را نگه دارید و بعداً دوباره تلاش کنید.'
    });
    return;
  }
  next();
};
const getRequestContractEditSession = (req: any, fallbackBaseRevision = 0) => ({
    draftId: String(req.headers['x-contract-draft-id'] || ''),
    userId: req.user.id,
    browserSessionId: String(req.headers['x-contract-browser-session-id'] || ''),
    leaseToken: String(req.headers['x-contract-lease-token'] || ''),
    baseRevision: Number(req.headers['x-contract-base-revision'] ?? fallbackBaseRevision)
  });
const assertRequestContractEditOwnership = async (req: any, fallbackBaseRevision = 0) =>
  assertSalesContractEditOwnership(getRequestContractEditSession(req, fallbackBaseRevision));
const releaseCommittedContractEditSession = async (req: any, fallbackBaseRevision = 0) => {
  try {
    const result = await releaseSalesContractEditSession(
      getRequestContractEditSession(req, fallbackBaseRevision)
    );
    if (!result.ok && result.code !== 'edit-session-missing') {
      console.error('Committed contract edit session cleanup was rejected:', {
        code: result.code,
        draftId: String(req.headers['x-contract-draft-id'] || '')
      });
    }
  } catch (error) {
    console.error('Committed contract edit session cleanup failed:', error);
  }
};
const userHasCancelAfterApprovalPermission = async (user: any): Promise<boolean> => {
  if (!user) return false;
  const access = await resolveNarrowFeatureAccess(prisma, {
    userId: user.id,
    role: user.role,
    workspace: WORKSPACES.SALES,
    feature: FEATURES.SALES_CONTRACTS_CANCEL_AFTER_APPROVAL,
    requiredPermission: FEATURE_PERMISSIONS.EDIT,
  });
  return access.allowed;
};

// ==================== SALES CONTRACTS ====================

const canManageDiscountRanges = async (user: any) => {
  if (user?.role === 'ADMIN') return true;
  if (!user?.id) return false;
  const effective = await getEffectiveUserAccess(prisma, { userId: user.id, userRole: user.role });
  return effective.workspaces.some(({ workspace, permission }) => workspace === WORKSPACES.SALES && permission === 'admin');
};

const projectCommercialActions = async (contract: any, user: any) => {
  if (isPartnerCommercialFlow(contract) && contract.partnerCaseId) {
    const root = await prisma.partnerSaleCase.findUnique({ where: { id: contract.partnerCaseId }, select: { state: true } });
    return { canRenew: !!root && validateContractAccess(contract, user) && partnerContractCanRenew(contract, root.state)
      && await canManageCommercialSettings(prisma, user) };
  }
  if (!isOrdinaryCommercialFlow(contract)) return undefined;
  const access = await getEffectiveUserAccess(prisma, { userId: user.id, userRole: user.role });
  const permitted = (feature: string) => user.role === 'ADMIN' || access.features.some(item => item.feature === feature && ['edit', 'admin'].includes(item.permission));
  const accessible = validateContractAccess(contract, user);
  const available = accessible && !contract.isInactive && !['CANCELLED', 'EXPIRED'].includes(contract.status) && !commercialDeadlinePassed(contract);
  const financial = await prisma.accountingFinancialRecord.findFirst({ where: { contractId: contract.id }, select: { id: true } });
  const opportunity = await prisma.crossWorkspaceDuty.findFirst({ where: {
    sourceType: 'SALES_CONTRACT_CORRECTION', sourceActionCode: 'SALES_EDIT_CONTRACT_CORRECTION', status: 'OPEN', dueAt: { gte: new Date() },
    sourceId: { in: (await prisma.accountingCorrectionRequest.findMany({ where: { contractId: contract.id, status: 'APPROVED_FOR_SALES_EDIT' }, select: { id: true } })).map(item => item.id) },
    ...(user.role === 'ADMIN' ? {} : { currentAssigneeUserId: user.id }),
  }, select: { id: true } });
  return { canApproveSales: available && permitted(FEATURES.SALES_CONTRACTS_APPROVE) && contract.salesApprovalRevision !== contract.commercialRevision,
    canSendConfirmation: available && permitted(FEATURES.SALES_CONTRACTS_SIGN) && !isCommerciallyFinal(contract),
    canEdit: available && permitted(FEATURES.SALES_CONTRACTS_EDIT) && (!(financial || contract.firstFinancialRecordAt) || !!opportunity),
    canRenew: accessible && !contract.isInactive && contract.status !== 'CANCELLED' && !contract.firstFinancialRecordAt && (contract.status === 'EXPIRED' || commercialDeadlinePassed(contract)) && await canManageCommercialSettings(prisma, user),
  };
};

const commercialSettingsHandler = (work: (req: any, res: Response) => Promise<unknown>) => async (req: any, res: Response) => {
  try { await work(req, res); }
  catch (error) { sendUnexpectedSalesFailure(res, error, 'تنظیمات مهلت قرارداد', 'SALES_COMMERCIAL_SETTINGS_UNEXPECTED'); }
};
router.get('/commercial-settings', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW), commercialSettingsHandler(async (req: any, res: Response) => {
  res.json({ success: true, data: { expiryDays: await readCommercialExpiryDays(prisma), canManage: await canManageCommercialSettings(prisma, req.user) } });
}));
router.put('/commercial-settings', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.ADMIN), commercialSettingsHandler(async (req: any, res: Response) => {
  if (!await canManageCommercialSettings(prisma, req.user)) return res.status(403).json({ success: false, error: 'تنظیم مهلت فقط در اختیار مدیر فروش است.' });
  const expiryDays = Number(req.body.expiryDays);
  if (!Number.isInteger(expiryDays) || expiryDays < 1 || expiryDays > 365) return res.status(400).json({ success: false, error: 'مهلت باید بین ۱ تا ۳۶۵ روز باشد.' });
  const data = await prisma.$transaction(async tx => {
    const before = await tx.salesCommercialSetting.findUnique({ where: { id: 'ordinary-contracts' } });
    const updated = await tx.salesCommercialSetting.upsert({ where: { id: 'ordinary-contracts' }, create: { expiryDays, updatedBy: req.user.id }, update: { expiryDays, updatedBy: req.user.id } });
    await tx.accountingAuditLog.create({ data: { actorId: req.user.id, action: 'COMMERCIAL_EXPIRY_SETTING_CHANGED', entityType: 'SalesCommercialSetting', entityId: 'ordinary-contracts',
      beforeState: before ? JSON.parse(JSON.stringify(before)) : { expiryDays: 10 }, afterState: { expiryDays } } });
    return updated;
  });
  res.json({ success: true, data: { expiryDays: data.expiryDays, canManage: true } });
}));
router.post('/contracts/:id/renew', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.ADMIN), async (req: any, res: Response) => {
  try {
    if (!await canManageCommercialSettings(prisma, req.user)) return res.status(403).json({ success: false, error: 'تمدید فقط در اختیار مدیر فروش است.' });
    const data = await prisma.$transaction(async tx => {
      const contract = await tx.salesContract.findUnique({ where: { id: req.params.id } });
      if (!contract || !validateContractAccess(contract, req.user)) throw new Error('Access denied');
      return renewOrdinaryContract(tx, req.params.id, req.user.id, String(req.body.reason || ''));
    });
    res.json({ success: true, data });
  } catch (error: any) { res.status(409).json({ success: false, error: error.message }); }
});

const toDiscountRangeDto = (range: any) => ({
  id: range.id,
  minAmount: Number(range.minAmount),
  maxAmount: range.maxAmount === null || range.maxAmount === undefined ? null : Number(range.maxAmount),
  maxDiscountPercent: Number(range.maxDiscountPercent),
  isActive: range.isActive,
  createdAt: range.createdAt,
  updatedAt: range.updatedAt
});

const parseOptionalBoolean = (value: unknown, fallback: boolean): boolean => {
  if (value === undefined) return fallback;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return fallback;
};

const validateDiscountRangeBounds = async ({
  minAmount,
  maxAmount,
  excludeId
}: {
  minAmount: number;
  maxAmount?: number | null;
  excludeId?: string;
}) => {
  if (!Number.isFinite(minAmount) || minAmount < 0) {
    return {
      error: 'Minimum amount must be zero or greater',
      details: [{ path: 'minAmount', msg: 'حداقل مبلغ را صفر یا بیشتر وارد کنید.' }],
    };
  }
  if (maxAmount !== null && maxAmount !== undefined && (!Number.isFinite(maxAmount) || maxAmount <= minAmount)) {
    return {
      error: 'Maximum amount must be greater than minimum amount',
      details: [{ path: 'maxAmount', msg: 'حد بالای بازه باید بیشتر از حد پایین باشد.' }],
    };
  }

  const ranges = await prisma.contractDiscountRange.findMany({
    where: {
      isActive: true,
      ...(excludeId ? { id: { not: excludeId } } : {})
    }
  });

  const nextMax = maxAmount ?? Number.POSITIVE_INFINITY;
  const overlaps = ranges.some((range) => {
    const existingMin = Number(range.minAmount);
    const existingMax = range.maxAmount === null ? Number.POSITIVE_INFINITY : Number(range.maxAmount);
    return minAmount < existingMax && existingMin < nextMax;
  });

  return overlaps ? {
    error: 'Discount ranges cannot overlap',
    details: ['minAmount', 'maxAmount'].map(path => ({
      path, msg: 'این بازه با بازهٔ فعال دیگری هم‌پوشانی دارد.',
    })),
  } : null;
};

// @desc    Get contract discount ranges
// @route   GET /api/sales/discount-ranges
// @access  Private for active rules, Admin or Manager for full settings
router.get('/discount-ranges', protect, async (req: any, res: Response) => {
  try {
    const activeOnly = req.query.activeOnly === 'true';
    if (!activeOnly && !await canManageDiscountRanges(req.user)) {
      return res.status(403).json({ success: false, error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.' });
    }

    const ranges = await prisma.contractDiscountRange.findMany({
      where: activeOnly ? { isActive: true } : undefined,
      orderBy: [{ minAmount: 'asc' }, { createdAt: 'asc' }]
    });

    res.json({
      success: true,
      data: ranges.map(toDiscountRangeDto)
    });
    return;
  } catch (error) {
    console.error('Get discount ranges error:', error);
    res.status(500).json({ success: false, error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.' });
    return;
  }
});

// @desc    Create contract discount range
// @route   POST /api/sales/discount-ranges
// @access  Private/Admin or Manager
router.post('/discount-ranges', protect, [
  body('minAmount').isFloat({ min: 0 }).withMessage('حداقل مبلغ را صفر یا بیشتر وارد کنید.'),
  body('maxAmount').optional({ nullable: true }).isFloat({ min: 0 }).withMessage('حداکثر مبلغ را به‌صورت عدد وارد کنید.'),
  body('maxDiscountPercent').isFloat({ min: 0, max: 100 }).withMessage('درصد تخفیف را بین صفر تا صد وارد کنید.'),
  body('isActive').optional().isBoolean().withMessage('وضعیت فعال‌بودن را دوباره انتخاب کنید.')
], async (req: any, res: Response) => {
  try {
    if (!await canManageDiscountRanges(req.user)) {
      return res.status(403).json({ success: false, error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.' });
    }

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, error: 'اطلاعات واردشده کامل یا معتبر نیست؛ موارد مشخص‌شده را اصلاح کنید.', details: errors.array() });
    }

    const minAmount = Number(req.body.minAmount);
    const maxAmount = req.body.maxAmount === null || req.body.maxAmount === '' || req.body.maxAmount === undefined
      ? null
      : Number(req.body.maxAmount);
    const isActive = parseOptionalBoolean(req.body.isActive, true);

    if (isActive) {
      const rangeError = await validateDiscountRangeBounds({ minAmount, maxAmount });
      if (rangeError) {
        return res.status(400).json({ success: false, ...rangeError });
      }
    }

    const range = await prisma.contractDiscountRange.create({
      data: {
        minAmount,
        maxAmount,
        maxDiscountPercent: Number(req.body.maxDiscountPercent),
        isActive,
        createdBy: req.user.id,
        updatedBy: req.user.id
      }
    });

    res.status(201).json({ success: true, data: toDiscountRangeDto(range) });
    return;
  } catch (error) {
    console.error('Create discount range error:', error);
    res.status(500).json({ success: false, error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.' });
    return;
  }
});

// @desc    Update contract discount range
// @route   PUT /api/sales/discount-ranges/:id
// @access  Private/Admin or Manager
router.put('/discount-ranges/:id', protect, [
  body('minAmount').optional().isFloat({ min: 0 }).withMessage('حداقل مبلغ را صفر یا بیشتر وارد کنید.'),
  body('maxAmount').optional({ nullable: true }).isFloat({ min: 0 }).withMessage('حداکثر مبلغ را به‌صورت عدد وارد کنید.'),
  body('maxDiscountPercent').optional().isFloat({ min: 0, max: 100 }).withMessage('درصد تخفیف را بین صفر تا صد وارد کنید.'),
  body('isActive').optional().isBoolean().withMessage('وضعیت فعال‌بودن را دوباره انتخاب کنید.')
], async (req: any, res: Response) => {
  try {
    if (!await canManageDiscountRanges(req.user)) {
      return res.status(403).json({ success: false, error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.' });
    }

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, error: 'اطلاعات واردشده کامل یا معتبر نیست؛ موارد مشخص‌شده را اصلاح کنید.', details: errors.array() });
    }

    const existing = await prisma.contractDiscountRange.findUnique({ where: { id: req.params.id } });
    if (!existing) {
      return res.status(404).json({ success: false, error: 'بازه تخفیف پیدا نشد؛ فهرست بازه‌ها را تازه‌سازی کنید.' });
    }

    const minAmount = req.body.minAmount !== undefined ? Number(req.body.minAmount) : Number(existing.minAmount);
    const maxAmount = req.body.maxAmount !== undefined
      ? (req.body.maxAmount === null || req.body.maxAmount === '' ? null : Number(req.body.maxAmount))
      : (existing.maxAmount === null ? null : Number(existing.maxAmount));
    const isActive = parseOptionalBoolean(req.body.isActive, existing.isActive);

    if (isActive) {
      const rangeError = await validateDiscountRangeBounds({ minAmount, maxAmount, excludeId: req.params.id });
      if (rangeError) {
        return res.status(400).json({ success: false, ...rangeError });
      }
    }

    const range = await prisma.contractDiscountRange.update({
      where: { id: req.params.id },
      data: {
        minAmount,
        maxAmount,
        maxDiscountPercent: req.body.maxDiscountPercent !== undefined
          ? Number(req.body.maxDiscountPercent)
          : existing.maxDiscountPercent,
        isActive,
        updatedBy: req.user.id
      }
    });

    res.json({ success: true, data: toDiscountRangeDto(range) });
    return;
  } catch (error) {
    console.error('Update discount range error:', error);
    res.status(500).json({ success: false, error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.' });
    return;
  }
});

// @desc    Delete contract discount range
// @route   DELETE /api/sales/discount-ranges/:id
// @access  Private/Admin or Manager
router.delete('/discount-ranges/:id', protect, async (req: any, res: Response) => {
  try {
    if (!await canManageDiscountRanges(req.user)) {
      return res.status(403).json({ success: false, error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.' });
    }

    await prisma.contractDiscountRange.delete({ where: { id: req.params.id } });
    res.json({ success: true });
    return;
  } catch (error: any) {
    console.error('Delete discount range error:', error);
    if (error?.code === 'P2025') {
      return res.status(404).json({ success: false, error: 'بازه تخفیف پیدا نشد؛ فهرست بازه‌ها را تازه‌سازی کنید.' });
    }
    res.status(500).json({ success: false, error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.' });
    return;
  }
});


// @desc    Get next contract number with gap-filling logic
// @route   GET /api/sales/contracts/next-number
// @access  Private/Sales Workspace
router.get('/contracts/next-number', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.SALES_CONTRACT_NUMBER_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response) => {
  try {
    const preview = await getNextContractNumberPreview(req.user.id, prisma);
    
    res.json({
      success: true,
      data: preview
    });
    return;
  } catch (error) {
    console.error('Get next contract number error:', error);
    res.status(500).json({
      success: false,
      error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
    });
    return;
  }
});

// @desc    Get the authenticated seller's recent/frequent catalog selections
// @route   GET /api/sales/contracts/product-history
// @access  Private/Sales Workspace
router.get('/contracts/product-history', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW), async (req: any, res: Response) => {
  try {
    const contracts = await prisma.salesContract.findMany({
      where: { createdBy: req.user.id },
      orderBy: { createdAt: 'desc' },
      take: 250,
      select: {
        createdAt: true,
        contractData: true
      }
    });
    res.json({
      success: true,
      data: buildSellerProductHistory(contracts)
    });
    return;
  } catch (error) {
    console.error('Get seller product history error:', error);
    res.status(500).json({ success: false, error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.' });
    return;
  }
});

router.post(
  '/contract-edit-sessions/creation-draft/discover',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const browserSessionId = String(req.body.browserSessionId || '').trim();
      if (!browserSessionId) {
        return res.status(400).json({ success: false, error: 'اطلاعات پیش‌نویس معتبر نیست؛ صفحه قرارداد را تازه‌سازی کنید.' });
      }
      const draft = await discoverRecoverableSalesContractCreationDraft({
        userId: req.user.id,
        browserSessionId
      });
      return res.json({ success: true, data: draft });
    } catch (error) {
      console.error('Discover contract creation draft error:', error);
      return res.status(500).json({ success: false, error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.' });
    }
  }
);

router.post(
  '/contract-edit-sessions/:draftId/acquire',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const browserSessionId = String(req.body.browserSessionId || '').trim();
      const draftId = String(req.params.draftId || '').trim();
      const schemaVersion = Number(req.body.schemaVersion);
      const requestedBaseRevision = Number(req.body.baseRevision);
      const contractId = typeof req.body.contractId === 'string'
        ? req.body.contractId.trim()
        : null;
      if (!draftId || !browserSessionId || !Number.isInteger(schemaVersion) || !Number.isInteger(requestedBaseRevision)) {
        return res.status(400).json({ success: false, error: 'نشست ویرایش معتبر نیست؛ آخرین نسخه قرارداد را بارگذاری کنید.' });
      }
      let baseRevision = requestedBaseRevision;
      if (contractId) {
        const contract = await prisma.salesContract.findUnique({
          where: { id: contractId },
          select: {
            departmentId: true,
            responsibleSellerId: true,
            partnerKind: true,
            partnerCaseId: true,
            isInactive: true,
            productGraphState: { select: { revision: true } }
          }
        });
        if (!contract) {
          return res.status(404).json({ success: false, error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.' });
        }
        if (!validateContractAccess(contract, req.user)) {
          return res.status(403).json({ success: false, error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.' });
        }
        if (contract.isInactive) {
          return res.status(409).json({ success: false, error: 'قرارداد غیرفعال و فقط‌خواندنی است؛ قرارداد فعال را انتخاب کنید.' });
        }
        baseRevision = contract.productGraphState?.revision ?? 0;
        if (requestedBaseRevision !== baseRevision) {
          return res.status(409).json({
            success: false,
            data: {
              code: 'revision-conflict',
              recovery: null,
              currentBaseRevision: baseRevision
            }
          });
        }
      }
      const result = await acquireSalesContractEditSession({
        draftId,
        contractId,
        userId: req.user.id,
        browserSessionId,
        schemaVersion,
        baseRevision,
        takeover: req.body.takeover === true
      });
      if (!result.ok) {
        if (result.code === 'draft-owner-mismatch') {
          return res.status(404).json({
            success: false,
            data: { code: result.code, recovery: null }
          });
        }
        return res.status(409).json({ success: false, data: result });
      }
      return res.json({ success: true, data: result });
    } catch (error) {
      console.error('Acquire contract edit session error:', error);
      return res.status(500).json({ success: false, error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.' });
    }
  }
);

router.post(
  '/contract-edit-sessions/:draftId/heartbeat',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const result = await heartbeatSalesContractEditSession({
        draftId: String(req.params.draftId || '').trim(),
        userId: req.user.id,
        browserSessionId: String(req.body.browserSessionId || '').trim(),
        leaseToken: String(req.body.leaseToken || '').trim(),
        baseRevision: Number(req.body.baseRevision)
      });
      if (!result.ok) {
        return res.status(409).json({ success: false, data: result });
      }
      return res.json({ success: true });
    } catch (error) {
      console.error('Heartbeat contract edit session error:', error);
      return res.status(500).json({ success: false, error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.' });
    }
  }
);

router.post(
  '/contract-edit-sessions/:draftId/discard',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const discarded = await discardSalesContractCreationDraft({
        draftId: String(req.params.draftId || '').trim(),
        userId: req.user.id
      });
      if (!discarded) {
        return res.status(404).json({ success: false, error: 'پیش‌نویس قرارداد پیدا نشد؛ یک قرارداد جدید باز کنید.' });
      }
      return res.json({ success: true });
    } catch (error) {
      console.error('Discard contract creation draft error:', error);
      return res.status(500).json({ success: false, error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.' });
    }
  }
);

router.put(
  '/contract-edit-sessions/:draftId/recovery',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const result = await checkpointSalesContractRecovery({
        draftId: String(req.params.draftId || '').trim(),
        userId: req.user.id,
        browserSessionId: String(req.body.browserSessionId || '').trim(),
        leaseToken: String(req.body.leaseToken || '').trim(),
        schemaVersion: Number(req.body.schemaVersion),
        baseRevision: Number(req.body.baseRevision),
        recovery: req.body.recovery
      });
      if (!result.ok) {
        return res.status(409).json({ success: false, data: result });
      }
      return res.json({ success: true, data: result });
    } catch (error) {
      console.error('Checkpoint contract recovery error:', error);
      return res.status(500).json({ success: false, error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.' });
    }
  }
);

router.delete(
  '/contract-edit-sessions/:draftId',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const result = await releaseSalesContractEditSession({
        draftId: String(req.params.draftId || '').trim(),
        userId: req.user.id,
        browserSessionId: String(req.body.browserSessionId || '').trim(),
        leaseToken: String(req.body.leaseToken || '').trim(),
        baseRevision: Number(req.body.baseRevision)
      });
      if (!result.ok) {
        return res.status(409).json({ success: false, data: result });
      }
      return res.json({ success: true });
    } catch (error) {
      console.error('Release contract edit session error:', error);
      return res.status(500).json({ success: false, error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.' });
    }
  }
);

// @desc    Get all sales contracts
// @route   GET /api/sales/contracts
// @access  Private/Sales Workspace
router.get('/contracts', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.SALES_CONTRACTS_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response) => {
  try {
    const page = Math.max(parseInt(req.query.page as string) || 1, 1);
    const requestedLimit = parseInt(req.query.limit as string) || 10;
    const limit = Math.min(Math.max(requestedLimit, 1), 100);
    const skip = (page - 1) * limit;
    const statuses = parseContractStatuses(req.query.status);
    const departmentId = req.query.departmentId as string;
    const search = String(req.query.search || '').trim();
    const lifecycleView = req.query.lifecycleView === 'inactive' ? 'inactive' : 'active';

    // Partner sellers have an ownership boundary independent of their legacy
    // Sales workspace/department grants. Those grants must never disclose
    // Sabalan's ordinary contracts.
    let whereClause: any = { isInactive: lifecycleView === 'inactive' };
    const quotedFilter = String(req.query.status || '').split(',').includes('QUOTED');
    const partnerProfileId = await readPartnerProfileId(prisma, req.user.id, req.user.role);

    if (req.user.role === 'ADMIN') {
      if (departmentId) whereClause.departmentId = departmentId;
    } else if (partnerProfileId) {
      whereClause = applyPartnerContractListScope(whereClause, partnerProfileId);
    } else if (req.user.departmentId) {
      Object.assign(whereClause, salesContractAccessWhere(req.user));
    }

    let legacyProjectAddresses: Map<string, string> | undefined;
    if (search) {
      const legacyContracts = await prisma.salesContract.findMany({
        where: { AND: [whereClause, missingContractProjectAddress] },
        select: { id: true, customerId: true, contractData: true },
      });
      legacyProjectAddresses = await readLegacyContractProjectText(prisma, legacyContracts, 'address');
      whereClause = { AND: [whereClause, { OR: buildContractSearchConditions(search, legacyProjectAddresses) }] };
    }

    const partnerStates = new Map<string, string>();
    const partnerSalesApprovals = new Map<string, boolean>();
    const projectPartnerStatus = async (contract: { id: string; partnerKind: string | null; commercialFlowVersion: number; partnerCaseId: string | null }) => {
      if (contract.partnerKind !== 'PARTNER_CUSTOMER' || contract.commercialFlowVersion !== 2 || !contract.partnerCaseId) return;
      const state = await readPartnerCommercialState(prisma, contract.partnerCaseId);
      if (state) {
        partnerStates.set(contract.id, state.status);
        partnerSalesApprovals.set(contract.id, state.salesApproved);
      }
    };
    if (statuses.length || quotedFilter) {
      const candidates = await prisma.salesContract.findMany({ where: { AND: [whereClause, { partnerKind: 'PARTNER_CUSTOMER', commercialFlowVersion: 2 }] },
        select: { id: true, partnerKind: true, commercialFlowVersion: true, partnerCaseId: true } });
      for (const candidate of candidates) await projectPartnerStatus(candidate);
      const selected = new Set<string>([...statuses, ...(quotedFilter ? ['QUOTED'] : [])]);
      const statusKeys: Record<string, string> = { NOTE: 'DRAFT', DRAFT: 'PENDING_APPROVAL', CUSTOMER_SIGNED: 'APPROVED', FINAL: 'SIGNED', QUOTED: 'QUOTED', CANCELLED: 'CANCELLED', EXPIRED: 'EXPIRED' };
      const matchingIds = [...partnerStates].filter(([, state]) => selected.has(statusKeys[state])).map(([id]) => id);
      whereClause = { AND: [whereClause, { OR: [
        { AND: [{ OR: [{ partnerKind: null }, { partnerKind: { not: 'PARTNER_CUSTOMER' } }, { commercialFlowVersion: { not: 2 } }] }, { status: { in: statuses } }] },
        { id: { in: matchingIds } },
      ] }] };
    }

    const contracts = await prisma.salesContract.findMany({
      where: whereClause,
      skip,
      take: limit,
      include: {
        customer: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            companyName: true,
            customerType: true,
            status: true,
            nationalCode: true,
            projectManagerName: true
          }
        },
        department: {
          select: {
            id: true,
            name: true,
            namePersian: true,
          }
        },
        template: {
          select: {
            id: true,
            name: true,
            namePersian: true,
          }
        },
        createdByUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
          }
        },
        approvedByUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
          }
        },
        signedByUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
          }
        },
        responsibleSeller: {
          select: { id: true, firstName: true, lastName: true, username: true }
        },
        realizedSeller: {
          select: { id: true, firstName: true, lastName: true, username: true }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    for (const contract of contracts) if (!partnerStates.has(contract.id)) await projectPartnerStatus(contract);
    const contractIds = contracts.map((contract) => contract.id);
    const [financiallyApprovedRecords, approvedCorrectionRequests, accountingSummaries] = contractIds.length
      ? await Promise.all([
        prisma.accountingFinancialRecord.findMany({
          where: {
            contractId: { in: contractIds },
          },
          select: {
            contractId: true,
            financiallyApprovedAt: true
          }
        }),
        prisma.accountingCorrectionRequest.findMany({
          where: {
            contractId: { in: contractIds },
            status: CorrectionRequestStatus.APPROVED_FOR_SALES_EDIT
          },
          select: {
            contractId: true,
            id: true,
            category: true,
            accountantNote: true
          }
        }),
        buildAccountingSummaryForContracts(contracts)
      ])
      : [[], [], new Map()];
    const financiallyApprovedByContractId = new Map(
      financiallyApprovedRecords.map((record) => [record.contractId, record.financiallyApprovedAt] as const)
    );
    const currentOpportunities = await prisma.crossWorkspaceDuty.findMany({ where: {
      sourceType: 'SALES_CONTRACT_CORRECTION', sourceActionCode: 'SALES_EDIT_CONTRACT_CORRECTION', status: 'OPEN',
      dueAt: { gt: new Date() }, sourceId: { in: approvedCorrectionRequests.map(request => request.id) },
    }, select: { sourceId: true } });
    const currentOpportunityIds = new Set(currentOpportunities.map(duty => duty.sourceId));
    const approvedCorrectionByContractId = new Map(
      approvedCorrectionRequests.filter(request => currentOpportunityIds.has(request.id)).map((request) => [request.contractId, request] as const)
    );
    const [fallbackAddresses, fallbackNames] = await Promise.all([
      legacyProjectAddresses ?? readLegacyContractProjectText(prisma, contracts, 'address'),
      readLegacyContractProjectText(prisma, contracts, 'projectName'),
    ]);
    const contractsWithAccountingLock = await Promise.all(contracts.map(async (contract) => ({
      ...contract,
      projectAddress: readContractProjectText(contract.contractData, 'address') || fallbackAddresses.get(contract.id) || null,
      projectName: readContractProjectText(contract.contractData, 'projectName') || fallbackNames.get(contract.id) || null,
      partnerCommercialStatus: partnerStates.get(contract.id),
      partnerSalesApproved: partnerSalesApprovals.get(contract.id),
      commercialActions: await projectCommercialActions(contract, req.user),
      accountingEditLocked: financiallyApprovedByContractId.has(contract.id) || !!contract.firstFinancialRecordAt,
      canOpenCorrectionEdit: approvedCorrectionByContractId.has(contract.id),
      activeCorrectionRequest: approvedCorrectionByContractId.get(contract.id) || null,
      accountingFinanciallyApprovedAt: financiallyApprovedByContractId.get(contract.id) || null,
      accounting: accountingSummaries.get(contract.id) || null
    })));

    const total = await prisma.salesContract.count({ where: whereClause });

    res.json({
      success: true,
      scope: partnerProfileId ? 'PARTNER_CASES' : 'SALES_CONTRACTS',
      data: contractsWithAccountingLock,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get sales contracts error:', error);
    res.status(500).json({
      success: false,
      error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
    });
  }
});

// @desc    Get sales contract by ID
// @route   GET /api/sales/contracts/:id
// @access  Private/Sales Workspace
const requireSalesDetailRead = async (req: any, res: Response, next: NextFunction) => {
  try {
    if (await ownsPartnerCustomerContract(prisma, req.user.id, req.params.id)) return next();
    return requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW)(req, res, error => {
      if (error) return next(error);
      return requireFeatureAccess(FEATURES.SALES_CONTRACTS_VIEW, FEATURE_PERMISSIONS.VIEW)(req, res, next);
    });
  } catch (error) { return next(error); }
};
router.get('/contracts/:id', protect, requireSalesDetailRead, async (req: any, res: Response) => {
  try {
    const contract = await getContract(req.params.id);

    if (!contract) {
      return res.status(404).json({
        success: false,
        error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.'
      });
    }

    if (!await canPartnerReadSalesContract(prisma, {
      userId: req.user.id, role: req.user.role, contractId: contract.id,
    })) {
      return res.status(404).json({
        success: false,
        error: 'قرارداد پیدا نشد؛ به فهرست قراردادهای خود برگردید.',
      });
    }

    // Check if user has access to this contract
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { id: true, role: true, departmentId: true }
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'کاربر مرتبط پیدا نشد؛ صفحه را تازه‌سازی کنید.'
      });
    }

    if (!validateContractAccess(contract, user)) {
      return res.status(403).json({
        success: false,
        error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.'
      });
    }

    let responseContract: typeof contract & { partnerCaseView?: unknown; partnerActions?: Record<string, boolean> } = contract;
    if (contract.partnerKind === 'PARTNER_CUSTOMER') {
      const correlationId = typeof req.headers['x-correlation-id'] === 'string'
        && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,159}$/.test(req.headers['x-correlation-id'])
        ? req.headers['x-correlation-id'] : randomUUID();
      const projected = await readPartnerSalesContractDetail(prisma, { contract, actorId: req.user.id, correlationId });
      if (!projected || projected.ok === false) {
        const failure = partnerSalesContractDetailFailure(projected && 'error' in projected ? projected.error : null, correlationId);
        return res.status(failure.status).json(failure.body);
      }
      responseContract = { ...contract, partnerCaseView: projected.view,
        partnerActions: { canPreview: projected.output, canIssue: projected.output,
          canSendConfirmation: projected.output } };
    }

    res.setHeader('Cache-Control', contract.partnerKind === 'PARTNER_CUSTOMER' ? 'private, no-store' : 'private');
    res.json({
      success: true,
      data: { ...responseContract, commercialActions: await projectCommercialActions(contract, req.user),
        reactivationActions: await readOrdinaryReactivationActions(prisma, contract, req.user.id) }
    });
    return;
  } catch (error: any) {
    console.error('Get sales contract error:', error);
    if (error.message === 'Contract not found') {
      return res.status(404).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.')
      });
    }
    res.status(500).json({
      success: false,
      error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
    });
    return;
  }
});
// @desc    Get sales contract PDF url (cached or fresh)
// @route   GET /api/sales/contracts/:id/pdf
// @access  Private/Sales Workspace
router.get('/contracts/:id/pdf', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.SALES_CONTRACTS_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response) => {
  try {
    const contract = await prisma.salesContract.findUnique({
      where: { id: req.params.id },
      include: salesContractPrintableInclude
    });

    if (!contract) {
      return res.status(404).json({
        success: false,
        error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.'
      });
    }

    if (!await canPartnerReadSalesContract(prisma, {
      userId: req.user.id, role: req.user.role, contractId: contract.id,
    })) {
      return res.status(404).json({ success: false, error: 'قرارداد پیدا نشد؛ به فهرست قراردادهای خود برگردید.' });
    }

    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { id: true, role: true, departmentId: true }
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'کاربر مرتبط پیدا نشد؛ صفحه را تازه‌سازی کنید.'
      });
    }

    if (!validateContractAccess(contract, user)) {
      return res.status(403).json({
        success: false,
        error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.'
      });
    }

    const printableContract = (contract as any).productGraphState
      ? {
          ...contract,
          contractData: {
            ...((contract.contractData as any) || {}),
            products: projectCanonicalGraphToLegacyProducts(
              parseCanonicalProductGraph((contract as any).productGraphState.graph)
            )
          }
        }
      : contract;
    const variant: ContractPrintVariant = req.query.variant === 'summary' ? 'summary' : 'original';
    const fresh = variant === 'summary' || String(req.query.fresh || 'false').toLowerCase() === 'true';
    const shouldDownload = String(req.query.download || 'false').toLowerCase() === 'true';
    const currentSignatures = (contract.signatures as any) || {};
    const cachedPdfPath = currentSignatures?.print?.pdfPath as string | undefined;
    const pdfFingerprint = buildSalesContractPdfFingerprint(printableContract, variant);
    const downloadName = variant === 'summary'
      ? buildSalesContractPdfDownloadName(contract).replace(/\.pdf$/i, '_summary.pdf')
      : buildSalesContractPdfDownloadName(contract);

    if (
      !fresh &&
      variant === 'original' &&
      cachedPdfPath &&
      isSalesContractPdfCacheFresh(contract, currentSignatures?.print?.fingerprint, pdfFingerprint) &&
      ensureStoredSalesContractPdfExists(cachedPdfPath)
    ) {
      if (shouldDownload) {
        return res.download(
          resolveStoredSalesContractPdfPath(cachedPdfPath),
          downloadName
        );
      }

      const cachedUrl = resolveSalesContractPdfUrl(req, cachedPdfPath);
      if (cachedUrl) {
        return res.json({
          success: true,
          data: {
            url: cachedUrl,
            generatedAt: currentSignatures?.print?.generatedAt || currentSignatures?.print?.at || null,
            fromCache: true
          }
        });
      }
    }

    const partnerCustomerOutput = contract.partnerKind === 'PARTNER_CUSTOMER' && variant === 'original' && contract.partnerCaseId
      ? await prisma.$transaction(async tx => {
          const current = await readCurrentPartnerCaseViews(tx, contract.partnerCaseId!);
          if (!current || current.row.customerContractId !== contract.id) return undefined;
          const parsed = CustomerContractOutputSchema.safeParse(current.row.head.customerProjection);
          if (!parsed.success) return undefined;
          const graph = parseCanonicalProductGraph(current.row.head.graph);
          const projected = new Map(projectCanonicalProductGraph(graph, 'pdf').products
            .map(row => [row.productRowId, row] as const));
          const printCodes = await readPartnerPrintCodes(tx, graph);
          const graphRows = new Map<string, (typeof graph.rows)[number]>(graph.rows
            .map(row => [row.productRowId, row] as const));
          const customerContent = current.row.head.customerContent && typeof current.row.head.customerContent === 'object'
            && !Array.isArray(current.row.head.customerContent) ? current.row.head.customerContent as Prisma.JsonObject : undefined;
          const projectId = typeof customerContent?.projectId === 'string' ? customerContent.projectId : undefined;
          const project = projectId ? await tx.crmPotentialProject.findUnique({ where: { id: projectId },
            select: { title: true, address: true } }) : null;
          const content = await casePdfContent(CustomerContractOutputSchema.parse({ ...parsed.data,
            products: parsed.data.products.map(row => {
              const facts = projected.get(row.productRowId);
              const graphRow = graphRows.get(row.productRowId);
              return { ...row,
                ...(!row.productCode && graphRow ? { productCode: printCodes.get(row.productRowId) } : {}),
                ...(!row.productType && facts?.productType ? { productType: facts.productType } : {}),
                ...(!row.lengthMeters && facts?.lengthMeters ? { lengthMeters: facts.lengthMeters } : {}),
                ...(!row.widthMeters && facts?.widthMeters ? { widthMeters: facts.widthMeters } : {}),
                ...(!row.areaSquareMeters && facts?.areaSquareMeters ? { areaSquareMeters: facts.areaSquareMeters } : {}),
                ...(!row.count && facts?.quantity ? { count: facts.quantity } : {}),
                ...(!row.retailLineTotal ? { retailLineTotal: new Prisma.Decimal(row.quantity)
                  .mul(row.retailUnitPrice).toString() } : {}),
              };
            }),
            ...(!parsed.data.project && project ? { project: { title: project.title,
              ...(project.address ? { address: project.address } : {}) } } : {}),
          }), 'PREVIEW', await readCasePdfConfirmation(tx, contract.partnerCaseId!, current.row.headRevision));
          return { content, printDetails: partnerCustomerPrintDetails(content, graph, printCodes) };
        }) : undefined;
    if (contract.partnerKind === 'PARTNER_CUSTOMER' && variant === 'original' && !partnerCustomerOutput) {
      return res.status(409).json({ success: false,
        error: 'اطلاعات نسخه مشتری این قرارداد کامل نیست؛ پرونده را باز کنید و دوباره تلاش کنید.' });
    }
    const pdfPath = partnerCustomerOutput
      ? await writeValidatedCustomerContractPdfFile(partnerCustomerOutput.content,
          `sales_contract_${contract.contractNumber}_${Date.now()}`, partnerCustomerOutput.printDetails)
      : await generateSalesContractPdf(printableContract, variant);
    const generatedAt = new Date().toISOString();

    if (variant === 'original') {
      const updatedPrintSignature = {
        ...(currentSignatures?.print || {}),
        pdfPath,
        generatedAt,
        fingerprint: pdfFingerprint
      };

      await prisma.$transaction(async tx => {
        const current = await lockOrdinaryContract(tx, contract.id);
        if (current.updatedAt.getTime() !== contract.updatedAt.getTime()) return;
        await tx.salesContract.update({ where: { id: contract.id }, data: {
          signatures: { ...((current.signatures as any) || {}), print: updatedPrintSignature },
        } });
      });
    }

    if (shouldDownload) {
      return res.download(
        resolveStoredSalesContractPdfPath(pdfPath),
        downloadName
      );
    }

    const url = resolveSalesContractPdfUrl(req, pdfPath);
    if (!url) {
      return res.status(500).json({
        success: false,
        error: 'نشانی فایل PDF ساخته نشد؛ دوباره روی دریافت PDF بزنید.'
      });
    }

    return res.json({
      success: true,
      data: {
        url,
        generatedAt,
        fromCache: false,
        variant
      }
    });
  } catch (error) {
    console.error('Get sales contract PDF error:', error);
    return res.status(500).json({
      success: false,
      error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
    });
  }
});

// @desc    Create new sales contract
// @route   POST /api/sales/contracts
// @access  Private/Sales Workspace
router.post('/contracts', rejectContractGraphWritesWhenReadOnly, protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.SALES_CONTRACTS_CREATE, FEATURE_PERMISSIONS.EDIT), [
  body('title').notEmpty().withMessage('عنوان قرارداد ساخته نشد؛ اطلاعات قرارداد را دوباره بررسی کنید.'),
  body('titlePersian').notEmpty().withMessage('عنوان فارسی قرارداد ساخته نشد؛ اطلاعات قرارداد را دوباره بررسی کنید.'),
  body('customerId').notEmpty().withMessage('مشتری قرارداد مشخص نیست؛ مشتری را دوباره انتخاب کنید.'),
  body('departmentId').notEmpty().withMessage('واحد فروش قرارداد مشخص نیست؛ صفحه را تازه‌سازی و دوباره تلاش کنید.'),
  body('content').notEmpty().withMessage('متن قرارداد ساخته نشد؛ اطلاعات مراحل قرارداد را بازبینی کنید.'),
], async (req: any, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'قرارداد ثبت نشد؛ موارد مشخص‌شده را اصلاح کنید.',
        details: errors.array()
      });
    }
    const editOwnership = await assertRequestContractEditOwnership(req, 0);
    if (!editOwnership.ok) {
      return res.status(409).json({ success: false, conflict: editOwnership });
    }

    const {
      title,
      titlePersian,
      customerId,
      departmentId,
      templateId,
      content,
      totalAmount,
      currency,
      notes,
      contractData,
      operationIdentityRepairEvidence,
      productSemanticRepairEvidence,
      potentialProjectId,
      _relations
    } = req.body;

    // Check if user has access to this department
    // Allow if user is ADMIN, or if user belongs to the department, or if user has no department assigned (flexible access)
    if (req.user.role !== 'ADMIN' && req.user.departmentId && departmentId !== req.user.departmentId) {
      return res.status(403).json({
        success: false,
        error: 'ثبت قرارداد برای این واحد فروش مجاز نیست؛ واحد فروش خود را انتخاب کنید.'
      });
    }

    const contract = await createContract({
      title,
      titlePersian,
      customerId,
      departmentId,
      templateId,
      content,
      totalAmount,
      currency,
      notes,
      contractData,
      operationIdentityRepairEvidence,
      productSemanticRepairEvidence,
      potentialProjectId,
      _relations
    }, req.user.id, async (tx, createdContract) => {
      const accountingRecipients = await resolveWorkspaceRecipientIds(tx, WORKSPACES.ACCOUNTING, 'view');
      await publishNotificationEvent(tx, {
        type: 'SALES_CONTRACT_READY_FOR_ACCOUNTING',
        deduplicationKey: `sales-contract-ready-for-accounting:${createdContract.id}:${createdContract.updatedAt.toISOString()}`,
        recipientIds: accountingRecipients,
        actorId: req.user.id,
        workspace: WORKSPACES.ACCOUNTING,
        feature: FEATURES.ACCOUNTING_CONTRACTS_VIEW,
        resourceType: 'sales-contract',
        resourceId: createdContract.id,
        referenceId: createdContract.contractNumber,
        actionUrl: `/dashboard/accounting/contracts/${createdContract.id}`,
        payload: { actorName: req.user.username },
      });
    });

    await releaseCommittedContractEditSession(req, 0);
    res.status(201).json({
      success: true,
      data: contract
    });
    return;
  } catch (error: any) {
    if (error instanceof ContractPartyIdentityValidationError) {
      return res.status(422).json({ success: false, code: error.code, error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.') });
    }
    const creditFailure = knownCustomerCreditFailure(error);
    if (creditFailure) return res.status(creditFailure.status).json(creditFailure.body);
    if (error instanceof OperationMinimumError) return res.status(409).json({ success: false, code: error.code, error: error.message, details: error.details });
    console.error('Create sales contract error:', error);
    const quantityFailure = contractQuantityFailure(error);
    if (quantityFailure) return res.status(422).json(quantityFailure);
    const knownCreateDiscountFailure = knownContractUpdateBusinessFailure(error.message);
    if (knownCreateDiscountFailure?.body.code === 'SALES_CONTRACT_DISCOUNT_REENTRY_REQUIRED') {
      return res.status(knownCreateDiscountFailure.status).json(knownCreateDiscountFailure.body);
    }
    if (error instanceof ContractPayableTotalError) {
      return res.status(422).json({ success: false, code: error.code, error: error.message,
        expected: error.expected, received: error.received, field: error.field });
    }
    if (error instanceof ContractProductGraphValidationError) {
      return res.status(422).json({
        success: false,
        trackingId: error.trackingId,
        code: error.code,
        error: 'اطلاعات محصولات قرارداد نیاز به بازبینی دارد',
        details: error.issues.map(issue => ({
          code: issue.code,
          causeCode: issue.causeCode,
          sourceProductRowId: issue.sourceProductRowId,
          relatedProductRowIds: issue.relatedProductRowIds,
          rebuildProductRowIds: issue.rebuildProductRowIds,
          path: issue.path[0],
          message: issue.message,
          productRowId: issue.productRowId
        }))
      });
    }
    if (error.message === 'User not found' || error.message === 'CRM potential project not found') {
      return res.status(404).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'وضعیت قرارداد اجازه این تغییر را نمی‌دهد؛ وضعیت را بررسی کنید.')
      });
    }
    if (error.message === 'CRM potential project customer does not match contract customer' || error.message === 'CRM potential project is already linked to a sales contract') {
      return res.status(400).json({ success: false, error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.') });
    }
    const trackingId = randomUUID();
    console.error('Unexpected create sales contract failure:', { trackingId, error });
    res.status(500).json(unexpectedSalesErrorResponse({
      code: 'SALES_CONTRACT_CREATE_UNEXPECTED',
      failedAction: 'ثبت قرارداد',
      trackingId,
      preserveInput: true
    }));
    return;
  }
});

router.post(
  '/contracts/:id/product-graph/commands',
  rejectContractGraphWritesWhenReadOnly,
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.SALES_CONTRACTS_EDIT, FEATURE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const contract = await prisma.salesContract.findUnique({
        where: { id: req.params.id },
        select: { id: true, departmentId: true, responsibleSellerId: true, partnerKind: true, partnerCaseId: true }
      });
      if (!contract) {
        return res.status(404).json({ success: false, error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.' });
      }
      if (!validateContractAccess(contract, req.user)) {
        return res.status(403).json({ success: false, error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.' });
      }
      const editOwnership = await assertRequestContractEditOwnership(req, Number(req.body?.baseRevision));
      if (!editOwnership.ok) {
        return res.status(409).json({ success: false, conflict: editOwnership });
      }
      return res.status(409).json({
        success: false,
        code: 'CONTRACT_GRAPH_REQUIRES_ATOMIC_EDIT',
        error: 'تغییر اقلام قرارداد باید از ویرایش کامل قرارداد انجام شود تا مبلغ، برنامه پرداخت و گردش حسابداری هم‌زمان ثبت شوند.'
      });
    } catch (error) {
      console.error('Persist contract product graph command error:', error);
      if (error instanceof ContractPayableTotalError) {
        return res.status(422).json({ success: false, code: error.code, error: error.message,
          expected: error.expected, received: error.received, field: error.field });
      }
      return res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Invalid product graph command'
      });
    }
  }
);

router.get(
  '/contracts/:id/product-graph',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW),
  requireFeatureAccess(FEATURES.SALES_CONTRACTS_VIEW, FEATURE_PERMISSIONS.VIEW),
  async (req: any, res: Response) => {
    try {
      const contract = await prisma.salesContract.findUnique({
        where: { id: req.params.id },
        select: { id: true, departmentId: true, responsibleSellerId: true, partnerKind: true, partnerCaseId: true }
      });
      if (!contract) {
        return res.status(404).json({ success: false, error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.' });
      }
      if (!validateContractAccess(contract, req.user)) {
        return res.status(403).json({ success: false, error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.' });
      }
      const state = await readContractProductGraphWithoutWriting(prisma, contract.id);
      return res.json({ success: true, data: state });
    } catch (error) {
      console.error('Load contract product graph error:', error);
      return res.status(500).json({ success: false, error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.' });
    }
  }
);

router.post(
  '/contracts/:id/product-graph/migrate',
  rejectContractGraphWritesWhenReadOnly,
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.SALES_CONTRACTS_EDIT, FEATURE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const contract = await prisma.salesContract.findUnique({
        where: { id: req.params.id },
        select: { id: true, departmentId: true, responsibleSellerId: true, partnerKind: true, partnerCaseId: true }
      });
      if (!contract) return res.status(404).json({ success: false, error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.' });
      if (!validateContractAccess(contract, req.user)) {
        return res.status(403).json({ success: false, error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.' });
      }
      const ownership = await assertRequestContractEditOwnership(req, 0);
      if (!ownership.ok) return res.status(409).json({ success: false, conflict: ownership });
      const result = await migrateLegacyContractProductGraph(prisma, {
        contractId: contract.id,
        actorId: req.user.id,
        backupReference: String(req.body?.backupReference || process.env.CONTRACT_GRAPH_BACKUP_REFERENCE || '')
      });
      if (!result.ok) return res.status(422).json({ success: false, conflicts: result.conflicts });
      return res.json({ success: true, data: result });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Migration failed';
      return res.status(message === 'Contract not found' ? 404 : 400).json({
        success: false,
        error: message
      });
    }
  }
);

router.post(
  '/contracts/:id/correction-requests',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.SALES_CONTRACTS_EDIT, FEATURE_PERMISSIONS.EDIT),
  [
    body('reason').isString().trim().isLength({ min: 3 }),
    body('category').optional().isIn([
      'CUSTOMER_IDENTITY', 'AMOUNT_PRICING', 'PAYMENT_PLAN', 'DELIVERY_SCHEDULE',
      'TAX_INFO', 'DOCUMENT_SIGNATURE', 'OTHER',
    ]),
    body('priority').optional().isIn(['LOW', 'MEDIUM', 'HIGH', 'URGENT']),
  ],
  (_req: any, res: Response) => res.status(410).json({
    success: false,
    message: 'درخواست اصلاح قرارداد از فضای حسابداری آغاز می‌شود. موضوع را برای کاربر مجاز حسابداری ارسال کنید.',
  }),
);

// @desc    Update sales contract
// @route   PUT /api/sales/contracts/:id
// @access  Private/Sales Workspace
router.put('/contracts/:id', rejectContractGraphWritesWhenReadOnly, protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.SALES_CONTRACTS_EDIT, FEATURE_PERMISSIONS.EDIT),
  (req: any, res: Response, next: NextFunction) => req.body.cancelContract === true
    ? requireFeatureAccess(FEATURES.SALES_CONTRACTS_DELETE, FEATURE_PERMISSIONS.EDIT)(req, res, next)
    : next(), [
  body('cancelContract').optional().isBoolean({ strict: true }).withMessage('انتخاب لغو قرارداد معتبر نیست؛ فرم را بازبینی کنید.'),
  body('title').optional().notEmpty().withMessage('عنوان قرارداد نمی‌تواند خالی باشد؛ عنوان را وارد کنید.'),
  body('titlePersian').optional().notEmpty().withMessage('عنوان فارسی قرارداد نمی‌تواند خالی باشد؛ عنوان را وارد کنید.'),
  body('content').optional().notEmpty().withMessage('متن قرارداد نمی‌تواند خالی باشد؛ مراحل قرارداد را بازبینی کنید.'),
], async (req: any, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'تغییرات قرارداد ذخیره نشد؛ موارد مشخص‌شده را اصلاح کنید.',
        details: errors.array()
      });
    }
    const editOwnership = await assertRequestContractEditOwnership(req, 0);
    if (!editOwnership.ok) {
      return res.status(409).json({ success: false, conflict: editOwnership });
    }

    const updatedContract = await updateContract(req.params.id, req.body, req.user.id, prisma,
      req.body.cancelContract === true ? { cancellationAuthority: {
        canCancelApproved: await userHasCancelAfterApprovalPermission(req.user),
        meta: getRequestEvidence(req),
      } } : {});

    await releaseCommittedContractEditSession(req, 0);
    res.json({
      success: true,
      data: updatedContract
    });
    return;
  } catch (error: any) {
    const creditFailure = knownCustomerCreditFailure(error);
    if (creditFailure) return res.status(creditFailure.status).json(creditFailure.body);
    console.error('Update sales contract error:', error);
    const quantityFailure = contractQuantityFailure(error);
    if (quantityFailure) return res.status(422).json(quantityFailure);
    if (error instanceof ContractPayableTotalError) {
      return res.status(422).json({ success: false, code: error.code, error: error.message,
        expected: error.expected, received: error.received, field: error.field });
    }
    if (error instanceof ContractProductGraphValidationError) {
      return res.status(422).json({
        success: false,
        trackingId: error.trackingId,
        code: error.code,
        error: 'اطلاعات محصولات قرارداد نیاز به بازبینی دارد',
        details: error.issues.map(issue => ({
          code: issue.code,
          causeCode: issue.causeCode,
          sourceProductRowId: issue.sourceProductRowId,
          relatedProductRowIds: issue.relatedProductRowIds,
          rebuildProductRowIds: issue.rebuildProductRowIds,
          path: issue.path[0],
          message: issue.message,
          productRowId: issue.productRowId
        }))
      });
    }
    if (error instanceof ContractPartyIdentityValidationError) {
      return res.status(422).json({ success: false, code: error.code, error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.') });
    }
    if (error instanceof ContractItemSynchronizationError) {
      return res.status(error.status).json({
        success: false,
        code: error.code,
        error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.'),
        ...(error.item ? { details: [{
          code: error.code,
          path: 'products',
          ...error.item,
          message: error.message,
        }] } : {}),
      });
    }
    if (error.message === 'Contract not found') {
      return res.status(404).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.')
      });
    }
    if (
      error.message === 'Access denied' ||
      error.message === 'Contract cannot be modified in current status' ||
      error.message === 'Contract cannot be modified after accounting financial approval'
    ) {
      return res.status(400).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'وضعیت قرارداد اجازه تأیید را نمی‌دهد؛ وضعیت را بررسی کنید.')
      });
    }
    const knownUpdateFailure = knownContractUpdateBusinessFailure(error.message);
    if (knownUpdateFailure) {
      return res.status(knownUpdateFailure.status).json(knownUpdateFailure.body);
    }
    const trackingId = randomUUID();
    console.error('Unexpected update sales contract failure:', { trackingId, error });
    res.status(500).json(unexpectedSalesErrorResponse({
      code: 'SALES_CONTRACT_UPDATE_UNEXPECTED',
      failedAction: 'ذخیره تغییرات قرارداد',
      trackingId,
      preserveInput: true
    }));
    return;
  }
});

// @desc    Approve sales contract
// @route   PUT /api/sales/contracts/:id/approve
// @access  Private/Sales Contract Approve Feature
router.put('/contracts/:id/approve', protect, requireFeatureAccess(FEATURES.SALES_CONTRACTS_APPROVE, FEATURE_PERMISSIONS.EDIT), async (req: any, res: Response) => {
  try {
    const note: string | undefined = req.body?.note;
    const updatedContract = await approveContract(req.params.id, req.user.id, note, req.body?.commercialRevision);

    res.json({
      success: true,
      data: updatedContract
    });
    return;
  } catch (error: any) {
    console.error('Approve sales contract error:', error);
    if (error.message === 'Contract not found') {
      return res.status(404).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.')
      });
    }
    if (error.message === 'Contract cannot be approved in current status') {
      return res.status(400).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.')
      });
    }
    if (['Contract changed concurrently; reload before saving', 'Contract cannot be modified in current status', 'DUTY_SALES_EDIT_EXPIRED'].includes(error.message)) {
      return res.status(409).json({ success: false, error: 'نسخه یا مهلت قرارداد تغییر کرده است؛ صفحه را تازه کنید و وضعیت قرارداد را بررسی کنید.' });
    }
    if (error.message === 'Access denied') return res.status(403).json({ success: false, error: 'اجازه تأیید این قرارداد را ندارید.' });
    return sendUnexpectedSalesFailure(res, error, 'تأیید قرارداد', 'SALES_CONTRACT_APPROVE_UNEXPECTED');
  }
});

// @desc    Print sales contract
// @route   PUT /api/sales/contracts/:id/print
// @access  Private/Sales Contract Print Feature
router.put('/contracts/:id/print', protect, requireFeatureAccess(FEATURES.SALES_CONTRACTS_PRINT, FEATURE_PERMISSIONS.EDIT), async (req: any, res: Response) => {
  try {
    const contract = await prisma.salesContract.findUnique({
      where: { id: req.params.id }
    });

    if (!contract) {
      return res.status(404).json({
        success: false,
        error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.'
      });
    }

    if (contract.isInactive) {
      return res.status(409).json({ success: false, error: 'قرارداد غیرفعال و فقط‌خواندنی است؛ قرارداد فعال را انتخاب کنید.' });
    }

    // Check if user has access to this contract
    if (!validateContractAccess(contract, req.user)) {
      return res.status(403).json({
        success: false,
        error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.'
      });
    }

    const contractWithRelations = await prisma.salesContract.findUnique({
      where: { id: req.params.id },
      include: salesContractPrintableInclude
    });

    if (!contractWithRelations) {
      return res.status(404).json({
        success: false,
        error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.'
      });
    }

    const pdfPath = await generateSalesContractPdf(contractWithRelations);

    const note: string | undefined = req.body?.note;

    await prisma.$transaction(async (tx) => {
      const currentContract = await lockOrdinaryContract(tx, req.params.id);
      if (currentContract.commercialFlowVersion !== contract.commercialFlowVersion
        || (isOrdinaryCommercialFlow(currentContract) ? currentContract.commercialRevision !== contract.commercialRevision
          : currentContract.updatedAt.getTime() !== contract.updatedAt.getTime())) {
        throw new Error('Contract changed concurrently; reload before saving');
      }
      await tx.salesContract.update({
        where: { id: req.params.id },
        data: {
          status: !isOrdinaryCommercialFlow(currentContract) && currentContract.status === 'SIGNED' ? 'PRINTED' : currentContract.status,
          printedAt: new Date(),
          signatures: {
            ...(currentContract.signatures as any || {}),
            print: {
              by: req.user.id,
              at: new Date().toISOString(),
              note: note || null,
              pdfPath
            }
          }
        }
      });
      if (!isOrdinaryCommercialFlow(contract) && (contract.status === 'SIGNED' || contract.status === 'PRINTED')) {
        await snapshotRealizedSale(tx, contract.id, req.user.id, contract.signedAt || new Date());
      }
    });

    const updatedContract = await prisma.salesContract.findUniqueOrThrow({
      where: { id: req.params.id },
      include: {
        customer: {
          include: {
            primaryContact: true
          }
        },
        department: true,
        template: true,
        createdByUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
          }
        },
        approvedByUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
          }
        },
        signedByUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
          }
        }
      }
    });

    res.json({
      success: true,
      data: updatedContract
    });
    return;
  } catch (error: any) {
    console.error('Print sales contract error:', error);
    if (error.message === 'Contract changed concurrently; reload before saving') return res.status(409).json({ success: false, error: 'نسخه قرارداد تغییر کرده است؛ صفحه را تازه کنید و دوباره چاپ بگیرید.' });
    res.status(500).json({
      success: false,
      error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
    });
    return;
  }
});

// @desc    Reject sales contract
// @route   PUT /api/sales/contracts/:id/reject
// @access  Private/Sales Contract Reject Feature
router.put('/contracts/:id/reject', protect, requireFeatureAccess(FEATURES.SALES_CONTRACTS_REJECT, FEATURE_PERMISSIONS.EDIT), async (req: any, res: Response) => {
  try {
    const note: string | undefined = req.body?.note;
    const updatedContract = await rejectContract(req.params.id, req.user.id, note);

    res.json({
      success: true,
      data: updatedContract
    });
    return;
  } catch (error: any) {
    console.error('Reject sales contract error:', error);
    if (error.message === 'Contract not found') {
      return res.status(404).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.')
      });
    }
    if (error.message === 'Contract cannot be rejected in current status') {
      return res.status(400).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'وضعیت قرارداد اجازه رد را نمی‌دهد؛ وضعیت را بررسی کنید.')
      });
    }
    return sendUnexpectedSalesFailure(res, error, 'رد قرارداد', 'SALES_CONTRACT_REJECT_UNEXPECTED');
  }
});

// @desc    Sign sales contract
// @route   PUT /api/sales/contracts/:id/sign
// @access  Private/Sales Contract Sign Feature
router.put('/contracts/:id/sign', protect, requireFeatureAccess(FEATURES.SALES_CONTRACTS_SIGN, FEATURE_PERMISSIONS.EDIT), async (req: any, res: Response) => {
  try {
    const contract = await prisma.salesContract.findUnique({
      where: { id: req.params.id }
    });

    if (!contract) {
      return res.status(404).json({
        success: false,
        error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.'
      });
    }
    if (isOrdinaryCommercialFlow(contract)) {
      return res.status(409).json({ success: false, error: 'امضا با پذیرش مشتری ثبت می‌شود؛ تأیید فروش را با علامت تأیید انجام دهید.' });
    }

    if (contract.isInactive) {
      return res.status(409).json({ success: false, error: 'قرارداد غیرفعال و فقط‌خواندنی است؛ قرارداد فعال را انتخاب کنید.' });
    }

    // Check if user has access to this contract
    if (!validateContractAccess(contract, req.user)) {
      return res.status(403).json({
        success: false,
        error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.'
      });
    }

    if (contract.status !== 'APPROVED') {
      return res.status(400).json({
        success: false,
        error: 'قرارداد هنوز تأیید نشده است؛ ابتدا تأیید قرارداد را کامل کنید.'
      });
    }

    const note: string | undefined = req.body?.note;

    const signedAt = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "sales_contracts" WHERE "id" = ${req.params.id} FOR UPDATE
      `);
      const lockedContract = await tx.salesContract.findUnique({ where: { id: req.params.id } });
      if (lockedContract && isOrdinaryCommercialFlow(lockedContract)) {
        throw new ApprovedPricingEvidenceError('Contract changed before finalization');
      }
      if (!lockedContract || lockedContract.isInactive || lockedContract.status !== 'APPROVED') {
        throw new ApprovedPricingEvidenceError('Contract changed before finalization');
      }
      if (!validateContractAccess(lockedContract, req.user)) {
        throw new ApprovedPricingEvidenceError('Contract access changed before finalization');
      }
      await assertContractQuantityEvidenceReadyForFinalization(tx, lockedContract.id);
      const signed = await tx.salesContract.updateMany({
        where: { id: req.params.id, status: 'APPROVED', updatedAt: lockedContract.updatedAt },
        data: {
          status: 'SIGNED',
          signedBy: req.user.id,
          signedAt,
          signatures: {
            ...(lockedContract.signatures as any || {}),
            sign: {
              by: req.user.id,
              at: signedAt.toISOString(),
              note: note || null
            }
          }
        }
      });
      if (signed.count !== 1) throw new ApprovedPricingEvidenceError('Contract changed during finalization');
      await snapshotRealizedSale(tx, lockedContract.id, req.user.id, signedAt);
    });

    const updatedContract = await prisma.salesContract.findUniqueOrThrow({
      where: { id: req.params.id },
      include: {
        customer: {
          include: {
            primaryContact: true
          }
        },
        department: true,
        template: true,
        createdByUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
          }
        },
        approvedByUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
          }
        },
        signedByUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
          }
        }
      }
    });

    res.json({
      success: true,
      data: updatedContract
    });
    return;
  } catch (error) {
    console.error('Sign sales contract error:', error);
    if (asApprovedPricingEvidenceError(error)) {
      res.status(409).json({
        success: false,
        error: 'ثبت نهایی انجام نشد؛ دوباره تلاش کنید'
      });
      return;
    }
    res.status(500).json({
      success: false,
      error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
    });
    return;
  }
});

router.put(
  '/contracts/:id/responsible-seller',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.ADMIN),
  [
    body('sellerId').isString().trim().notEmpty().withMessage('فروشنده مسئول جدید الزامی است'),
    body('reason').optional().isString().trim().isLength({ max: 1000 })
  ],
  async (req: any, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'اطلاعات واردشده کامل یا معتبر نیست؛ موارد مشخص‌شده را اصلاح کنید.', details: errors.array() });
    try {
      const contract = await prisma.salesContract.findUnique({ where: { id: req.params.id }, select: { departmentId: true, isInactive: true } });
      if (!contract) return res.status(404).json({ success: false, error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.' });
      if (contract.isInactive) return res.status(409).json({ success: false, error: 'قرارداد غیرفعال و فقط‌خواندنی است؛ قرارداد فعال را انتخاب کنید.' });
      if (req.user.role !== 'ADMIN' && contract.departmentId !== req.user.departmentId) {
        return res.status(403).json({ success: false, error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.' });
      }
      const updated = await reassignContractSeller(prisma, {
        contractId: req.params.id,
        nextSellerId: req.body.sellerId,
        actorId: req.user.id,
        reason: req.body.reason
      });
      return res.json({ success: true, data: updated });
    } catch (error: any) {
      return res.status(400).json({ success: false, error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.') });
    }
  }
);

router.put(
  '/contracts/:id/legacy-realized-credit',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.ADMIN),
  [
    body('sellerId').notEmpty().withMessage('فروشنده فروش قطعی الزامی است'),
    body('reason').trim().notEmpty().withMessage('دلیل انتساب تاریخی الزامی است')
  ],
  async (req: any, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'اطلاعات واردشده کامل یا معتبر نیست؛ موارد مشخص‌شده را اصلاح کنید.', details: errors.array() });
    try {
      const contract = await prisma.salesContract.findUnique({ where: { id: req.params.id }, select: { departmentId: true, isInactive: true } });
      if (!contract) return res.status(404).json({ success: false, error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.' });
      if (contract.isInactive) return res.status(409).json({ success: false, error: 'قرارداد غیرفعال و فقط‌خواندنی است؛ قرارداد فعال را انتخاب کنید.' });
      if (req.user.role !== 'ADMIN' && contract.departmentId !== req.user.departmentId) {
        return res.status(403).json({ success: false, error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.' });
      }
      const updated = await assignLegacyRealizedCredit(prisma, {
        contractId: req.params.id,
        sellerId: req.body.sellerId,
        actorId: req.user.id,
        reason: req.body.reason
      });
      return res.json({ success: true, data: updated });
    } catch (error: any) {
      return res.status(400).json({ success: false, error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.') });
    }
  }
);

// ==================== SALES DASHBOARD ====================

// @desc    Get sales dashboard statistics
// @route   GET /api/sales/dashboard/stats
// @access  Private/Sales Workspace
router.get('/dashboard/stats', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.SALES_DASHBOARD_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response) => {
  try {
    // Build where clause based on user role and department
    let whereClause: any = { isInactive: false };
    
    if (req.user.role !== 'ADMIN' && req.user.departmentId) {
      Object.assign(whereClause, salesContractAccessWhere(req.user));
    }

    const [
      totalContracts,
      signedContracts,
      pendingContracts,
      totalRevenue,
      recentContracts
    ] = await Promise.all([
      prisma.salesContract.count({ where: whereClause }),
      prisma.salesContract.count({ where: { ...whereClause, status: 'SIGNED' } }),
      prisma.salesContract.count({ where: { ...whereClause, status: 'PENDING_APPROVAL' } }),
      prisma.salesContract.aggregate({
        where: { ...whereClause, status: 'SIGNED' },
        _sum: { totalAmount: true }
      }),
      prisma.salesContract.findMany({
        where: whereClause,
        take: 5,
        orderBy: { createdAt: 'desc' },
        include: {
          customer: {
            select: {
              companyName: true,
              primaryContact: {
                select: {
                  firstName: true,
                  lastName: true
                }
              }
            }
          },
          createdByUser: {
            select: {
              firstName: true,
              lastName: true
            }
          }
        }
      })
    ]);

    const averageContractValue = signedContracts > 0
      ? Math.round(Number(totalRevenue._sum.totalAmount || 0) / signedContracts)
      : 0;

    res.json({
      success: true,
      data: {
        contracts: {
          total: totalContracts,
          signed: signedContracts,
          pending: pendingContracts,
          draft: 0, // We'll need to calculate this
          approved: 0, // We'll need to calculate this
          printed: 0, // We'll need to calculate this
          cancelled: 0, // We'll need to calculate this
          expired: 0 // We'll need to calculate this
        },
        revenue: {
          total: Number(totalRevenue._sum.totalAmount || 0),
          average: averageContractValue,
          completionRate: totalContracts > 0 ? Math.round((signedContracts / totalContracts) * 100) : 0
        },
        recentContracts
      }
    });
  } catch (error) {
    console.error('Get sales dashboard error:', error);
    res.status(500).json({
      success: false,
      error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
    });
  }
});

// @desc    Get sales dashboard (alias for /dashboard/stats)
// @route   GET /api/sales/dashboard
// @access  Private/Sales Workspace
router.get('/dashboard', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.SALES_DASHBOARD_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response) => {
  try {
    // Build where clause based on user role and department
    let whereClause: any = { isInactive: false };
    
    if (req.user.role !== 'ADMIN' && req.user.departmentId) {
      Object.assign(whereClause, salesContractAccessWhere(req.user));
    }

    const [
      totalContracts,
      signedContracts,
      pendingContracts,
      totalRevenue,
      recentContracts
    ] = await Promise.all([
      prisma.salesContract.count({ where: whereClause }),
      prisma.salesContract.count({ where: { ...whereClause, status: 'SIGNED' } }),
      prisma.salesContract.count({ where: { ...whereClause, status: 'PENDING_APPROVAL' } }),
      prisma.salesContract.aggregate({
        where: { ...whereClause, status: 'SIGNED' },
        _sum: { totalAmount: true }
      }),
      prisma.salesContract.findMany({
        where: whereClause,
        take: 5,
        orderBy: { createdAt: 'desc' },
        include: {
          customer: {
            select: {
              companyName: true,
              primaryContact: {
                select: {
                  firstName: true,
                  lastName: true
                }
              }
            }
          },
          createdByUser: {
            select: {
              firstName: true,
              lastName: true
            }
          }
        }
      })
    ]);

    const averageContractValue = signedContracts > 0
      ? Math.round(Number(totalRevenue._sum.totalAmount || 0) / signedContracts)
      : 0;

    res.json({
      success: true,
      data: {
        contracts: {
          total: totalContracts,
          signed: signedContracts,
          pending: pendingContracts,
          draft: 0, // We'll need to calculate this
          approved: 0, // We'll need to calculate this
          printed: 0, // We'll need to calculate this
          cancelled: 0, // We'll need to calculate this
          expired: 0 // We'll need to calculate this
        },
        revenue: {
          total: Number(totalRevenue._sum.totalAmount || 0),
          average: averageContractValue,
          completionRate: totalContracts > 0 ? Math.round((signedContracts / totalContracts) * 100) : 0
        },
        recentContracts
      }
    });
  } catch (error) {
    console.error('Get sales dashboard error:', error);
    res.status(500).json({
      success: false,
      error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
    });
  }
});

// ==================== DELIVERY MANAGEMENT ====================

// @desc    Get deliveries for a contract
// @route   GET /api/sales/contracts/:contractId/deliveries
// @access  Private/Sales Workspace
router.get('/contracts/:contractId/deliveries', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.SALES_DELIVERIES_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response) => {
  try {
    const deliveries = await getDeliveries(req.params.contractId, req.user.id);

    res.json({
      success: true,
      data: deliveries
    });
    return;
  } catch (error: any) {
    console.error('Get deliveries error:', error);
    if (error.message === 'Contract not found' || error.message === 'User not found') {
      return res.status(404).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.')
      });
    }
    if (error.message === 'Access denied') {
      return res.status(403).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.')
      });
    }
    return res.status(500).json({
      success: false,
      error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
    });
  }
});

// @desc    Create new delivery
// @route   POST /api/sales/contracts/:contractId/deliveries
// @access  Private/Sales Workspace
router.post('/contracts/:contractId/deliveries', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.SALES_DELIVERIES_CREATE, FEATURE_PERMISSIONS.EDIT), [
  body('deliveryDate').notEmpty().withMessage('تاریخ تحویل را انتخاب کنید.'),
  body('deliveryAddress').notEmpty().withMessage('نشانی تحویل را وارد کنید.'),
  body('products').isArray().withMessage('حداقل یک محصول برای تحویل انتخاب کنید.'),
], async (req: any, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'اطلاعات واردشده کامل یا معتبر نیست؛ موارد مشخص‌شده را اصلاح کنید.',
        details: errors.array()
      });
    }

    const { deliveryDate, deliveryAddress, driver, vehicle, notes, products } = req.body;

    const delivery = await createDelivery(req.params.contractId, {
      deliveryDate,
      deliveryAddress,
      driver,
      vehicle,
      notes,
      products
    }, req.user.id);

    res.status(201).json({
      success: true,
      data: delivery
    });
    return;
  } catch (error: any) {
    console.error('Create delivery error:', error);
    if (error.message === 'تغییر اقلام، پرداخت یا تحویل این قرارداد باید از ویرایش کامل قرارداد انجام شود.') return res.status(409).json({ success: false, code: 'CONTRACT_GRAPH_REQUIRES_ATOMIC_EDIT', error: error.message });
    if (error.message === 'Contract not found' || error.message === 'User not found') {
      return res.status(404).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.')
      });
    }
    if (error.message === 'Access denied') {
      return res.status(403).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.')
      });
    }
    if (error.message === 'Contract is inactive') {
      return res.status(409).json({ success: false, error: 'قرارداد غیرفعال است و تحویل جدید برای آن ثبت نمی‌شود' });
    }
    res.status(500).json({
      success: false,
      error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
    });
    return;
  }
});

// ==================== PAYMENT MANAGEMENT ====================

// @desc    Get payments for a contract
// @route   GET /api/sales/contracts/:contractId/payments
// @access  Private/Sales Workspace
router.get('/contracts/:contractId/payments', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.SALES_PAYMENTS_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response) => {
  try {
    const payments = await getPayments(req.params.contractId, req.user.id);

    res.json({
      success: true,
      data: payments
    });
    return;
  } catch (error: any) {
    console.error('Get payments error:', error);
    if (error.message === 'Contract not found' || error.message === 'User not found') {
      return res.status(404).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.')
      });
    }
    if (error.message === 'Access denied') {
      return res.status(403).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.')
      });
    }
    return res.status(500).json({
      success: false,
      error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
    });
  }
});

// @desc    Create new payment
// @route   POST /api/sales/contracts/:contractId/payments
// @access  Private/Sales Workspace
router.post('/contracts/:contractId/payments', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.SALES_PAYMENTS_CREATE, FEATURE_PERMISSIONS.EDIT), [
  body('paymentMethod').isIn(['CASH', 'RECEIPT', 'CHECK']).withMessage('روش پرداخت معتبر را انتخاب کنید.'),
  body('totalAmount').isDecimal().withMessage('مبلغ کل پرداخت را به‌صورت عدد وارد کنید.'),
  body('paymentDate').optional().isISO8601().withMessage('تاریخ پرداخت معتبر را انتخاب کنید.'),
  body('checkNumber').optional().isString().withMessage('شماره چک را به‌صورت متن وارد کنید.'),
  body('checkOwnerName').optional().isString().withMessage('نام صاحب چک را به‌صورت متن وارد کنید.'),
  body('handoverDate').optional().isISO8601().withMessage('تاریخ تحویل معتبر را انتخاب کنید.'),
  body('cashType').optional().isString().withMessage('نوع وجه نقد را انتخاب کنید.'),
  body('status').optional().isIn(['PENDING', 'PARTIAL', 'COMPLETED', 'CANCELLED']).withMessage('وضعیت معتبر پرداخت را انتخاب کنید.'),
  body('installments').optional().isArray().withMessage('فهرست اقساط را دوباره بررسی کنید.'),
], async (req: any, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'اطلاعات پرداخت کامل یا معتبر نیست؛ موارد مشخص‌شده را اصلاح کنید.',
        details: errors.array()
      });
    }

    const { paymentMethod, totalAmount, currency, nationalCode, notes, installments, paymentDate, checkNumber, checkOwnerName, handoverDate, cashType, status } = req.body;

    const payment = await createPayment(req.params.contractId, {
      paymentMethod,
      totalAmount: parseFloat(totalAmount),
      currency,
      paymentDate,
      checkNumber,
      checkOwnerName,
      handoverDate,
      cashType,
      nationalCode,
      notes,
      status,
      installments
    }, req.user.id);

    res.status(201).json({
      success: true,
      data: payment
    });
    return;
  } catch (error: any) {
    console.error('Create payment error:', error);
    if (error.message === 'تغییر اقلام، پرداخت یا تحویل این قرارداد باید از ویرایش کامل قرارداد انجام شود.') return res.status(409).json({ success: false, code: 'CONTRACT_GRAPH_REQUIRES_ATOMIC_EDIT', error: error.message });
    if (error.message === 'Contract not found' || error.message === 'User not found') {
      return res.status(404).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'قرارداد یا کاربر مرتبط پیدا نشد؛ صفحه را تازه‌سازی کنید.')
      });
    }
    if (error.message === 'Access denied') {
      return res.status(403).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'اجازه ثبت پرداخت را ندارید؛ به صفحه قرارداد برگردید.')
      });
    }
    if (error.message === 'Contract is inactive') {
      return res.status(409).json({ success: false, error: 'قرارداد غیرفعال است و پرداخت فروش جدید برای آن ثبت نمی‌شود' });
    }
    if (error.message === 'Check number is required for check payments' || error.message === 'Cash type is required for cash payments') {
      return res.status(400).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'اطلاعات پرداخت کامل نیست؛ فیلدهای مشخص‌شده را اصلاح کنید.')
      });
    }
    return sendUnexpectedSalesFailure(res, error, 'ثبت پرداخت قرارداد', 'SALES_PAYMENT_CREATE_UNEXPECTED', true);
  }
});

// @desc    Send contract to customer for digital confirmation
// @route   POST /api/sales/contracts/:contractId/send-for-confirmation
// @access  Private/Sales Workspace
router.post(
  '/contracts/:contractId/send-for-confirmation',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.SALES_VERIFICATION_SEND, FEATURE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const contractId = req.params.contractId;
      const contract = await prisma.salesContract.findUnique({
        where: { id: contractId }
      });

      if (!contract) {
        return res.status(404).json({
          success: false,
          error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.'
        });
      }

      if (contract.isInactive) {
        return res.status(409).json({ success: false, error: 'قرارداد غیرفعال و فقط‌خواندنی است؛ قرارداد فعال را انتخاب کنید.' });
      }

      if (!validateContractAccess(contract, req.user)) {
        return res.status(403).json({
          success: false,
          error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.'
        });
      }

      const result = await contractConfirmationService.sendForConfirmation({
        contractId,
        requestedBy: req.user.id,
        resend: false,
        meta: getRequestEvidence(req)
      });

      if (!result.success) {
        return res.status(400).json({
          success: false,
          error: result.error || 'Failed to send confirmation'
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Confirmation SMS sent successfully',
        data: result.data
      });
    } catch (error) {
      console.error('Send for confirmation error:', error);
      return res.status(500).json({
        success: false,
        error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
      });
    }
  }
);

// @desc    Resend confirmation for contract
// @route   POST /api/sales/contracts/:contractId/resend-confirmation
// @access  Private/Sales Workspace
router.post(
  '/contracts/:contractId/resend-confirmation',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.SALES_VERIFICATION_SEND, FEATURE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const contractId = req.params.contractId;
      const contract = await prisma.salesContract.findUnique({
        where: { id: contractId }
      });

      if (!contract) {
        return res.status(404).json({
          success: false,
          error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.'
        });
      }

      if (contract.isInactive) {
        return res.status(409).json({ success: false, error: 'قرارداد غیرفعال و فقط‌خواندنی است؛ قرارداد فعال را انتخاب کنید.' });
      }

      if (!validateContractAccess(contract, req.user)) {
        return res.status(403).json({
          success: false,
          error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.'
        });
      }

      const result = await contractConfirmationService.sendForConfirmation({
        contractId,
        requestedBy: req.user.id,
        resend: true,
        recipientPhoneNumber: req.body?.phoneNumber,
        meta: getRequestEvidence(req)
      });

      if (!result.success) {
        return res.status(400).json({
          success: false,
          error: result.error || 'Failed to resend confirmation'
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Confirmation SMS resent successfully',
        data: result.data
      });
    } catch (error) {
      console.error('Resend confirmation error:', error);
      return res.status(500).json({
        success: false,
        error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
      });
    }
  }
);

// The send dialog uses send authority; viewing verification timing is a
// separate permission and must not prevent an authorized seller from sending.
router.get('/contracts/:contractId/confirmation-recipients', protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.SALES_VERIFICATION_SEND, FEATURE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const contract = await prisma.salesContract.findUnique({ where: { id: req.params.contractId } });
      if (!contract) return res.status(404).json({ success: false, error: 'قرارداد پیدا نشد.' });
      if (!validateContractAccess(contract, req.user)) {
        return res.status(403).json({ success: false, error: 'اجازه انجام این عملیات را ندارید.' });
      }
      const result = await contractConfirmationService.getConfirmationStatus(contract.id);
      if (!result.success || !result.data) return res.status(400).json({ success: false, error: result.error });
      const { availablePhoneNumbers, defaultPhoneNumber, phoneNumber, sessionStatus } = result.data;
      return res.json({ success: true, data: { availablePhoneNumbers, defaultPhoneNumber, phoneNumber, sessionStatus } });
    } catch {
      return res.status(500).json({ success: false, error: 'دریافت شماره‌های مشتری انجام نشد؛ دوباره تلاش کنید.' });
    }
  });

const cancellationNoticeAuthority = async (tx: Prisma.TransactionClient, req: any) => {
  const contract = await tx.salesContract.findUnique({ where: { id: req.params.contractId } });
  if (!contract || !validateContractAccess(contract, req.user)
    || !await canPartnerReadSalesContract(prisma, { userId: req.user.id, role: req.user.role, contractId: contract.id })) {
    throw new Error('قرارداد در دسترس نیست.');
  }
  if (contract.partnerCaseId) {
    const decision = await authorizePartnerSalesCaseRead(tx, {
      actorId: req.user.id, caseId: contract.partnerCaseId, correlationId: randomUUID(),
    });
    if (!decision.ok) throw new Error('اجازه مشاهده این پرونده را ندارید.');
    const output = await createAuditedPartnerAuthorization(tx, { actorId: req.user.id, purpose: 'CUSTOMER_OUTPUT', channel: 'API' },
      { correlationId: randomUUID() }).authorize('CUSTOMER_OUTPUT', { kind: 'CASE', id: contract.partnerCaseId });
    return output.ok;
  }
  const access = await resolveNarrowFeatureAccess(tx, { userId: req.user.id, role: req.user.role,
    workspace: WORKSPACES.SALES, feature: FEATURES.SALES_VERIFICATION_SEND, requiredPermission: 'edit' });
  const effective = await getEffectiveUserAccess(tx, { userId: req.user.id, userRole: req.user.role });
  return access.allowed && effective.workspaces.some(workspace => workspace.workspace === WORKSPACES.SALES
    && ['edit', 'admin'].includes(workspace.permission));
};

router.get('/contracts/:contractId/cancellation-notice', protect, requireSalesDetailRead, async (req: any, res: Response) => {
  try {
    const data = await prisma.$transaction(async tx => {
      const canSend = await cancellationNoticeAuthority(tx, req);
      const notice = await readContractCancellationNotice(tx, req.params.contractId);
      return notice ? { ...notice, canRetry: canSend && notice.canRetry } : null;
    });
    return res.json({ success: true, data });
  } catch {
    return res.status(403).json({ success: false, error: 'اطلاع‌رسانی این قرارداد در دسترس نیست.' });
  }
});

router.post('/contracts/:contractId/cancellation-notice/retry', protect,
  requireSalesDetailRead,
  async (req: any, res: Response) => {
    try {
      const data = await prisma.$transaction(async tx => {
        if (!await cancellationNoticeAuthority(tx, req)) throw new Error('اجازه ارسال پیامک را ندارید.');
        return retryContractCancellationNotice(tx, { contractId: req.params.contractId,
          actorId: req.user.id, phoneNumber: typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber : undefined });
      });
      return res.json({ success: true, data });
    } catch (error) {
      return res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'درخواست ارسال انجام نشد.' });
    }
  });

// @desc    Get contract confirmation status
// @route   GET /api/sales/contracts/:contractId/confirmation-status
// @access  Private/Sales Workspace
router.get(
  '/contracts/:contractId/confirmation-status',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW),
  requireFeatureAccess(FEATURES.SALES_VERIFICATION_TIME, FEATURE_PERMISSIONS.VIEW),
  async (req: any, res: Response) => {
    try {
      const contractId = req.params.contractId;
      const contract = await prisma.salesContract.findUnique({
        where: { id: contractId }
      });

      if (!contract) {
        return res.status(404).json({
          success: false,
          error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.'
        });
      }

      if (!validateContractAccess(contract, req.user)) {
        return res.status(403).json({
          success: false,
          error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.'
        });
      }

      const result = await contractConfirmationService.getConfirmationStatus(contractId);
      if (!result.success) {
        return res.status(400).json({
          success: false,
          error: result.error
        });
      }

      return res.status(200).json({
        success: true,
        data: result.data
      });
    } catch (error) {
      console.error('Get confirmation status error:', error);
      return res.status(500).json({
        success: false,
        error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
      });
    }
  }
);

// @desc    Cancel contract (approval-sensitive policy)
// @route   POST /api/sales/contracts/:contractId/cancel
// @access  Private/Sales Workspace
router.post(
  '/contracts/:contractId/cancel',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.SALES_CONTRACTS_DELETE, FEATURE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const contractId = req.params.contractId;
      const contract = await prisma.salesContract.findUnique({
        where: { id: contractId }
      });

      if (!contract) {
        return res.status(404).json({
          success: false,
          error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.'
        });
      }

      if (contract.isInactive) {
        return res.status(409).json({ success: false, error: 'قرارداد غیرفعال و فقط‌خواندنی است؛ قرارداد فعال را انتخاب کنید.' });
      }

      if (!validateContractAccess(contract, req.user)) {
        return res.status(403).json({
          success: false,
          error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.'
        });
      }

      const canCancelApproved = await userHasCancelAfterApprovalPermission(req.user);
      const result = await contractConfirmationService.cancelContract({
        contractId,
        requestedBy: req.user.id,
        canCancelApproved,
        meta: getRequestEvidence(req)
      });

      if (!result.success) {
        return res.status(400).json({
          success: false,
          error: result.error
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Contract cancelled successfully',
        data: result.data
      });
    } catch (error) {
      console.error('Cancel contract error:', error);
      return res.status(500).json({
        success: false,
        error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
      });
    }
  }
);

// @desc    Reactivate a contract cancelled from the sales editor
// @route   POST /api/sales/contracts/:contractId/reactivate
// @access  Private/Sales Workspace
router.post(
  '/contracts/:contractId/reactivate',
  protect,
  requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.SALES_CONTRACTS_EDIT, FEATURE_PERMISSIONS.EDIT),
  async (req: any, res: Response) => {
    try {
      const contract = await prisma.salesContract.findUnique({
        where: { id: req.params.contractId }
      });
      if (!contract) {
        return res.status(404).json({
          success: false,
          error: 'قرارداد پیدا نشد؛ به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.'
        });
      }
      if (contract.isInactive) {
        return res.status(409).json({
          success: false,
          error: 'قرارداد غیرفعال و فقط‌خواندنی است؛ قرارداد فعال را انتخاب کنید.'
        });
      }
      if (!validateContractAccess(contract, req.user)) {
        return res.status(403).json({
          success: false,
          error: 'اجازه انجام این عملیات را ندارید؛ به صفحه قبل برگردید.'
        });
      }

      if (typeof req.body.reason !== 'string' || !Number.isInteger(req.body.expectedRevision)) {
        return res.status(400).json({ success: false, error: 'دلیل فعال‌سازی را وارد کنید و نسخه قرارداد را بازبینی کنید.' });
      }
      const result = await reactivateOrdinaryContract(prisma, { contractId: contract.id,
        actorId: req.user.id, reason: req.body.reason, expectedRevision: req.body.expectedRevision, meta: getRequestEvidence(req) });
      return res.status(200).json({
        success: true,
        message: 'Contract reactivated successfully',
        data: result
      });
    } catch (error) {
      console.error('Reactivate contract error:', error);
      if (!(error instanceof OrdinaryContractReactivationError)) return sendUnexpectedSalesFailure(res, error, 'فعال‌سازی قرارداد', 'SALES_REACTIVATION_UNEXPECTED');
      return res.status(409).json({
        success: false,
        error: error.message
      });
    }
  }
);

// @desc    Create contract item
// @route   POST /api/sales/contracts/:contractId/items
// @access  Private/Sales Workspace
router.post('/contracts/:contractId/items', protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.SALES_CONTRACT_ITEMS_CREATE, FEATURE_PERMISSIONS.EDIT), [
  body('productId').notEmpty().withMessage('محصول را انتخاب کنید.'),
  body('quantity').isNumeric().withMessage('مقدار محصول را به‌صورت عدد وارد کنید.'),
  body('unitPrice').isNumeric().withMessage('قیمت واحد را به‌صورت عدد وارد کنید.'),
  body('totalPrice').isNumeric().withMessage('مبلغ کل ردیف را به‌صورت عدد وارد کنید.'),
], async (req: any, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'اطلاعات واردشده کامل یا معتبر نیست؛ موارد مشخص‌شده را اصلاح کنید.',
        details: errors.array()
      });
    }

    const { productId, quantity, unitPrice, totalPrice, description, isMandatory, mandatoryPercentage, originalTotalPrice, stairSystemId, stairPartType, productType } = req.body;
    
    const contractItem = await createContractItem(req.params.contractId, {
      productId,
      productType,
      quantity: parseFloat(quantity),
      unitPrice: parseFloat(unitPrice),
      totalPrice: parseFloat(totalPrice),
      description,
      isMandatory,
      mandatoryPercentage: mandatoryPercentage ? parseFloat(mandatoryPercentage) : undefined,
      originalTotalPrice: originalTotalPrice ? parseFloat(originalTotalPrice) : undefined,
      stairSystemId,
      stairPartType
    }, req.user.id);

    res.status(201).json({
      success: true,
      data: contractItem
    });
    return;
  } catch (error: any) {
    console.error('Create contract item error:', error);
    if (error.message === 'تغییر اقلام، پرداخت یا تحویل این قرارداد باید از ویرایش کامل قرارداد انجام شود.') return res.status(409).json({ success: false, code: 'CONTRACT_GRAPH_REQUIRES_ATOMIC_EDIT', error: error.message });
    if (error.message === 'Contract not found' || error.message === 'User not found') {
      return res.status(404).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.')
      });
    }
    if (error.message === 'Access denied') {
      return res.status(403).json({
        success: false,
        error: salesBusinessErrorMessage(error.message, 'این عملیات فروش انجام نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.')
      });
    }
    if (error.message === 'Contract is inactive') {
      return res.status(409).json({ success: false, error: 'قرارداد غیرفعال و فقط‌خواندنی است؛ قرارداد فعال را انتخاب کنید.' });
    }
    res.status(500).json({
      success: false,
      error: 'این عملیات فروش انجام نشد؛ دوباره تلاش کنید.'
    });
    return;
  }
});

router.use('/reports', salesReportsRouter);
router.use('/commitments', sellerCommitmentsRouter);

export default router;
