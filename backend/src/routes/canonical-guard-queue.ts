import { actualDepartureAllocation, actualDispatchDepartures } from '../services/dispatchActualDeparture';
import { canAccessGuardReceipt } from '../services/partnerSales/fulfillment/guardReceiptScope';
import { readPartnerSnapshot } from '../services/partnerSales/authorization/readSnapshot';
import { DriverDeliveryAdmissionError, visibleDriverDeliveryBlocks } from '../services/dispatchDeliveryAdmission';
import { hasManagerialLoadingAuthority } from '../services/managerialLoadingAuthority';
import { prisma } from '../lib/prisma';
import express from 'express';
import { HrVehicleError } from '../services/hrVehicleOperations';
import { recordProjectReturnExit, releaseProjectReturnVisit } from '../services/projectReturnGuardVisits';
import { GuardDriverSource, Prisma } from '@prisma/client';
import { AuthRequest, protect } from '../middleware/auth';
import { requireWorkspaceAccess, WorkspaceRequest, WORKSPACES, WORKSPACE_PERMISSIONS } from '../middleware/workspace';
import { admitGuardDriverQueueTurn, closeGuardQueueTurnWithoutLoading, GuardQueueConflictError, GuardQueueValidationError, listGuardQueueAdmissionOptions, makeGuardQueueTurnAvailable, queueTurnDriverIdentity, returnGuardQueueTurnToWaiting, voidGuardQueueTurn } from '../services/guardDriverQueue';
import { PhysicalGateExitConflictError, PhysicalGateExitService, PhysicalGateExitValidationError } from '../services/physicalGateExit';
import { approveManualOutageExit, DispatchRecoveryConflictError, DispatchRecoveryValidationError,
  registerManualOutageExit, reportMissingManualOutagePaper, spoilManualOutageExit, verifyGuardPhysicalReturn } from '../services/dispatchCorrectionOutage';
import { PilotSafetyPauseError } from '../services/dispatchCutover';
import { readGuardQueueTurnEvidence, readGuardLoadingInvoiceNumbers } from '../services/partnerSales/fulfillment/guardReadScope';
import { randomUUID } from 'node:crypto';
import { changeGuardDeliveryReceipt, DeliveryReceiptOutcomeError } from '../services/dispatchDeliveryReceiptOutcome';
import { canRecoverGuardReceipt, DispatchDeliveryRecoveryError, resendGuardDeliveryCode } from '../services/dispatchDeliveryRecovery';
import { dispatchDeliveryReceiptsEffectiveAt, isDispatchDeliveryReceiptEligible, verifyDispatchDeliveryCode } from '../services/dispatchDeliveryReceipts';
import { PartnerLoadingCommandError } from '../services/partnerSales/fulfillment/loadingAuthority';

const router = express.Router();
const physicalExitService = new PhysicalGateExitService(prisma);
const guardView = requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.VIEW);
const guardEdit = requireWorkspaceAccess(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.EDIT);
const exitDeskAccess = (fallback: express.RequestHandler): express.RequestHandler => (request, res, next) => {
  const req = request as WorkspaceRequest;
  if (hasManagerialLoadingAuthority(req.user?.role)) {
    req.workspace = WORKSPACES.SECURITY;
    req.workspacePermission = WORKSPACE_PERMISSIONS.ADMIN;
    return next();
  }
  return fallback(req, res, next);
};
const responseTurn = (turn: any, redacted = false) => {
  if (!redacted) return { ...turn, driverId: queueTurnDriverIdentity(turn), vehicleId: turn.driverSource === 'CUSTOMER_PICKUP' ? turn.id : turn.companyVehicleId || turn.externalVehicleId };
  const snapshot = turn.admissionSnapshot || {};
  const plate = String(snapshot.plate?.plate || '');
  return {
    id: turn.id, driverSource: turn.driverSource, status: turn.status, projectReturnStatus: turn.projectReturnStatus, admittedAt: turn.admittedAt,
    projectReturnReleasedAt: turn.projectReturnReleasedAt,
    availableAt: turn.availableAt, reservedAt: turn.reservedAt, finalizedAt: turn.finalizedAt, exitedAt: turn.exitedAt,
    closedAt: turn.closedAt, voidedAt: turn.voidedAt,
    admissionSnapshot: {
      driver: { firstName: '', lastName: 'راننده' },
      vehicle: { vehicleType: snapshot.vehicle?.vehicleType || '' },
      plate: { plate: plate ? `${'*'.repeat(Math.max(0, plate.length - 2))}${plate.slice(-2)}` : '' },
      readiness: { status: snapshot.readiness?.status || 'UNKNOWN' },
    },
    redacted: true,
  };
};
const fail = (res: any, error: unknown, context: string) => {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034')
    return res.status(409).json({ success: false, error: 'وضعیت صف تغییر کرده است. دوباره تلاش کنید.' });
  if (error instanceof HrVehicleError) return res.status(error.statusCode).json({ success: false, error: error.message });
  if (error instanceof PartnerLoadingCommandError) return res.status(error.error.status).json({ success: false,
    code: error.error.code, error: error.error.message });
  if (error instanceof PilotSafetyPauseError || error instanceof GuardQueueConflictError || error instanceof PhysicalGateExitConflictError || error instanceof DispatchRecoveryConflictError) return res.status(409).json({ success: false, error: error.message });
  if (error instanceof GuardQueueValidationError || error instanceof PhysicalGateExitValidationError || error instanceof DispatchRecoveryValidationError) return res.status(400).json({ success: false, error: error.message });
  console.error(context, error);
  return res.status(500).json({ success: false, error: 'Canonical Guard queue command failed.' });
};
const guardAuthority = (req: WorkspaceRequest) => ({ actorRole: req.user!.role, workspace: req.workspace || WORKSPACES.SECURITY,
  workspacePermission: req.workspacePermission || WORKSPACE_PERMISSIONS.EDIT });

router.get('/exit-desk/authorizations', protect, exitDeskAccess(guardView), async (_req: WorkspaceRequest, res) => {
  try { return res.json({ success: true, data: await physicalExitService.listCurrentlyAuthorized() }); }
  catch (error) { return fail(res, error, 'List Guard exit authorizations'); }
});

router.post('/exit-desk/authorizations/:authorizationId/exit', protect, exitDeskAccess(guardEdit), async (req: WorkspaceRequest, res) => {
  try { return res.status(201).json({ success: true, data: await physicalExitService.recordExit({ authorizationId: req.params.authorizationId,
    actorId: req.user!.id, effectiveAuthority: { actorRole: req.user!.role, workspace: req.workspace,
      workspacePermission: req.workspacePermission }, idempotencyKey: String(req.get('Idempotency-Key') || req.body.idempotencyKey || ''),
    correlationId: String(req.get('X-Correlation-ID') || ''), reasonDetail: String(req.body.reasonDetail || ''),
    effectiveAt: req.body.effectiveAt ? new Date(req.body.effectiveAt) : undefined }) }); }
  catch (error) { return fail(res, error, 'Record Guard physical exit'); }
});

router.post('/dispatch-returns/:movementId/verify', protect, guardEdit, async (req: WorkspaceRequest, res) => {
  try { return res.status(201).json({ success: true, data: await verifyGuardPhysicalReturn(prisma, { movementId: req.params.movementId,
    dispatchEvidenceId: req.body.dispatchEvidenceId, quantity: req.body.quantity, actorId: req.user!.id, authority: guardAuthority(req) }) }); }
  catch (error) { return fail(res, error, 'Verify Guard physical return'); }
});

router.post('/manual-outage-exits/:id/guard-approval', protect, exitDeskAccess(guardEdit), async (req: WorkspaceRequest, res) => {
  try { return res.json({ success: true, data: await approveManualOutageExit(prisma, { id: req.params.id, role: 'GUARD',
    actorId: req.user!.id, authority: guardAuthority(req) }) }); }
  catch (error) { return fail(res, error, 'Approve manual outage exit'); }
});

router.post('/manual-outage-exits/:id/register', protect, exitDeskAccess(guardEdit), async (req: WorkspaceRequest, res) => {
  try {
    if (req.body?.notifyBuyer !== undefined && typeof req.body.notifyBuyer !== 'boolean') {
      throw new GuardQueueValidationError('گزینهٔ ارسال کد معتبر نیست.');
    }
    return res.json({ success: true, data: await registerManualOutageExit(prisma, { id: req.params.id,
      actorId: req.user!.id, authority: guardAuthority(req), notifyBuyer: req.body?.notifyBuyer }) });
  }
  catch (error) { return fail(res, error, 'Register manual outage exit'); }
});

router.post('/manual-outage-exits/:id/spoil', protect, guardEdit, async (req: WorkspaceRequest, res) => {
  try { return res.json({ success: true, data: await spoilManualOutageExit(prisma, { id: req.params.id, reason: req.body.reason,
    actorId: req.user!.id, authority: guardAuthority(req) }) }); }
  catch (error) { return fail(res, error, 'Spoil manual outage exit'); }
});

router.post('/manual-outage-papers/missing', protect, guardEdit, async (req: WorkspaceRequest, res) => {
  try { return res.status(201).json({ success: true, data: await reportMissingManualOutagePaper(prisma, {
    paperNumber: req.body.paperNumber, reason: req.body.reason, actorId: req.user!.id, authority: guardAuthority(req) }) }); }
  catch (error) { return fail(res, error, 'Report missing manual outage paper'); }
});

router.get('/dispatch-evidence-exceptions', protect, guardView, async (_req: WorkspaceRequest, res) => {
  try { return res.json({ success: true, data: await prisma.dispatchEvidenceException.findMany({ orderBy: { createdAt: 'desc' } }) }); }
  catch (error) { return fail(res, error, 'List dispatch evidence exceptions'); }
});

const visibleQueueTurns = { OR: [{ driverSource: { not: GuardDriverSource.PERSONAL_PICKUP } }, { projectReturnStatus: { not: null } }] } satisfies Prisma.GuardDriverQueueTurnWhereInput;
const currentQueueStatuses = ['WAITING_AT_GATE', 'AVAILABLE_FOR_LOADING', 'RESERVED_FOR_LOADING', 'LOADING_FINALIZED'] as const;
const historicalQueueStatuses = ['CLOSED_WITHOUT_LOADING', 'VOIDED', 'EXIT_RECORDED'] as const;

// Loading associations, free-text reasons and audit events require the scoped detail read.
const queueTurnSummary = {
  id: true, driverSource: true, status: true, admittedAt: true, admissionSnapshot: true,
  internalDriverId: true, externalDriverId: true, companyVehicleId: true, externalVehicleId: true,
  projectReturnStatus: true, projectReturnReleasedAt: true,
  availableAt: true, reservedAt: true, finalizedAt: true, exitedAt: true, closedAt: true, voidedAt: true,
} satisfies Prisma.GuardDriverQueueTurnSelect;

const receiptSummary = { select: { id: true, status: true, outcomeVersion: true, admissionOverrideAt: true } } as const;
const exitAllocation = actualDepartureAllocation;
const historicalQueueTurn = {
  ...queueTurnSummary,
  physicalExit: { select: { id: true, occurredAt: true, allocationRevision: exitAllocation, deliveryReceipt: receiptSummary } },
  manualOutageExit: { select: { id: true, actualOccurredAt: true, allocationRevision: exitAllocation, status: true, deliveryReceipt: receiptSummary } },
} satisfies Prisma.GuardDriverQueueTurnSelect;

type DeliveryReceiptHistory = {
  receiptId: string; exitId: string; source: 'PHYSICAL' | 'MANUAL_OUTAGE'; occurredAt: Date;
  status: 'PENDING' | 'RETURNED' | 'CONFIRMED'; outcomeVersion: number; canReturn: boolean;
  canRecover: boolean; canReopen: boolean; admissionOverridden: boolean; canOverrideAdmission: boolean;
};
type DeliveryHistoryTurn = {
  turn: Prisma.GuardDriverQueueTurnGetPayload<{ select: typeof queueTurnSummary }>;
  driverPhone?: string | null;
  loadingId?: string;
  deliveryReceipts: DeliveryReceiptHistory[];
};

const historicalDriverContacts = {
  externalDriver: { select: { phone: true } },
  internalDriver: { select: { personnel: { select: {
    biometricEnrollments: { where: { status: 'ACTIVE' }, select: { confirmationPhone: true }, take: 1 },
  } } } },
} satisfies Prisma.GuardDriverQueueTurnSelect;

function admittedDriverPhone(snapshot: Prisma.JsonValue) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const driver = snapshot.driver;
  if (!driver || typeof driver !== 'object' || Array.isArray(driver)) return null;
  return typeof driver.phone === 'string' ? driver.phone.trim() || null : null;
}

function readPageNumber(value: unknown, fallback: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

const canonicalQueueRead: express.RequestHandler = (req, res, next) =>
  (req.query.history === 'true' ? exitDeskAccess(guardView) : guardView)(req, res, next);

router.get('/canonical-driver-queue', protect, canonicalQueueRead, async (req: WorkspaceRequest, res) => {
  const redacted = req.workspacePermission === WORKSPACE_PERMISSIONS.VIEW;
  const managerOnly = req.query.receiptManagement === 'true';
  if (managerOnly && (!hasManagerialLoadingAuthority(req.user?.role) || req.query.history !== 'true')) return res.status(403).json({ success: false, error: 'پیگیری مدیریتی رسیدهای تحویل در اختیار مدیر یا ادمین است.' });
  const capabilities = { canEdit: !redacted && !managerOnly };
  res.set('Cache-Control', 'private, no-store');
  try {
    if (req.query.history !== 'true') {
      const turns = await prisma.guardDriverQueueTurn.findMany({
        where: { ...visibleQueueTurns, status: { in: [...currentQueueStatuses] } },
        select: queueTurnSummary,
        orderBy: [{ admittedAt: 'asc' }, { id: 'asc' }],
      });
      return res.json({ success: true, data: turns.map(turn => responseTurn(turn, redacted)), capabilities });
    }

    const page = readPageNumber(req.query.page, 1);
    const pageSize = readPageNumber(req.query.pageSize, 10);
    if (page === null || pageSize === null || pageSize > 100) {
      return res.status(400).json({ success: false, error: 'صفحه یا اندازهٔ صفحه نامعتبر است.' });
    }

    const actionableReceipt: Prisma.DispatchDeliveryReceiptWhereInput = { OR: [
      { status: 'RETURNED' }, { status: 'PENDING', admissionOverrideAt: null },
    ] };
    const where: Prisma.GuardDriverQueueTurnWhereInput = {
      ...visibleQueueTurns,
      AND: [{ OR: managerOnly ? [
        { physicalExit: { deliveryReceipt: actionableReceipt } },
        { manualOutageExit: { status: 'REGISTERED', deliveryReceipt: actionableReceipt } },
      ] : [
        { status: { in: [...historicalQueueStatuses] } },
        { physicalExit: { isNot: null } },
        { manualOutageExit: { status: 'REGISTERED' } },
      ] }],
    };
    const skip = (page - 1) * pageSize;
    const canManage = hasManagerialLoadingAuthority(req.user?.role);
    const actor = { actorId: req.user!.id, correlationId: randomUUID() };
    const { history, total } = await readPartnerSnapshot(prisma, async tx => {
      const total = await tx.guardDriverQueueTurn.count({ where });
      const rows = skip < total ? await tx.guardDriverQueueTurn.findMany({
        where, skip, take: pageSize, select: { ...historicalQueueTurn, ...historicalDriverContacts },
        orderBy: [{ admittedAt: 'desc' }, { id: 'desc' }],
      }) : [];
      const effectiveAt = await dispatchDeliveryReceiptsEffectiveAt(tx);
      const caseAccess = new Map<string, boolean>();
      const hasReceiptAccess = async (
        allocation: Parameters<typeof canAccessGuardReceipt>[2],
        operation: Parameters<typeof canAccessGuardReceipt>[3],
      ) => {
        const key = `${allocation.sourceKind}:${allocation.partnerCaseId ?? ''}:${operation}`;
        if (!caseAccess.has(key)) {
          caseAccess.set(key, await canAccessGuardReceipt(tx, {
            ...actor, reason: 'بررسی دسترسی به رسید تحویل خروج',
          }, allocation, operation));
        }
        return caseAccess.get(key) === true;
      };
      const history: DeliveryHistoryTurn[] = [];
      for (const { physicalExit, manualOutageExit, externalDriver, internalDriver, ...turn } of rows) {
        const departures = actualDispatchDepartures({ physicalExit, manualOutageExit });
        const deliveryReceipts: DeliveryReceiptHistory[] = [];
        if (!redacted && (turn.driverSource === 'INTERNAL' || turn.driverSource === 'EXTERNAL')) {
          for (const { id, source, occurredAt, allocationRevision, deliveryReceipt } of departures) {
            if (!deliveryReceipt) continue;
            if (!await hasReceiptAccess(allocationRevision, managerOnly ? 'MANAGER_GUARD_READ' : 'GUARD_READ')) continue;
            const pending = deliveryReceipt.status === 'PENDING';
            const guardCanEdit = !managerOnly && pending && await hasReceiptAccess(allocationRevision, 'GUARD_RECEIPT_WRITE');
            const managerCanEdit = canManage && (deliveryReceipt.status === 'RETURNED' ||
              (pending && deliveryReceipt.admissionOverrideAt === null)) && await hasReceiptAccess(allocationRevision, 'MANAGER_GUARD_WRITE');
            deliveryReceipts.push({
              receiptId: deliveryReceipt.id, exitId: id, source, occurredAt, status: deliveryReceipt.status,
              outcomeVersion: deliveryReceipt.outcomeVersion, canReturn: guardCanEdit,
              canRecover: guardCanEdit && isDispatchDeliveryReceiptEligible(turn.driverSource, occurredAt, effectiveAt),
              canReopen: managerCanEdit && deliveryReceipt.status === 'RETURNED',
              admissionOverridden: deliveryReceipt.admissionOverrideAt !== null,
              canOverrideAdmission: managerCanEdit && pending && deliveryReceipt.admissionOverrideAt === null,
            });
          }
        }
        if (managerOnly && !deliveryReceipts.some(receipt => receipt.canReopen || receipt.canOverrideAdmission)) continue;
        history.push({
          turn,
          driverPhone: redacted || managerOnly ? undefined : admittedDriverPhone(turn.admissionSnapshot)
            ?? (externalDriver?.phone.trim() || internalDriver?.personnel.biometricEnrollments[0]?.confirmationPhone.trim() || null),
          loadingId: managerOnly ? undefined : departures[0]?.allocationRevision.loadingId,
          deliveryReceipts,
        });
      }
      return { history, total };
    });
    const invoices = await readGuardLoadingInvoiceNumbers(prisma, { actorId: req.user!.id, correlationId: randomUUID() },
      redacted ? [] : history.flatMap(({ loadingId }) => loadingId ?? []));
    const data = history.map(({ turn, loadingId, driverPhone, deliveryReceipts }) => {
      if (managerOnly) {
        const original = turn.admissionSnapshot as { driver?: { firstName?: string; lastName?: string }; plate?: { plate?: string } } | null;
        return { id: turn.id, status: turn.status, admittedAt: turn.admittedAt,
          admissionSnapshot: {
            driver: { firstName: original?.driver?.firstName, lastName: original?.driver?.lastName },
            plate: { plate: original?.plate?.plate },
          }, deliveryReceipts };
      }
      const invoiceNumbers = loadingId ? {
        ...invoices.get(loadingId), ...invoices.get(JSON.stringify([loadingId, turn.id])),
      } : undefined;
      return { ...responseTurn(turn, redacted), ...(driverPhone !== undefined && { driverPhone }),
        ...invoiceNumbers,
        ...(deliveryReceipts.length && { deliveryReceipts }) };
    });
    return res.json({ success: true, data,
      capabilities, pagination: { page, pageSize, total } });
  } catch (error) {
    console.error('Canonical Guard queue list error:', error);
    return res.status(500).json({ success: false, error: 'Canonical Guard queue could not be loaded.' });
  }
});

router.get('/canonical-driver-queue/:id/events', protect, exitDeskAccess(guardView), async (req: WorkspaceRequest, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const redacted = req.workspacePermission === WORKSPACE_PERMISSIONS.VIEW;
    const events = await readGuardQueueTurnEvidence(prisma, { actorId: req.user!.id, correlationId: randomUUID() }, {
      id: req.params.id, ...visibleQueueTurns,
    }, redacted);
    if (!events) return res.status(404).json({ success: false, error: 'نوبت یافت نشد.' });
    return res.json({ success: true, data: events });
  } catch (error) {
    return fail(res, error, 'Read canonical Guard queue events');
  }
});

for (const action of ['verify', 'resend'] as const) {
  router.post(`/delivery-receipts/:receiptId/${action}`, protect, guardEdit, async (req: WorkspaceRequest, res) => {
    const { receiptId } = req.params;
    const actorId = req.user!.id;
    res.set('Cache-Control', 'private, no-store');
    try {
      if (action === 'resend') {
        if (req.body?.phoneNumber !== undefined) {
          throw new DispatchDeliveryRecoveryError(400, 'اصلاح شمارهٔ خریدار در اختیار حسابداری است.');
        }
        const data = await resendGuardDeliveryCode(prisma, { receiptId, actorId });
        return res.json({ success: true, data });
      }
      const confirmed = await verifyDispatchDeliveryCode(prisma, { receiptId, actorId, code: req.body?.code,
        authorizeGuard: tx => canRecoverGuardReceipt(tx, receiptId, actorId) });
      if (confirmed === null) throw new DispatchDeliveryRecoveryError(404, 'رسید خروج یافت نشد.');
      return confirmed ? res.json({ success: true }) :
        res.status(422).json({ success: false, error: 'کد برای این خروج معتبر نیست یا مهلت آن گذشته است.' });
    } catch (error) {
      if (error instanceof DispatchDeliveryRecoveryError) return res.status(error.status).json({ success: false, error: error.message });
      console.error('Guard delivery recovery failed', { errorName: error instanceof Error ? error.name : 'Unknown' });
      return res.status(500).json({ success: false, error: 'پیگیری کد تحویل انجام نشد.' });
    }
  });
}

for (const action of ['return', 'reopen', 'override-admission'] as const) {
  router.post(`/delivery-receipts/:receiptId/${action}`, protect, action === 'return' ? guardEdit : exitDeskAccess(guardEdit), async (req: WorkspaceRequest, res) => {
    try {
      const outcomeVersion: unknown = req.body?.outcomeVersion;
      if (typeof outcomeVersion !== 'number' || !Number.isInteger(outcomeVersion) || outcomeVersion < 0 || outcomeVersion >= 2_147_483_647) {
        throw new GuardQueueValidationError('نسخهٔ نتیجهٔ خروج معتبر نیست.');
      }
      const data = await changeGuardDeliveryReceipt(prisma, {
        receiptId: req.params.receiptId, outcomeVersion, actorId: req.user!.id, action,
      });
      return res.json({ success: true, data });
    } catch (error) {
      if (error instanceof DeliveryReceiptOutcomeError) return res.status(error.status).json({ success: false, error: error.message });
      return fail(res, error, 'Change Guard delivery receipt');
    }
  });
}

router.get('/canonical-driver-queue/admission-options', protect, guardEdit, async (req: AuthRequest, res) => {
  try {
    return res.json({ success: true, data: await listGuardQueueAdmissionOptions(prisma, { actorId: req.user!.id, correlationId: randomUUID() }) });
  } catch (error) {
    console.error('Canonical Guard queue admission options error:', error);
    return res.status(500).json({ success: false, error: 'Admission options could not be loaded.' });
  }
});

router.post('/canonical-driver-queue', protect, guardEdit, async (req: AuthRequest, res) => {
  try {
    const { source, purpose, plate, phone, vehicleType } = req.body || {};
    if (purpose !== undefined && purpose !== 'PROJECT_RETURN') {
      throw new GuardQueueValidationError('هدف ورود معتبر نیست.');
    }
    const actorId = req.user!.id;
    if (source === 'PERSONAL_PICKUP') {
      if (purpose !== 'PROJECT_RETURN') throw new GuardQueueValidationError('خودروی شخصی فقط برای مرجوعی از گارد پذیرش می‌شود.');
      const turn = await admitGuardDriverQueueTurn(prisma, { source, purpose, actorId, plate });
      return res.status(201).json({ success: true, data: responseTurn(turn) });
    }
    if (source !== 'INTERNAL' && source !== 'EXTERNAL' && source !== 'CUSTOMER_PICKUP') {
      throw new GuardQueueValidationError('نوع راننده معتبر نیست.');
    }
    const driverId = String(req.body.driverId || '').trim();
    if (source !== 'CUSTOMER_PICKUP' && !driverId) throw new GuardQueueValidationError('راننده را انتخاب کنید.');
    const turn = await admitGuardDriverQueueTurn(prisma, source === 'CUSTOMER_PICKUP'
      ? { source, purpose, actorId, vehicleType, plate, phone }
      : { source, purpose, actorId, driverId, vehicleId: req.body.vehicleId });
    return res.status(201).json({ success: true, data: responseTurn(turn) });
  } catch (error) {
    if (error instanceof DriverDeliveryAdmissionError) {
      const blockingExits = await readPartnerSnapshot(prisma, tx => visibleDriverDeliveryBlocks(tx,
        { actorId: req.user!.id, correlationId: randomUUID() }, error.blockingExits)).catch(() => []);
      return res.status(409).json({ success: false, code: 'DRIVER_DELIVERY_PENDING', error: error.message, blockingExits });
    }
    return fail(res, error, 'Canonical Guard queue admission error:');
  }
});

router.post('/canonical-driver-queue/:id/project-return-exit', protect, guardEdit, async (req: AuthRequest, res) => {
  try {
    const turn = await recordProjectReturnExit(prisma, { turnId: req.params.id, actorId: req.user!.id });
    return res.json({ success: true, data: responseTurn(turn) });
  } catch (error) { return fail(res, error, 'Record Guard project return exit'); }
});

router.post('/canonical-driver-queue/:id/project-return-transfer', protect, guardEdit, async (req: AuthRequest, res) => {
  try {
    const turn = await releaseProjectReturnVisit(prisma, { turnId: req.params.id, actorId: req.user!.id, action: 'transfer' });
    return res.json({ success: true, data: responseTurn(turn) });
  } catch (error) { return fail(res, error, 'Transfer project return visit to loading'); }
});

router.post('/canonical-driver-queue/:id/project-return-complete', protect, guardEdit, async (req: AuthRequest, res) => {
  try {
    const turn = await releaseProjectReturnVisit(prisma, { turnId: req.params.id, actorId: req.user!.id, action: 'complete-personal' });
    return res.json({ success: true, data: responseTurn(turn) });
  } catch (error) { return fail(res, error, 'Complete personal-car project return visit'); }
});

router.post('/canonical-driver-queue/:id/available', protect, guardEdit, async (req: AuthRequest, res) => {
  try {
    const turn = await makeGuardQueueTurnAvailable(prisma, req.params.id, req.user!.id);
    return res.json({ success: true, data: responseTurn(turn) });
  } catch (error) { return fail(res, error, 'Canonical Guard queue availability error:'); }
});

router.post('/canonical-driver-queue/:id/return-to-waiting', protect, guardEdit, async (req: AuthRequest, res) => {
  try {
    const turn = await returnGuardQueueTurnToWaiting(prisma, { turnId: req.params.id, actorId: req.user!.id, reason: String(req.body.reason || '') });
    return res.json({ success: true, data: responseTurn(turn) });
  } catch (error) { return fail(res, error, 'Canonical Guard queue return-to-waiting error:'); }
});

router.post('/canonical-driver-queue/:id/close-without-loading', protect, guardEdit, async (req: AuthRequest, res) => {
  try {
    const turn = await closeGuardQueueTurnWithoutLoading(prisma, { turnId: req.params.id, actorId: req.user!.id, reason: String(req.body.reason || '') });
    return res.json({ success: true, data: responseTurn(turn) });
  } catch (error) { return fail(res, error, 'Canonical Guard queue close-without-loading error:'); }
});

router.post('/canonical-driver-queue/:id/void', protect, guardEdit, async (req: AuthRequest, res) => {
  try {
    const turn = await voidGuardQueueTurn(prisma, {
      turnId: req.params.id, actorId: req.user!.id, reason: String(req.body.reason || ''),
      replacementTurnId: req.body.replacementTurnId ? String(req.body.replacementTurnId) : undefined,
    });
    return res.json({ success: true, data: responseTurn(turn) });
  } catch (error) { return fail(res, error, 'Canonical Guard queue void error:'); }
});

export default router;
