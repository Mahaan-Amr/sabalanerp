import express, { type NextFunction, type Response } from 'express';
import crypto from 'crypto';
import path from 'path';
import { createHrHiringUpload } from '../services/hrFileRuntime';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { protect, type AuthRequest } from '../middleware/auth';
import { enforceMutationIdempotency } from '../middleware/idempotency';
import { requireHrFeature } from '../middleware/hrAuthorization';
import {
  formatCrossWorkspaceDutyDeadlineTehran,
  claimCrossWorkspaceDuty,
  listEligibleCrossWorkspaceDutyAssignees,
  reassignCrossWorkspaceDuty,
  respondToCrossWorkspaceDuty,
} from '../services/crossWorkspaceDutyModule';
import {
  crossWorkspaceDutyDestinationCode,
  getCrossWorkspaceDutyDetail,
  getCrossWorkspaceDutySummary,
  listCrossWorkspaceDuties,
  listCrossWorkspaceDutyHistoryPage,
  markCrossWorkspaceDutyHistorySeen,
  markCrossWorkspaceDutyAvailableSeen,
} from '../services/crossWorkspaceDutyInbox';
import {
  HR_HIRING_ALLOWED_MIME, HR_HIRING_STORAGE_DIR,
  safeHiringStoragePath, sha256File, validateHiringFileSignature,
} from '../services/hrHiringFileStorage';
import {
  recordHrHiringCollateralOriginalReturn,
  recordHrHiringCollateralReceipt,
} from '../services/crossWorkspaceDutyAdapters/hrHiringFinanceDutyAdapter';
import { normalizeHiringRial } from '../services/hrApplicantExperience';
import { parseCollateralReceiptDate } from '../services/hrCollateralReceiptDate';
import { ensureCandidatePersonnelIdentityConsistent } from '../services/hrCandidatePersonnelIdentityConflict';

const router = express.Router();
const hiringFinanceUpload = createHrHiringUpload({
  storage: {
    destination: (_req, _file, callback) => callback(null, HR_HIRING_STORAGE_DIR),
    filename: (_req, file, callback) => callback(null, `${Date.now()}-${crypto.randomBytes(16).toString('hex')}${path.extname(file.originalname).toLowerCase()}`),
  },
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => callback(null, HR_HIRING_ALLOWED_MIME.has(file.mimetype)),
});
const manageHrWork = requireHrFeature('HR_WORK_MANAGEMENT', 'EDIT');
const dutyOperationalMessage = (code: string) => ({
  SEPARATION_OF_DUTIES_CONFLICT: 'تفکیک وظایف این نوع درخواست اجازه اقدام توسط ثبت‌کننده را نمی‌دهد.',
  REASON_REQUIRED: 'برای رد، بازگرداندن یا واگذاری مجدد، دلیل کوتاه و روشن وارد کنید.',
  DUTY_LOADING_CANCELLATION_CHANGED: 'اسناد یا وضعیت خروج بارگیری تغییر کرده است. اگر درخواست قابل انجام نیست، آن را با ذکر دلیل رد کنید تا لجستیک بتواند دوباره بررسی کند.',
  DUTY_ALREADY_DECIDED: 'این درخواست لحظاتی پیش توسط کاربر دیگری تعیین تکلیف شد.',
  DUTY_ALREADY_CLAIMED: 'این وظیفه قبلاً توسط کاربر دیگری دریافت شده است. فهرست را به‌روزرسانی کنید.',
  DUTY_CLAIM_CONFLICT: 'دریافت وظیفه متوقف شد؛ وضعیت آن هم‌زمان تغییر کرده است. فهرست را به‌روزرسانی کنید.',
  SOURCE_STATE_CHANGED: 'وضعیت درخواست اصلاح تغییر کرده است. فهرست را به‌روزرسانی و از مرحله جاری ادامه دهید.',
  DUTY_SALES_EDIT_EXPIRED: 'مهلت اصلاح پایان یافته؛ درخواست به حسابداری ارجاع شد.',
  DUTY_CORRECTION_FINANCIAL_WORKFLOW_INCOMPLETE: 'بستن درخواست ممکن نیست؛ رسیدگی مالی وابسته را در پرونده حسابداری تکمیل کنید و دوباره بررسی کنید.',
  CONTRACT_INACTIVE: 'تصمیم‌گیری متوقف شد؛ قرارداد غیرفعال است. مدیر مجاز باید ابتدا آن را از مسیر رسمی فعال‌سازی مجدد بازگرداند.',
  RESPONSIBLE_SELLER_REQUIRED: 'تأیید اصلاح متوقف شد؛ فروشنده مسئول قرارداد مشخص نیست. مدیر فروش باید ابتدا مسئول قرارداد را تعیین کند.',
  DUTY_HISTORY_SEEN_THROUGH_REQUIRED: 'ثبت مشاهده تاریخچه انجام نشد؛ صفحه را دوباره باز کنید.',
  COLLATERAL_RECEIPT_DATE_ISO_REQUIRED: 'تاریخ دریافت باید با تقویم شمسی انتخاب و در مرز API به تاریخ ISO تبدیل شود.',
  COLLATERAL_RECEIPT_DATE_INVALID: 'تاریخ دریافت معتبر نیست.',
  COLLATERAL_RECEIPT_DATE_FUTURE: 'تاریخ دریافت نمی‌تواند در آینده باشد.',
}[code] || 'عملیات وظیفه متوقف شد. صفحه را به‌روزرسانی کنید و در صورت تکرار با مدیر همان فضای کاری تماس بگیرید.');
const asyncHandler = (
  handler: (req: AuthRequest, res: Response, next: NextFunction) => Promise<unknown>,
) => (req: AuthRequest, res: Response, next: NextFunction) => handler(req, res, next).catch((error) => {
  if (!(error instanceof Error) || !/^(?:(?:HR_)?DUTY_|SOURCE_|ENVELOPE_|ASSIGNEE_|RESPONSIBILITY_|SEPARATION_OF_DUTIES_|CONTRACT_|COLLATERAL_|RESPONSIBLE_SELLER_|ACTION_NOT_ALLOWED|REASON_REQUIRED)/.test(error.message)) return next(error);
  const conflictCodes = new Set([
    'DUTY_NOT_OPEN', 'DUTY_ALREADY_DECIDED', 'DUTY_LOADING_CANCELLATION_CHANGED', 'DUTY_RESPONSE_CONFLICT', 'SOURCE_VERSION_CHANGED',
    'ENVELOPE_VERSION_CHANGED', 'SOURCE_STATE_CHANGED', 'RESPONSIBILITY_CHANGED',
    'DUTY_DESTINATION_CHANGED', 'DUTY_ENVELOPE_CHANGED', 'DUTY_SOURCE_CHANGED',
    'DUTY_ASSIGNMENT_CHANGED',
    'DUTY_ALREADY_CLAIMED', 'DUTY_CLAIM_CONFLICT',
    'DUTY_REASSIGN_CONFLICT',
    'CONTRACT_INACTIVE', 'RESPONSIBLE_SELLER_REQUIRED',
  ]);
  const forbiddenCodes = new Set([
    'ASSIGNEE_CHANGED', 'ASSIGNEE_INELIGIBLE', 'SEPARATION_OF_DUTIES_CONFLICT',
    'HR_DUTY_UNASSIGNED_REQUIRES_MANAGER_TRIAGE',
    'DUTY_ASSIGNEE_CHANGED', 'DUTY_MANAGER_TRIAGE_FORBIDDEN',
    'DUTY_ASSIGNEE_INELIGIBLE',
    'DUTY_REASSIGN_FORBIDDEN',
  ]);
  const status = error.message === 'DUTY_NOT_AVAILABLE'
    ? 404
    : conflictCodes.has(error.message)
      ? 409
      : forbiddenCodes.has(error.message)
        ? 403
        : 400;
  console.warn('Cross-workspace duty operation rejected:', error.message);
  return res.status(status).json({ success: false, error: dutyOperationalMessage(error.message) });
});
const requiredText = (value: unknown, code: string) => {
  const result = String(value ?? '').trim();
  if (!result) throw new Error(code);
  return result;
};
const positiveVersion = (value: unknown, code: string) => {
  const version = Number(value);
  if (!Number.isInteger(version) || version < 1) throw new Error(code);
  return version;
};
const dutyResponseRequest = (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    requiredText(req.body.actionCode, 'HR_DUTY_ACTION_REQUIRED');
    positiveVersion(req.body.expectedSourceVersion, 'HR_DUTY_SOURCE_VERSION_REQUIRED');
    positiveVersion(req.body.expectedEnvelopeVersion, 'HR_DUTY_ENVELOPE_VERSION_REQUIRED');
    next();
  } catch (error) {
    if (error instanceof Error) return res.status(400).json({ success: false, error: dutyOperationalMessage(error.message) });
    return next(error);
  }
};
const serializeDuty = <Duty extends { dueAt: Date | null }>(duty: Duty) => ({
  ...duty,
  dueAtDisplay: duty.dueAt ? formatCrossWorkspaceDutyDeadlineTehran(duty.dueAt) : 'بدون مهلت',
});
type CrossWorkspaceDutyResponseResult<Duty> =
  | { duty: Duty; predecessor?: never; replayed?: boolean }
  | { duty?: never; predecessor: Duty; successor?: unknown; correction?: unknown; replayed?: boolean };

export const serializeCrossWorkspaceDutyResponse = <Duty extends { dueAt: Date | null }>(
  result: CrossWorkspaceDutyResponseResult<Duty>,
) => {
  const completedDuty = result.duty ?? result.predecessor;
  if (!completedDuty) throw new Error('DUTY_RESPONSE_INVALID');
  return {
    data: serializeDuty(completedDuty),
    meta: { replayed: Boolean(result.replayed) },
  };
};
const requireDestinationWorkspace = (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.locals.destinationWorkspaceCode = crossWorkspaceDutyDestinationCode(req.params.workspaceCode);
    next();
  } catch (error) {
    if (error instanceof Error) return res.status(404).json({ success: false, error: 'این صف وظیفه برای فضای کاری انتخاب‌شده در دسترس نیست.' });
    return next(error);
  }
};
const requireAccountingDutyAccess = asyncHandler(async (req, res, next) => {
  res.locals.dutyDetail = await getCrossWorkspaceDutyDetail(prisma, {
    dutyId: req.params.id,
    actorUserId: req.user!.id,
    workspaceCode: 'ACCOUNTING',
  });
  next();
});

router.use(protect);

router.get(
  '/workspaces/:workspaceCode/summary',
  requireDestinationWorkspace,
  asyncHandler(async (req, res) => {
    const data = await getCrossWorkspaceDutySummary(prisma, {
      actorUserId: req.user!.id,
      workspaceCode: res.locals.destinationWorkspaceCode,
    });
    res.json({ success: true, data });
  }),
);

router.get('/:id/hiring-finance/context', requireAccountingDutyAccess, asyncHandler(async (req, res) => {
  const detail = res.locals.dutyDetail;
  const duty = await prisma.crossWorkspaceDuty.findUniqueOrThrow({ where: { id: req.params.id } });
  if (duty.sourceType !== 'HR_HIRING_FINANCE') throw new Error('DUTY_NOT_AVAILABLE');
  const assigned = detail.access === 'ASSIGNEE' || detail.access === 'SHARED';
  if (duty.sourceActionCode === 'HIRING_CONTRACT_REVIEW') {
    const contract = await prisma.hrEmploymentContractDocument.findUniqueOrThrow({
      where: { id: duty.sourceId }, include: { application: { include: { candidate: true } } },
    });
    const recorder = contract.submittedBy ? await prisma.user.findUnique({ where: { id: contract.submittedBy }, select: { firstName: true, lastName: true } }) : null;
    return res.json({ success: true, data: {
      actionCode: duty.sourceActionCode,
      candidateName: `${contract.application.candidate.firstName} ${contract.application.candidate.lastName}`.trim(),
      caseReference: contract.applicationId,
      contractNumber: contract.contractNumber, version: contract.version,
      effectiveFrom: contract.effectiveFrom, effectiveTo: contract.effectiveTo,
      submittedAt: contract.submittedAt,
      recorderName: recorder ? `${recorder.firstName} ${recorder.lastName}`.trim() : 'کاربر ثبت‌کننده',
      originalName: assigned ? contract.originalName : null,
    } });
  }
  if (duty.sourceActionCode.includes('ORIGINAL_RETURN')) {
    const source = await prisma.hrCollateralOriginalReturn.findUniqueOrThrow({ where: { id: duty.sourceId }, include: { collateralItem: true } });
    return res.json({ success: true, data: {
      actionCode: duty.sourceActionCode, type: source.collateralItem.type,
      amountRials: source.collateralItem.amountRials?.toFixed(0) || null, status: source.status,
      ...(assigned && duty.sourceActionCode === 'HIRING_COLLATERAL_VERIFY_ORIGINAL_RETURN' ? {
        returnedAt: source.returnedAt, returnedTo: source.returnedTo,
        evidenceNote: source.evidenceNote, evidenceOriginalName: source.evidenceOriginalName,
      } : {}),
    } });
  }
  const item = await prisma.hrCollateralItem.findUniqueOrThrow({ where: { id: duty.sourceId } });
  res.json({ success: true, data: {
    actionCode: duty.sourceActionCode, type: item.type,
    amountRials: item.amountRials?.toFixed(0) || null,
    status: item.status,
    ...(assigned && duty.sourceActionCode === 'HIRING_COLLATERAL_VERIFY_RECEIPT' ? {
      identifier: item.identifier, issuerOrGuarantor: item.issuerOrGuarantor,
      custodyLocation: item.custodyLocation, receivedAt: item.receivedAt,
      originalName: item.originalName,
    } : {}),
  } });
}));

router.get('/:id/hiring-finance/evidence', requireAccountingDutyAccess, asyncHandler(async (req, res) => {
  const detail = res.locals.dutyDetail;
  const duty = await prisma.crossWorkspaceDuty.findUniqueOrThrow({ where: { id: req.params.id } });
  if (duty.sourceType !== 'HR_HIRING_FINANCE' || !['ASSIGNEE', 'SHARED'].includes(detail.access)) {
    throw new Error('DUTY_NOT_ASSIGNED');
  }
  if (duty.sourceActionCode === 'HIRING_COLLATERAL_VERIFY_RECEIPT') {
    const item = await prisma.hrCollateralItem.findUniqueOrThrow({ where: { id: duty.sourceId } });
    if (!item.storageName || !item.originalName) throw new Error('DUTY_EVIDENCE_NOT_AVAILABLE');
    await prisma.hrHiringAudit.create({ data: {
      applicationId: item.applicationId, actorUserId: req.user!.id, actorKind: 'USER',
      eventType: 'COLLATERAL_DOCUMENT_DOWNLOADED_FROM_ACCOUNTING_DUTY',
      payloadJson: { dutyId: duty.id, collateralItemId: item.id },
    } });
    return res.download(safeHiringStoragePath(item.storageName), item.originalName);
  }
  if (duty.sourceActionCode === 'HIRING_COLLATERAL_VERIFY_ORIGINAL_RETURN') {
    const source = await prisma.hrCollateralOriginalReturn.findUniqueOrThrow({
      where: { id: duty.sourceId }, include: { collateralItem: true },
    });
    if (!source.evidenceStorageName || !source.evidenceOriginalName) throw new Error('DUTY_EVIDENCE_NOT_AVAILABLE');
    await prisma.hrHiringAudit.create({ data: {
      applicationId: source.collateralItem.applicationId, actorUserId: req.user!.id, actorKind: 'USER',
      eventType: 'COLLATERAL_RETURN_EVIDENCE_DOWNLOADED_FROM_ACCOUNTING_DUTY',
      payloadJson: { dutyId: duty.id, collateralReturnId: source.id },
    } });
    return res.download(safeHiringStoragePath(source.evidenceStorageName), source.evidenceOriginalName);
  }
  if (duty.sourceActionCode === 'HIRING_CONTRACT_REVIEW') {
    const contract = await prisma.hrEmploymentContractDocument.findUniqueOrThrow({ where: { id: duty.sourceId } });
    await prisma.hrHiringAudit.create({ data: {
      applicationId: contract.applicationId, actorUserId: req.user!.id, actorKind: 'USER',
      eventType: 'SIGNED_CONTRACT_DOWNLOADED_FROM_ACCOUNTING_DUTY',
      payloadJson: { dutyId: duty.id, contractId: contract.id },
    } });
    return res.download(safeHiringStoragePath(contract.storageName), contract.originalName);
  }
  throw new Error('DUTY_EVIDENCE_NOT_AVAILABLE');
}));

router.post('/:id/hiring-finance/original-return', enforceMutationIdempotency, hiringFinanceUpload.single('file'), asyncHandler(async (req, res) => {
  try {
    if (!req.file) throw new Error('COLLATERAL_RETURN_PROOF_REQUIRED');
    validateHiringFileSignature(req.file.path, req.file.mimetype);
    const digest = await sha256File(req.file.path);
    const returnedTo = String(req.body.returnedTo || '').trim();
    const evidenceNote = String(req.body.evidenceNote || '').trim();
    if (!returnedTo || !evidenceNote) throw new Error('COLLATERAL_RETURN_FIELDS_REQUIRED');
    hiringFinanceUpload.retain(req, req.file);
    const result = await prisma.$transaction((tx) => recordHrHiringCollateralOriginalReturn(tx, {
      dutyId: req.params.id, actorUserId: req.user!.id, returnedTo, evidenceNote,
      evidence: {
        storageName: req.file!.filename, originalName: req.file!.originalname,
        mimeType: req.file!.mimetype, size: req.file!.size, sha256: digest,
      },
    }), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.status(201).json({ success: true, data: result });
  } catch (error) { await hiringFinanceUpload.discardUnreferenced(req, req.file); throw error; }
}));

router.post('/:id/hiring-finance/receipt', enforceMutationIdempotency, hiringFinanceUpload.single('file'), asyncHandler(async (req, res) => {
  try {
    if (!req.file) throw new Error('COLLATERAL_SCAN_REQUIRED');
    validateHiringFileSignature(req.file.path, req.file.mimetype);
    const digest = await sha256File(req.file.path);
    const receivedAt = parseCollateralReceiptDate(req.body.receivedAt);
    const custodyLocation = String(req.body.custodyLocation || '').trim();
    if (!custodyLocation) throw new Error('COLLATERAL_RECEIPT_FIELDS_REQUIRED');
    hiringFinanceUpload.retain(req, req.file);
    const result = await prisma.$transaction((tx) => recordHrHiringCollateralReceipt(tx, {
      dutyId: req.params.id, actorUserId: req.user!.id,
      amountRials: req.body.amountRials ? normalizeHiringRial(req.body.amountRials) : null,
      identifier: String(req.body.identifier || '').trim() || null,
      issuerOrGuarantor: String(req.body.issuerOrGuarantor || '').trim() || null,
      receivedAt, custodyLocation,
      evidence: {
        storageName: req.file!.filename, originalName: req.file!.originalname,
        mimeType: req.file!.mimetype, size: req.file!.size, sha256: digest,
      },
    }), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.status(201).json({ success: true, data: result });
  } catch (error) {
    await hiringFinanceUpload.discardUnreferenced(req, req.file);
    throw error;
  }
}));

router.post(
  '/workspaces/:workspaceCode/available-seen',
  enforceMutationIdempotency,
  requireDestinationWorkspace,
  asyncHandler(async (req, res) => {
    const seenThrough = new Date(String(req.body.seenThrough ?? ''));
    if (Number.isNaN(seenThrough.getTime())) throw new Error('DUTY_AVAILABLE_SEEN_THROUGH_REQUIRED');
    const data = await markCrossWorkspaceDutyAvailableSeen(prisma, {
      actorUserId: req.user!.id,
      workspaceCode: res.locals.destinationWorkspaceCode,
      seenThrough,
    });
    res.json({ success: true, data });
  }),
);

router.post(
  '/workspaces/:workspaceCode/history-seen',
  enforceMutationIdempotency,
  requireDestinationWorkspace,
  asyncHandler(async (req, res) => {
    const seenThrough = new Date(String(req.body.seenThrough ?? ''));
    if (Number.isNaN(seenThrough.getTime())) throw new Error('DUTY_HISTORY_SEEN_THROUGH_REQUIRED');
    const data = await markCrossWorkspaceDutyHistorySeen(prisma, {
      actorUserId: req.user!.id,
      workspaceCode: res.locals.destinationWorkspaceCode,
      seenThrough,
    });
    res.json({ success: true, data });
  }),
);

router.get(
  '/workspaces/:workspaceCode/duties',
  requireDestinationWorkspace,
  asyncHandler(async (req, res) => {
    const view = String(req.query.view || 'assigned');
    if (!['assigned', 'available', 'triage', 'history'].includes(view)) throw new Error('DUTY_VIEW_INVALID');
    const input = {
      actorUserId: req.user!.id,
      workspaceCode: res.locals.destinationWorkspaceCode,
      search: typeof req.query.search === 'string' ? req.query.search.slice(0, 200) : undefined,
    };
    if (view === 'history' && req.query.page === 'cursor') {
      const after = typeof req.query.after === 'string' ? req.query.after.slice(0, 128) : undefined;
      const { duties, nextCursor } = await listCrossWorkspaceDutyHistoryPage(prisma, { ...input, after });
      res.json({ success: true, data: duties, nextCursor });
      return;
    }
    const data = await listCrossWorkspaceDuties(prisma, {
      ...input, view: view as 'assigned' | 'available' | 'triage' | 'history',
    });
    res.json({ success: true, data });
  }),
);

router.get(
  '/workspaces/:workspaceCode/duties/:id/eligible-assignees',
  requireDestinationWorkspace,
  asyncHandler(async (req, res) => {
    const data = await listEligibleCrossWorkspaceDutyAssignees(prisma, {
      dutyId: req.params.id,
      actorUserId: req.user!.id,
      workspaceCode: res.locals.destinationWorkspaceCode,
    });
    res.json({ success: true, data });
  }),
);

router.get(
  '/workspaces/:workspaceCode/duties/:id',
  requireDestinationWorkspace,
  asyncHandler(async (req, res) => {
    const data = await getCrossWorkspaceDutyDetail(prisma, {
      dutyId: req.params.id,
      actorUserId: req.user!.id,
      workspaceCode: res.locals.destinationWorkspaceCode,
    });
    res.json({ success: true, data });
  }),
);

router.post(
  '/legacy-work-items/:id/duties',
  enforceMutationIdempotency,
  manageHrWork,
  (_req, res) => res.status(410).json({ success: false, error: 'این مسیر قدیمی متوقف شده است. وظیفه را از صف بین‌واحدی فضای مقصد ادامه دهید.' }),
);

router.post(
  '/:id/claim',
  enforceMutationIdempotency,
  asyncHandler(async (req, res) => {
    const data = await claimCrossWorkspaceDuty(prisma, {
      dutyId: req.params.id,
      actorUserId: req.user!.id,
      policyVersion: 1,
      reason: String(req.body.reason ?? '').trim() || null,
    });
    res.json({ success: true, data: serializeDuty(data) });
  }),
);

router.post(
  '/:id/unassign',
  enforceMutationIdempotency,
  asyncHandler(async (req, res) => {
    const data = await reassignCrossWorkspaceDuty(prisma, {
      dutyId: req.params.id,
      actorUserId: req.user!.id,
      targetUserId: null,
      expectedAssigneeUserId: requiredText(req.body.expectedAssigneeUserId, 'DUTY_ASSIGNEE_REQUIRED'),
      reason: typeof req.body.reason === 'string' ? req.body.reason : null,
      policyVersion: 1,
    });
    res.json({ success: true, data: serializeDuty(data) });
  }),
);

router.post(
  '/:id/reassign',
  enforceMutationIdempotency,
  asyncHandler(async (req, res) => {
    const data = await reassignCrossWorkspaceDuty(prisma, {
      dutyId: req.params.id,
      actorUserId: req.user!.id,
      targetUserId: requiredText(req.body.targetUserId, 'DUTY_TARGET_REQUIRED'),
      expectedAssigneeUserId: String(req.body.expectedAssigneeUserId ?? '').trim() || null,
      reason: typeof req.body.reason === 'string' ? req.body.reason : null,
      policyVersion: 1,
    });
    res.json({ success: true, data: serializeDuty(data) });
  }),
);

router.post(
  '/:id/respond',
  dutyResponseRequest,
  asyncHandler(async (req, res) => {
    const duty = await prisma.crossWorkspaceDuty.findUnique({
      where: { id: req.params.id },
      select: { sourceActionCode: true, sourceId: true, destinationWorkspaceCode: true },
    });
    if (duty?.sourceActionCode === 'HIRING_CONTRACT_REVIEW') {
      await getCrossWorkspaceDutyDetail(prisma, {
        dutyId: req.params.id,
        actorUserId: req.user!.id,
        workspaceCode: duty.destinationWorkspaceCode,
      });
      const contract = await prisma.hrEmploymentContractDocument.findUniqueOrThrow({
        where: { id: duty.sourceId },
        include: { application: { include: { candidate: { include: { linkedPersonnel: true } } } } },
      });
      await ensureCandidatePersonnelIdentityConsistent(prisma, {
        applicationId: contract.applicationId,
        candidate: contract.application.candidate,
      });
    }
    const result = await respondToCrossWorkspaceDuty(prisma, {
      dutyId: req.params.id,
      actorUserId: req.user!.id,
      actionCode: requiredText(req.body.actionCode, 'HR_DUTY_ACTION_REQUIRED'),
      expectedSourceVersion: positiveVersion(req.body.expectedSourceVersion, 'HR_DUTY_SOURCE_VERSION_REQUIRED'),
      expectedEnvelopeVersion: positiveVersion(req.body.expectedEnvelopeVersion, 'HR_DUTY_ENVELOPE_VERSION_REQUIRED'),
      reason: String(req.body.reason ?? '').trim() || null,
      targetUserId: String(req.body.targetUserId ?? '').trim() || undefined,
      promisedDate: String(req.body.promisedDate ?? '').trim() || undefined,
      policyVersion: 1,
    });
    res.json({ success: true, ...serializeCrossWorkspaceDutyResponse(result) });
  }),
);

router.post(
  '/:id/reconcile',
  enforceMutationIdempotency,
  manageHrWork,
  (_req, res) => res.status(410).json({
    success: false,
    error: 'این مسیر قدیمی متوقف شده است. تعیین مسئول را از صف بین‌واحدی فضای مقصد انجام دهید.',
  }),
);

export default router;
