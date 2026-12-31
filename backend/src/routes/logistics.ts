import { projectAccountingDispatchCandidateSummary } from '../services/accountingDispatchCandidatePresentation';
import { hasManagerialLoadingAuthority } from '../services/managerialLoadingAuthority';
import { DispatchCommercialPricingError } from '../services/dispatchCommercialPricing';
import { selectLoadingTransport, retirePersonalLoadingDraft } from '../services/personalLoadingPickup';
import { latestLoadingCancellationRequest, readLoadingCancellationDocuments, requestLoadingCancellation } from '../services/crossWorkspaceDutyAdapters/loadingCancellationDutyAdapter';
import { exactQuantityText, ExactQuantityDecimal } from '../services/exactQuantity';
import { prisma } from '../lib/prisma';
import { createSalesInvoiceRouter } from '../services/salesDispatchInvoice/routes';
import express, { Response } from 'express';
import { body, validationResult } from 'express-validator';
import { loadingPage } from '../services/logisticsLoadingPage';
import { LogisticsLoadingStatus, GuardDriverQueueTurnStatus, Prisma, PrismaClient, SecurityDriverQueueTurnStatus } from '@prisma/client';
import { protect } from '../middleware/auth';
import { requireWorkspaceAccess, WORKSPACE_PERMISSIONS, WORKSPACES } from '../middleware/workspace';
import { requireFeatureAccess, requireNarrowFeatureAccess, FEATURE_PERMISSIONS, FEATURES } from '../middleware/feature';
import { assertNoLegacyDispatchReferences } from '../services/dispatchMasterDataPolicy';
import { GuardQueueConflictError, GuardQueueValidationError, isGuardQueueTurnCurrentlyReady, queueTurnDriverIdentity, releaseGuardQueueReservation, reserveGuardQueueTurn } from '../services/guardDriverQueue';
import { cancelFinalizedOrdinaryLoading, cancelFinalizedPartnerLoading, loadingCancellationAccountingAuthority, LoadingCancellationAccountingAccessError, createSuccessorAllocationRevision, DispatchAllocationConflictError, LoadingRowConflictError, DispatchAllocationValidationError, finalizeCanonicalLoadingAllocations, saveCanonicalAllocationDraft } from '../services/dispatchAllocation';
import { DispatchCutoverBusyError, PilotSafetyPauseError } from '../services/dispatchCutover';
import { changeVisit, visitForLoading } from '../services/loadingVisit';
import { splitLoadingDraft } from '../services/splitLoadingDraft';
import { allocateLoadingNumber } from '../services/logisticsLoadingNumber';
import { correctExitedLoadingMeasurement, createPartnerCaseLoading, isMeasurementManager, readExitedMeasurementRows, readLoadingMeasurementCorrections, readPartnerCaseLoading, findLoadablePartnerDeliveries, retirePartnerLoadingDraft, savePartnerLoadingWizardDraft, withLogisticsLoadingReadScope } from '../services/dispatchAllocation';
import { randomUUID } from 'node:crypto';
import { partnerError, type Result } from '@sabalanerp/partner-sales-contracts';
import { ordinaryContractDispatchEligible, ordinaryLoadingEligible, assertOrdinaryContractsDispatchEligible } from '../services/ordinaryContractDispatchEligibility';
import { readAccountingDispatchContinuity } from '../services/accountingDispatchContinuity';
import { isCommerciallyFinal, commercialDeadlinePassed } from '../services/ordinaryContractLifecycle';
import { authorizePartnerLoading, PartnerLoadingCommandError } from '../services/partnerSales/fulfillment/loadingAuthority';
import { readPartnerLoadingSnapshot } from '../services/partnerSales/authorization/readSnapshot';
import { expandPersianSearchTokenVariants, normalizePersianSearchTokens } from '../services/crmCustomerSearch';
import { calculateLogisticsLinearQuantity, normalizeLoadingQuantity } from '../services/logisticsLineQuantity';
import { inferLogisticsContractUnit, resolveLogisticsContractRow } from '../services/logisticsContractRow';
import { readShipmentQuantityProjection } from '../services/shipmentQuantityProjectionStore';
import { PhysicalGateExitConflictError, PhysicalGateExitService, PhysicalGateExitValidationError } from '../services/physicalGateExit';

import { logisticsStoneReturnsRouter } from './stoneReturns';
import projectReturnVisitsRouter from './projectReturnVisits';
import projectReturnReceiptsRouter from './projectReturnReceipts';

const router = express.Router();
router.use('/stone-returns', logisticsStoneReturnsRouter);
router.use('/project-return-visits', projectReturnVisitsRouter);
router.use('/project-returns', projectReturnReceiptsRouter);
const respondPartnerLoading = (res: Response, result: Result<unknown>, successStatus = 200) => {
  res.setHeader('Cache-Control', 'private, no-store');
  return result.ok ? res.status(successStatus).json({ success: true, data: result.value })
    : res.status(result.error.status).json({ success: false, code: result.error.code, error: result.error.message });
};

const LINEAR_TOLERANCE = 0.5;
const EDITABLE_STATUS = 'DRAFT';
const FINALIZED_STATUS = 'FINALIZED';
const CANCELLED_STATUS = 'CANCELLED';

function dashboardDrivers(loading: {
  canonicalAllocationRevisions: { queueTurn: { admissionSnapshot: Prisma.JsonValue } }[];
  guardQueueTurns: { admissionSnapshot: Prisma.JsonValue }[];
  driverAssignments: { driverSnapshot: Prisma.JsonValue }[];
  driverSnapshot: Prisma.JsonValue;
}) {
  const turns = loading.canonicalAllocationRevisions.length
    ? loading.canonicalAllocationRevisions.map(revision => revision.queueTurn)
    : loading.guardQueueTurns;
  if (turns.length) return turns.map(queueTurn => {
    const { driverName, plate } = projectAccountingDispatchCandidateSummary({ queueTurn });
    return { driverName, plate };
  });

  const snapshots = loading.driverAssignments.length
    ? loading.driverAssignments.map(assignment => assignment.driverSnapshot)
    : loading.driverSnapshot ? [loading.driverSnapshot] : [];
  return snapshots.map(snapshot => {
    const driver = (snapshot ?? {}) as { firstName?: string; lastName?: string; vehiclePlate?: string };
    return {
      driverName: [driver.firstName, driver.lastName].filter(Boolean).join(' ').trim() || null,
      plate: typeof driver.vehiclePlate === 'string' ? driver.vehiclePlate.trim() || null : null,
    };
  });
}

function loadingListDriver(turn: { admissionSnapshot: Prisma.JsonValue }) {
  const { driver } = (turn.admissionSnapshot ?? {}) as { driver?: { firstName?: string; lastName?: string } };
  const { plate } = projectAccountingDispatchCandidateSummary({ queueTurn: turn });
  return { admissionSnapshot: {
    driver: { firstName: driver?.firstName, lastName: driver?.lastName },
    plate: { plate },
  } };
}

function finalizationPrerequisite(
  loading: Pick<Prisma.LogisticsLoadingGetPayload<object>, 'sourceKind' | 'status'>,
  canonicalDraftCount: number,
) {
  if (loading.sourceKind !== 'SALES_CONTRACT' || loading.status !== EDITABLE_STATUS) return null;
  return canonicalDraftCount > 0 ? 'CANONICAL_ALLOCATION_PRESENT' : 'CANONICAL_ALLOCATION_REQUIRED';
}

router.use(protect);

const withinManagerialLoading = (permission: express.RequestHandler): express.RequestHandler => (req: any, res, next) => {
  if (/^\/loadings(?:\/|$)/.test(req.path) && hasManagerialLoadingAuthority(req.user?.role)) {
    req.workspace = WORKSPACES.LOGISTICS;
    req.workspacePermission = WORKSPACE_PERMISSIONS.ADMIN;
    req.featurePermission = FEATURE_PERMISSIONS.ADMIN;
    return next();
  }
  return permission(req, res, next);
};
const canEdit = withinManagerialLoading(requireWorkspaceAccess(WORKSPACES.LOGISTICS, WORKSPACE_PERMISSIONS.EDIT));
const canView = withinManagerialLoading(requireWorkspaceAccess(WORKSPACES.LOGISTICS, WORKSPACE_PERMISSIONS.VIEW));
const canViewDashboard = requireFeatureAccess(FEATURES.LOGISTICS_DASHBOARD_VIEW, FEATURE_PERMISSIONS.VIEW);
const canViewLoadings = withinManagerialLoading(requireFeatureAccess(FEATURES.LOGISTICS_LOADINGS_VIEW, FEATURE_PERMISSIONS.VIEW));
router.use(createSalesInvoiceRouter({ db: prisma, workspace: 'logistics', view: [canView, canViewLoadings] }));
const canCreateLoadings = withinManagerialLoading(requireFeatureAccess(FEATURES.LOGISTICS_LOADINGS_CREATE, FEATURE_PERMISSIONS.EDIT));
const canEditLoadings = withinManagerialLoading(requireFeatureAccess(FEATURES.LOGISTICS_LOADINGS_EDIT, FEATURE_PERMISSIONS.EDIT));
const canFinalizeLoadings = withinManagerialLoading(requireFeatureAccess(FEATURES.LOGISTICS_LOADINGS_FINALIZE, FEATURE_PERMISSIONS.EDIT));
const canCancelLoadings = withinManagerialLoading(requireFeatureAccess(FEATURES.LOGISTICS_LOADINGS_CANCEL, FEATURE_PERMISSIONS.EDIT));
const canCreateCorrections = withinManagerialLoading(requireFeatureAccess(FEATURES.LOGISTICS_CORRECTIONS_CREATE, FEATURE_PERMISSIONS.EDIT));
const canViewDrivers = requireFeatureAccess(FEATURES.LOGISTICS_DRIVERS_VIEW, FEATURE_PERMISSIONS.VIEW);
const canManageDrivers = withinManagerialLoading(requireNarrowFeatureAccess(FEATURES.LOGISTICS_DRIVERS_MANAGE, FEATURE_PERMISSIONS.EDIT));
const physicalExit = new PhysicalGateExitService(prisma);

const managerPastExitError = (res: Response, error: unknown) => {
  if (error instanceof PhysicalGateExitValidationError) return res.status(400).json({ success: false, error: error.message });
  if (error instanceof PilotSafetyPauseError) return res.status(409).json({ success: false, error: 'ثبت خروج در توقف عملیاتی ارسال در دسترس نیست.' });
  if (error instanceof PhysicalGateExitConflictError || (error instanceof Prisma.PrismaClientKnownRequestError &&
    ['P2034', 'P2002'].includes(error.code))) {
    return res.status(409).json({ success: false, error: error instanceof PhysicalGateExitConflictError
      ? error.message : 'وضعیت بارگیری تغییر کرده است. اطلاعات را به‌روز کنید.' });
  }
  console.error('Manager past exit error:', error);
  return res.status(500).json({ success: false, error: 'ثبت یا بررسی خروج انجام‌شده ممکن نشد.' });
};

router.get('/loadings/:id/past-exit', async (req: any, res: Response) => {
  if (!hasManagerialLoadingAuthority(req.user.role)) return res.status(403).json({ success: false, error: 'دسترسی مدیریتی لازم است.' });
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({ success: true, data: await physicalExit.listPastExitWaybills(req.params.id) });
  } catch (error) { return managerPastExitError(res, error); }
});

router.get('/loadings/:id/current-exit-authorizations', async (req: any, res: Response) => {
  if (!hasManagerialLoadingAuthority(req.user.role)) return res.status(403).json({ success: false, error: 'دسترسی مدیریتی لازم است.' });
  try {
    const records = await physicalExit.listCurrentlyAuthorized(req.params.id);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({ success: true, data: records.map(item => ({ id: item.id, dispatchNumber: item.dispatchNumber })) });
  } catch (error) { return managerPastExitError(res, error); }
});

router.post('/loadings/:id/past-exit', async (req: any, res: Response) => {
  if (!hasManagerialLoadingAuthority(req.user.role)) return res.status(403).json({ success: false, error: 'دسترسی مدیریتی لازم است.' });
  const { waybillId, occurredAt, explanation, notifyBuyer } = req.body ?? {};
  if (typeof waybillId !== 'string' || !waybillId.trim() || typeof occurredAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(occurredAt) ||
      typeof notifyBuyer !== 'boolean' || (explanation !== undefined && (typeof explanation !== 'string' || explanation.length > 2000))) {
    return res.status(400).json({ success: false, error: 'بارنامه، زمان خروج یا تنظیم پیامک نامعتبر است.' });
  }
  const canonicalTime = occurredAt.replace(/(\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/,
    (_match, seconds, fraction = '') => `${seconds}.${fraction.padEnd(3, '0')}Z`);
  const departure = new Date(canonicalTime);
  if (!Number.isFinite(departure.getTime()) || departure.toISOString() !== canonicalTime) {
    return res.status(400).json({ success: false, error: 'زمان واقعی خروج نامعتبر است.' });
  }
  try {
    const data = await physicalExit.recordPastExit({ loadingId: req.params.id, waybillId, occurredAt: departure,
      explanation, notifyBuyer, actorId: req.user.id, actorRole: req.user.role });
    return res.status(201).json({ success: true, data: { id: data.id, occurredAt: data.occurredAt, recordedAt: data.recordedAt } });
  } catch (error) { return managerPastExitError(res, error); }
});

router.get('/loadings/:id/visit', canView, canViewLoadings, async (req: any, res: Response) => {
  try {
    const data = await withLogisticsLoadingReadScope(prisma, { actorId: req.user.id, correlationId: randomUUID() }, async ({ database, where }) => {
      const turn = await visitForLoading(database, req.params.id);
      if (!turn?.loadingId) return null;
      const rows = await database.logisticsLoading.findMany({ where: where({
        OR: [{ id: turn.loadingId }, { visitTurnId: turn.id }], status: { in: ['DRAFT','FINALIZED'] },
      }), orderBy: [{ deliveryOrder: 'asc' }, { createdAt: 'asc' }], select: {
        id: true, loadingNumber: true, status: true, updatedAt: true, customer: { select: { firstName: true, lastName: true, companyName: true } },
        project: { select: { projectName: true, address: true } }, partnerCaseId: true,
        canonicalAllocationDrafts: { where: { queueTurnId: turn.id }, select: { lines: { select: {
          sourceContractItemId: true, productRowId: true, unit: true, quantity: true, snapshot: true,
        } } } },
      } });
      if (!rows.some(row => row.id === req.params.id)) return null;
      const bills = await database.accountingDispatchWaybill.findMany({ where: { status: 'ISSUED',
        candidate: { allocationRevision: { queueTurnId: turn.id, loadingId: { in: rows.map(r => r.id) } } } },
        select: { number: true, exitAuthorizations: { select: { id: true, issuedAt: true, guardDiscrepancy: true, revocationReason: true } } } });
      const reopened = await database.guardDriverQueueEvent.findFirst({ where: {
        turnId: turn.id, eventType: 'VISIT_LOADINGS_CHANGED', payload: { path: ['action'], equals: 'reopen' },
      }, orderBy: { recordedAt: 'desc' }, select: { recordedAt: true } });
      const snap = turn.admissionSnapshot as any;
      return { id: turn.id, version: turn.visitVersion, adding: turn.addingLoading,
        open: ['RESERVED_FOR_LOADING','LOADING_FINALIZED'].includes(turn.status), manager: isMeasurementManager(req.user.role),
        discrepancy: bills.flatMap(b => b.exitAuthorizations).find(a => a.guardDiscrepancy)?.revocationReason,
        confirmed: bills.some(b => b.exitAuthorizations.some(a => !reopened || a.issuedAt >= reopened.recordedAt)), bills: bills.map(b => b.number.toString()),
        driver: [snap?.driver?.firstName, snap?.driver?.lastName, snap?.plate?.plate].filter(Boolean).join(' · '),
        rows: rows.map(({ canonicalAllocationDrafts, ...row }) => ({ ...row,
          lines: canonicalAllocationDrafts.flatMap(d => d.lines.map(({ snapshot, ...line }) => ({
            ...line, name: (snapshot as any)?.productName ?? (snapshot as any)?.row?.description,
            contract: (snapshot as any)?.contractNumber,
          }))) })) };
    });
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({ success: true, data });
  } catch { return res.status(409).json({ success: false, error: 'بررسی بارگیری‌های مرتبط ممکن نشد.' }); }
});

router.post('/loadings/:id/visit', canEdit, canCreateLoadings, canEditLoadings, canManageDrivers, async (req: any, res: Response) => {
  const { action, version, targetId, expected, order } = req.body ?? {};
  if (!Number.isSafeInteger(version)) return res.status(400).json({ success: false, error: 'نسخه مراجعه معتبر نیست.' });
  try {
    if (action === 'attach') return res.sendStatus(400);
    if (action === 'create') {
      const { projectId, deliveryId, idempotencyKey } = req.body;
      const visit = { loadingId: req.params.id, version };
      if (deliveryId) {
        const result = await createPartnerCaseLoading(prisma, { expected, deliveryId, visit, idempotencyKey,
          actorId: req.user.id, correlationId: randomUUID(), reason: 'افزودن بارگیری برای همین راننده' });
        return respondPartnerLoading(res, result, result.ok && !result.value.replayed ? 201 : 200);
      }
      if (!projectId || typeof projectId !== 'string') return res.sendStatus(400);
      const project = await getProjectWithCustomer(projectId);
      if (!project || !(await buildRemainingForProject(project.id)).groups.length)
        throw new GuardQueueConflictError('پروژهٔ انتخابی ماندهٔ قابل بارگیری ندارد.');
      const data = await prisma.$transaction(async tx => {
        const draft = await tx.logisticsLoading.create({ data: { loadingNumber: await allocateLoadingNumber(tx),
          customerId: project.customerId, projectId, createdBy: req.user.id, loadingDate: new Date() } });
        await changeVisit(tx, { ...visit, actorId: req.user.id, manager: false, action: 'attach', targetId: draft.id });
        return { loadingId: draft.id };
      }, { isolationLevel: 'Serializable', timeout: 30000 });
      return res.status(201).json({ success: true, data });
    }
    const data = await prisma.$transaction(tx => changeVisit(tx, { actorId: req.user.id, manager: isMeasurementManager(req.user.role),
      loadingId: req.params.id, action, version, targetId, expected, order }), { isolationLevel: 'Serializable', timeout: 30000 });
    return res.json({ success: true, data });
  } catch (e) {
    return res.status(409).json({ success: false, error: e instanceof GuardQueueConflictError ? e.message : 'وضعیت بارگیری تغییر کرد. صفحه را به‌روز کنید.' });
  }
});

router.post('/loadings/:id/split-drivers', canEdit, canCreateLoadings, canEditLoadings, canManageDrivers, async (req: any, res: Response) => {
  const turnIds = req.body?.turnIds;
  if (!Array.isArray(turnIds) || turnIds.some(id => typeof id !== 'string' || !id.trim()))
    return res.status(400).json({ success: false, error: 'فهرست رانندگان نامعتبر است.' });
  try {
    const data = await prisma.$transaction(tx => splitLoadingDraft(tx, {
      loadingId: req.params.id, actorId: req.user.id, expected: req.body.expected, turnIds,
    }), { isolationLevel: 'Serializable', timeout: 30000 });
    return res.json({ success: true, data });
  } catch (error) {
    if (error instanceof GuardQueueConflictError) return res.status(409).json({ success: false, error: error.message });
    return res.status(409).json({ success: false, error: 'تفکیک انجام نشد. وضعیت پیش‌نویس و رزروها را دوباره بررسی کنید.' });
  }
});

router.put('/loadings/:id/transport', canEdit, canEditLoadings, canManageDrivers, async (req: any, res: Response) => {
  try {
    const result = await selectLoadingTransport(prisma, { loadingId: req.params.id, actorId: req.user.id,
      mode: req.body.mode, expected: req.body.expected, correlationId: req.get('X-Correlation-Id') });
    return res.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof PartnerLoadingCommandError) return respondPartnerLoading(res, { ok: false, error: error.error });
    if (error instanceof GuardQueueConflictError || error instanceof GuardQueueValidationError || error instanceof PilotSafetyPauseError)
      return res.status(error instanceof GuardQueueValidationError ? 400 : 409).json({ success: false, error: error.message });
    console.error('Loading transport change failed:', error);
    return res.status(500).json({ success: false, error: 'تغییر نوع بارگیری ناموفق بود.' });
  }
});

router.post('/canonical-driver-queue/:id/reserve', canEdit, canManageDrivers, async (req: any, res: Response) => {
  try {
    const loadingId = String(req.body.loadingId || '').trim();
    if (!loadingId) return res.status(400).json({ success: false, error: 'loadingId is required.' });
    const turn = await reserveGuardQueueTurn(prisma, { turnId: req.params.id, loadingId, actorId: req.user.id,
      expected: req.body.expected, reason: req.body.reason, correlationId: req.get('X-Correlation-Id') });
    return res.json({ success: true, data: {
      ...turn, driverId: queueTurnDriverIdentity(turn), vehicleId: turn.driverSource === 'CUSTOMER_PICKUP' ? turn.id : turn.companyVehicleId || turn.externalVehicleId,
    } });
  } catch (error) {
    if (error instanceof PartnerLoadingCommandError) return respondPartnerLoading(res, { ok: false, error: error.error });
    if (error instanceof GuardQueueConflictError || error instanceof PilotSafetyPauseError) return res.status(409).json({ success: false, error: error.message });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') return res.status(409).json({ success: false, error: 'The queue turn changed during reservation.' });
    if (error instanceof GuardQueueValidationError) return res.status(400).json({ success: false, error: error.message });
    console.error('Canonical queue reservation error:', error);
    return res.status(500).json({ success: false, error: 'Canonical queue reservation failed.' });
  }
});

router.post('/canonical-driver-queue/:id/release', canEdit, canManageDrivers, async (req: any, res: Response) => {
  try {
    const turn = await releaseGuardQueueReservation(prisma, {
      turnId: req.params.id, loadingId: String(req.body.loadingId || '').trim(), actorId: req.user.id, reason: String(req.body.reason || ''),
      correlationId: req.get('X-Correlation-Id'),
    });
    return res.json({ success: true, data: {
      ...turn, driverId: queueTurnDriverIdentity(turn), vehicleId: turn.driverSource === 'CUSTOMER_PICKUP' ? turn.id : turn.companyVehicleId || turn.externalVehicleId,
    } });
  } catch (error) {
    if (error instanceof PartnerLoadingCommandError) return respondPartnerLoading(res, { ok: false, error: error.error });
    if (error instanceof GuardQueueConflictError) return res.status(409).json({ success: false, error: error.message });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') return res.status(409).json({ success: false, error: 'The queue reservation changed during release.' });
    if (error instanceof GuardQueueValidationError) return res.status(400).json({ success: false, error: error.message });
    console.error('Canonical queue reservation release error:', error);
    return res.status(500).json({ success: false, error: 'Canonical queue reservation release failed.' });
  }
});

router.put('/loadings/:id/canonical-allocations/:queueTurnId', canEdit, canEditLoadings, async (req: any, res: Response) => {
  try {
    const draft = await saveCanonicalAllocationDraft(prisma, {
      loadingId: req.params.id, queueTurnId: req.params.queueTurnId, expectedUpdatedAt: req.body.expectedUpdatedAt,
      lines: Array.isArray(req.body.lines) ? req.body.lines : [], actorId: req.user.id,
      expected: req.body.expected, reason: req.body.reason, correlationId: req.get('X-Correlation-Id'),
    });
    return res.json({ success: true, data: draft });
  } catch (error) {
    if (error instanceof PartnerLoadingCommandError) return respondPartnerLoading(res, { ok: false, error: error.error });
    if (error instanceof DispatchAllocationConflictError || error instanceof PilotSafetyPauseError) return res.status(409).json({ success: false, error: error.message });
    if (error instanceof DispatchAllocationValidationError) return res.status(400).json({ success: false, error: error.message });
    console.error('Canonical allocation draft error:', error);
    return res.status(500).json({ success: false, error: 'Canonical allocation draft failed.' });
  }
});

router.put('/loadings/:id/partner-draft', canEdit, canEditLoadings, async (req: any, res: Response) => {
  try {
    return respondPartnerLoading(res, await savePartnerLoadingWizardDraft(prisma, {
      loadingId: req.params.id, actorId: req.user.id, expected: req.body?.expected, expectedUpdatedAt: req.body.expectedUpdatedAt, rowIds: req.body?.rowIds,
      notes: req.body?.notes, allocations: req.body?.allocations, reason: 'ذخیره پیش‌نویس بارگیری',
      correlationId: req.get('X-Correlation-Id') || randomUUID(),
    }));
  } catch (error) {
    if (error instanceof PilotSafetyPauseError) return respondPartnerLoading(res, { ok: false, error: partnerError('DEPENDENCY_BLOCKED') });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034')
      return respondPartnerLoading(res, { ok: false, error: partnerError('STATE_CONFLICT') });
    console.error('Partner loading wizard draft save failed:', error);
    return res.status(500).json({ success: false, error: 'ذخیره پیش‌نویس بارگیری ناموفق بود.' });
  }
});

router.post('/allocation-revisions/:id/successor', canEdit, canFinalizeLoadings, async (req: any, res: Response) => {
  try {
    const batch = await createSuccessorAllocationRevision(prisma, {
      predecessorRevisionId: req.params.id, lines: Array.isArray(req.body.lines) ? req.body.lines : [],
      idempotencyKey: String(req.get('Idempotency-Key') || req.body.idempotencyKey || ''), actorId: req.user.id,
      effectiveAuthority: { actorRole: req.user.role, workspace: 'logistics', workspacePermission: String((req as any).workspacePermission || 'MANAGE') },
    });
    return res.status(201).json({ success: true, data: batch });
  } catch (error) {
    if (error instanceof DispatchAllocationConflictError) return res.status(409).json({ success: false, error: error.message });
    if (error instanceof DispatchAllocationValidationError) return res.status(400).json({ success: false, error: error.message });
    console.error('Successor allocation error:', error);
    return res.status(500).json({ success: false, error: 'Successor allocation failed.' });
  }
});

const toNumber = (value: unknown, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const decimalInput = (value: unknown) => new ExactQuantityDecimal(exactQuantityText(value));

const normalizeDigits = (value: unknown): string => {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value)
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/\D/g, '');
};

const normalizePhoneSearch = (value: unknown): string => {
  const digits = normalizeDigits(value);
  if (digits.startsWith('0098')) return `0${digits.slice(4)}`;
  if (digits.startsWith('98') && digits.length === 12) return `0${digits.slice(2)}`;
  if (digits.startsWith('9') && digits.length === 10) return `0${digits}`;
  return digits;
};

const isLinearUnit = (unit?: string | null) => {
  const normalized = String(unit || '').toLowerCase();
  return ['meter', 'linear_meter', 'linear-meter', 'm'].includes(normalized) || normalized.includes('طول');
};

const unitLabel = (unit: string) => {
  if (unit === 'meter') return 'متر طول';
  if (unit === 'squareMeter') return 'متر مربع';
  if (unit === 'count') return 'عدد';
  return unit;
};

const productDisplayName = (product: any, snapshot?: any) => {
  return snapshot?.stoneName || snapshot?.name || product?.namePersian || product?.name || 'محصول';
};

const getDeliverableQuantity = (item: any, snapshot: any, unit: string) => {
  if (unit === 'meter') {
    const length = toNumber(snapshot?.length ?? snapshot?.actualLength ?? snapshot?.actualLengthMeters);
    const lengthM = snapshot?.lengthUnit === 'cm' ? length / 100 : length;
    const quantity = toNumber(snapshot?.quantity, 1);
    const total = lengthM * quantity;
    return total > 0 ? Number(total) : toNumber(item.quantity);
  }

  if (unit === 'squareMeter') {
    const squareMeters = toNumber(snapshot?.squareMeters);
    if (squareMeters > 0) return Number(squareMeters);
    const preparedQuantity = toNumber(snapshot?.preparedQuantity);
    if (preparedQuantity > 0) return Number(preparedQuantity);
  }

  if (unit === 'ton') {
    const preparedQuantity = toNumber(snapshot?.preparedQuantity);
    if (preparedQuantity > 0) return Number(preparedQuantity);
  }

  return toNumber(snapshot?.preparedQuantity ?? snapshot?.quantity ?? item.quantity);
};

const productSnapshotFor = (contract: any, item: any) => {
  const snapshot = resolveLogisticsContractRow(contract?.contractData, item);
  const unit = inferLogisticsContractUnit(item, snapshot);
  const contractedQuantity = getDeliverableQuantity(item, snapshot, unit);
  return {
    productId: item.productId,
    productType: item.productType,
    name: productDisplayName(item.product, snapshot),
    catalogName: item.product?.namePersian || item.product?.name || null,
    quantity: contractedQuantity,
    rowQuantity: toNumber(item.quantity),
    unit,
    width: snapshot?.width ?? item.product?.widthValue ?? null,
    thickness: snapshot?.thickness ?? item.product?.thicknessValue ?? null,
    length: snapshot?.length ?? snapshot?.actualLength ?? snapshot?.actualLengthMeters ?? null,
    lengthUnit: snapshot?.lengthUnit ?? null,
    squareMeters: snapshot?.squareMeters ?? null,
    preparedQuantity: snapshot?.preparedQuantity ?? null,
    preparedUnit: snapshot?.preparedUnit ?? null,
    services: snapshot?.services || snapshot?.selectedServices || [],
    tools: snapshot?.tools || snapshot?.selectedTools || [],
    finishing: snapshot?.finishing || snapshot?.stoneFinishing || null,
    description: item.description || snapshot?.description || null,
    snapshot
  };
};

const productGroupKey = (item: any, snapshot: any) => [
  item.productId, item.productType || '', snapshot.unit,
  snapshot.width ?? '', snapshot.thickness ?? '',
  JSON.stringify(snapshot.services || []), JSON.stringify(snapshot.tools || []),
  JSON.stringify(snapshot.finishing || null)
].join('|');

const getProjectWithCustomer = async (projectId: string) => {
  return prisma.projectAddress.findUnique({
    where: { id: projectId },
    include: { customer: true }
  });
};

const getProjectContracts = async (projectId: string, customerId: string) => {
  const contracts = await prisma.salesContract.findMany({
    where: {
      customerId,
      partnerCaseId: null,
      isInactive: false,
      status: { notIn: ['CANCELLED', 'EXPIRED'] as any },
      contractData: {
        path: ['projectId'],
        equals: projectId
      }
    },
    include: {
      items: {
        where: { retiredAt: null },
        include: { product: true },
        orderBy: { createdAt: 'asc' }
      }
    },
    orderBy: { createdAt: 'asc' }
  });

  if (!contracts.length) return [];

  const mode = await readAccountingDispatchContinuity(prisma);
  const records = mode.activatedAt && contracts.every(contract => !contract.partnerKind)
    ? []
    : await prisma.accountingFinancialRecord.findMany({
      where: { contractId: { in: contracts.map(contract => contract.id) }, status: { not: 'VOIDED' }, voidedAt: null },
      select: { contractId: true, financiallyApprovedAt: true },
    });
  const recordedContractIds = new Set(records.map(record => record.contractId));
  const approvedContractIds = new Set(records.filter(record => record.financiallyApprovedAt).map(record => record.contractId));
  const eligible = await Promise.all(contracts.map(async contract => {
    if (contract.partnerKind && !approvedContractIds.has(contract.id)) return false;
    if (mode.activatedAt) return isCommerciallyFinal(contract) && !commercialDeadlinePassed(contract);
    return recordedContractIds.has(contract.id) && await ordinaryContractDispatchEligible(prisma, contract);
  }));
  return contracts.filter((_contract, index) => eligible[index]);
};

const getConsumptionByItemIds = async (itemIds: string[]) => {
  if (!itemIds.length) return new Map<string, number>();

  const lines = await prisma.logisticsLoadingLine.findMany({
    where: {
      sourceContractItemId: { in: itemIds },
      loading: { status: FINALIZED_STATUS as any }
    },
    select: { sourceContractItemId: true, quantity: true }
  });

  const corrections = await prisma.logisticsLoadingCorrection.findMany({
    where: { sourceContractItemId: { in: itemIds } },
    select: { sourceContractItemId: true, deltaQuantity: true }
  });

  const totals = new Map<string, number>();
  for (const line of lines) {
    totals.set(line.sourceContractItemId, (totals.get(line.sourceContractItemId) || 0) + toNumber(line.quantity));
  }
  for (const correction of corrections) {
    totals.set(correction.sourceContractItemId, (totals.get(correction.sourceContractItemId) || 0) + toNumber(correction.deltaQuantity));
  }
  return totals;
};

const buildRemainingForProject = async (projectId: string) => {
  const project = await getProjectWithCustomer(projectId);
  if (!project) {
    throw new Error('Project not found');
  }

  const contracts = await getProjectContracts(projectId, project.customerId);
  const projections = await Promise.all(contracts.map(contract => readShipmentQuantityProjection(prisma, { contractId: contract.id })));
  const balances = new Map(projections.flatMap(projection => projection.rows).map(row => [row.contractItemId, row]));
  const groups = new Map<string, any>();

  for (const contract of contracts) {
    contract.items.forEach((item) => {
      const balance = balances.get(item.id);
      if (!balance || balance.health !== 'CURRENT' || !balance.quantities || !balance.canAuthorizeLoading) return;
      const snapshot = productSnapshotFor(contract, item);
      const unit = balance.unit;
      const contractedQuantity = new ExactQuantityDecimal(balance.quantities.contracted);
      const remainingQuantity = normalizeLoadingQuantity(balance.quantities.availableToLoad, unit);
      const finalizedLoadedQuantity = new ExactQuantityDecimal(balance.quantities.finalizedReserved)
        .plus(balance.quantities.physicallyDispatched);
      snapshot.quantity = contractedQuantity.toNumber();
      snapshot.unit = unit;
      const groupKey = productGroupKey(item, snapshot);

      if (!groups.has(groupKey)) {
        groups.set(groupKey, {
          groupKey,
          productId: item.productId,
          unit,
          unitLabel: unitLabel(unit),
          productType: item.productType,
          displayName: snapshot.name,
          productSnapshot: snapshot,
          contractedTotal: new ExactQuantityDecimal(0),
          finalizedLoadedTotal: new ExactQuantityDecimal(0),
          remainingTotal: new ExactQuantityDecimal(0),
          sources: []
        });
      }

      const group = groups.get(groupKey);
      group.contractedTotal = group.contractedTotal.plus(contractedQuantity);
      group.finalizedLoadedTotal = group.finalizedLoadedTotal.plus(finalizedLoadedQuantity);
      group.remainingTotal = group.remainingTotal.plus(remainingQuantity);
      group.sources.push({
        contractId: contract.id,
        contractNumber: contract.contractNumber,
        contractStatus: contract.status,
        contractItemId: item.id,
        productRowId: item.productRowId,
        productId: item.productId,
        productType: item.productType,
        unit,
        unitLabel: unitLabel(unit),
        contractedQuantity: contractedQuantity.toNumber(),
        finalizedLoadedQuantity: finalizedLoadedQuantity.toNumber(),
        remainingQuantity: remainingQuantity.toNumber(),
        remainingQuantityExact: remainingQuantity.toFixed(),
        productSnapshot: snapshot
      });
    });
  }

  return {
    project: {
      id: project.id,
      projectName: project.projectName,
      address: project.address,
      city: project.city,
      customerId: project.customerId,
      customerName: `${project.customer.firstName} ${project.customer.lastName}`.trim(),
      companyName: project.customer.companyName
    },
    groups: Array.from(groups.values())
      .map((group) => ({
        ...group,
        contractedTotal: Number(group.contractedTotal),
        finalizedLoadedTotal: Number(group.finalizedLoadedTotal),
        remainingTotal: Number(group.remainingTotal),
        sources: group.sources.sort((a: any, b: any) => a.contractNumber.localeCompare(b.contractNumber))
      }))
      .filter((group) => group.remainingTotal > 0)
  };
};

const customerDisplayName = (customer: any) => {
  return `${customer.firstName || ''} ${customer.lastName || ''}`.trim() || customer.companyName || 'Customer';
};

const searchFields = (term: string) => {
  const contains = { contains: term, mode: 'insensitive' as const };
  return [
    { firstName: contains },
    { lastName: contains },
    { companyName: contains },
    { brandName: contains },
    { nationalCode: contains },
    { projectManagerName: contains },
    { referrerFirstName: contains },
    { referrerLastName: contains }
  ];
};

const projectNameSearch = (terms: string[]): Prisma.ProjectAddressWhereInput => ({
  isActive: true,
  OR: (['projectName', 'projectManagerName'] as const).map(field => ({
    AND: terms.map(term => ({
      OR: expandPersianSearchTokenVariants(term).map(variant => ({
        [field]: { contains: variant, mode: 'insensitive' }
      }))
    }))
  }))
});

const customerSearchWhere = (search: string, terms: string[], phoneContains: any): Prisma.CrmCustomerWhereInput => ({
  isActive: true,
  ...(search ? {
    OR: [
      ...searchFields(search),
      ...(terms.length ? [
        { AND: terms.map(term => ({ OR: expandPersianSearchTokenVariants(term).flatMap(searchFields) })) },
        { projectAddresses: { some: projectNameSearch(terms) } }
      ] : []),
      { projectAddresses: { some: { isActive: true, address: { contains: search, mode: 'insensitive' } } } },
      ...(phoneContains ? [
        { phoneNumbers: { some: { number: phoneContains } } },
        { homeNumber: phoneContains },
        { workNumber: phoneContains },
        { projectManagerNumber: phoneContains },
        { referrerPhoneNumber: phoneContains },
        { primaryContact: { is: { phone: phoneContains } } },
        { primaryContact: { is: { mobile: phoneContains } } },
        { contacts: { some: { OR: [{ phone: phoneContains }, { mobile: phoneContains }] } } },
        { projectAddresses: { some: { projectManagerNumber: phoneContains } } },
        { projectAddresses: { some: { marketerPhoneNumber: phoneContains } } }
      ] : [])
    ]
  } : {})
});

const loadableProjectsForCustomer = async (customerId: string, projectId?: string) => {
  const projects = await prisma.projectAddress.findMany({
    where: { customerId, isActive: true, ...(projectId ? { id: projectId } : {}) },
    include: { customer: true },
    orderBy: { updatedAt: 'desc' }
  });

  const loadableProjects: Array<{ project: any; remainingCount: number; remainingTotal: number }> = [];
  for (const project of projects) {
    const remaining = await buildRemainingForProject(project.id);
    if (remaining.groups.length > 0) {
      loadableProjects.push({
        project,
        remainingCount: remaining.groups.length,
        remainingTotal: remaining.groups.reduce((sum, group) => sum.plus(group.remainingTotal), new ExactQuantityDecimal(0)).toNumber()
      });
    }
  }

  return loadableProjects;
};

const buildDriverSnapshot = (driver: any, override: any = {}) => ({
  driverId: driver?.id || null,
  vehiclePairId: driver?.id || null,
  firstName: override.firstName ?? driver?.firstName ?? '',
  lastName: override.lastName ?? driver?.lastName ?? '',
  vehiclePlate: override.vehiclePlate ?? driver?.vehiclePlate ?? '',
  vehicleType: override.vehicleType ?? driver?.vehicleType ?? '',
  phone: override.phone ?? driver?.phone ?? '',
  nationalCode: override.nationalCode ?? driver?.nationalCode ?? '',
  capturedAt: new Date().toISOString()
});

const validateDriverSnapshot = (snapshot: any) => {
  const required = ['firstName', 'lastName', 'vehiclePlate', 'vehicleType', 'phone', 'nationalCode'];
  return required.every((field) => String(snapshot?.[field] || '').trim().length > 0);
};

const releaseQueueTurn = async (tx: Prisma.TransactionClient, loadingId: string) => {
  const existingAssignmentCount = await tx.logisticsLoadingDriverAssignment.count({ where: { loadingId } });
  assertNoLegacyDispatchReferences({ queueTurnIds: [], existingAssignmentCount, vehiclePairId: null });
  await tx.securityDriverQueueTurn.updateMany({
    where: { loadingId, status: SecurityDriverQueueTurnStatus.RESERVED },
    data: { status: SecurityDriverQueueTurnStatus.ENTERED_LOADING_AREA, loadingId: null, driverRequestId: null, reservedAt: null, reservedBy: null, reservedPosition: null }
  });
};

const pairIsCompleteForLoading = (pair: any) => Boolean(
  pair?.homeAddress &&
  pair?.relativePhone &&
  ['DRIVER_LICENSE', 'VEHICLE_CARD', 'DRIVER_PHOTO'].every((category) => pair.photos?.some((photo: any) => photo.category === category))
);

const reconcileDriverAssignments = async (tx: Prisma.TransactionClient, loadingId: string, queueTurnIds: string[], actorId: string) => {
  const selectedIds = Array.from(new Set((queueTurnIds || []).filter(Boolean)));
  const existing = await tx.logisticsLoadingDriverAssignment.findMany({ where: { loadingId } });
  assertNoLegacyDispatchReferences({ queueTurnIds: selectedIds, existingAssignmentCount: existing.length, vehiclePairId: null });
  const existingIds = new Set(existing.map((assignment) => assignment.queueTurnId));
  const selectedSet = new Set(selectedIds);
  const removed = existing.filter((assignment) => !selectedSet.has(assignment.queueTurnId));

  if (removed.length) {
    await tx.logisticsLoadingDriverAssignment.deleteMany({ where: { id: { in: removed.map((assignment) => assignment.id) } } });
    await tx.securityDriverQueueTurn.updateMany({
      where: { id: { in: removed.map((assignment) => assignment.queueTurnId) }, status: SecurityDriverQueueTurnStatus.RESERVED, loadingId },
      data: { status: SecurityDriverQueueTurnStatus.ENTERED_LOADING_AREA, loadingId: null, reservedAt: null, reservedBy: null, reservedPosition: null }
    });
  }

  for (const queueTurnId of selectedIds) {
    const turn = await tx.securityDriverQueueTurn.findUnique({ where: { id: queueTurnId }, include: { vehiclePair: { include: { photos: true } }, loading: true } });
    if (!turn || !turn.vehiclePair.isActive) throw new Error('Selected driver queue turn is not active');
    if (turn.status === SecurityDriverQueueTurnStatus.RESERVED && turn.loadingId !== loadingId) throw new Error('Selected driver is reserved for another loading');
    if (turn.status !== SecurityDriverQueueTurnStatus.ENTERED_LOADING_AREA && turn.status !== SecurityDriverQueueTurnStatus.RESERVED) throw new Error('Selected driver has not been entered into the loading area by security');
    if (!pairIsCompleteForLoading(turn.vehiclePair)) throw new Error('Selected driver registry information must be completed by security');
    if (turn.status === SecurityDriverQueueTurnStatus.ENTERED_LOADING_AREA) {
      await tx.securityDriverQueueTurn.update({
        where: { id: turn.id },
        data: { status: SecurityDriverQueueTurnStatus.RESERVED, loadingId, reservedAt: new Date(), reservedBy: actorId }
      });
    }
    if (!existingIds.has(queueTurnId)) {
      await tx.logisticsLoadingDriverAssignment.create({
        data: {
          loadingId,
          queueTurnId,
          vehiclePairId: turn.vehiclePairId,
          driverSnapshot: buildDriverSnapshot(turn.vehiclePair) as Prisma.InputJsonValue,
          createdBy: actorId
        }
      });
    }
  }
};

const replaceDriverAllocationRecords = async (tx: Prisma.TransactionClient, loadingId: string, allocationCreatesByTurn: Map<string, any[]>) => {
  const assignments = await tx.logisticsLoadingDriverAssignment.findMany({ where: { loadingId } });
  await tx.logisticsLoadingDriverAllocation.deleteMany({ where: { assignment: { loadingId } } });
  for (const assignment of assignments) {
    const allocationCreates = allocationCreatesByTurn.get(assignment.queueTurnId) || [];
    if (!allocationCreates.length) continue;
    await tx.logisticsLoadingDriverAllocation.createMany({
      data: allocationCreates.map((allocation) => ({
        assignmentId: assignment.id,
        sourceContractId: allocation.sourceContractId,
        sourceContractItemId: allocation.sourceContractItemId,
        productId: allocation.productId,
        quantity: allocation.quantity,
        unit: allocation.unit,
        khatRas: allocation.khatRas,
        pieceCount: allocation.pieceCount,
        plus: allocation.plus,
        minus: allocation.minus,
        productSnapshot: allocation.productSnapshot as Prisma.InputJsonValue,
        sourceSnapshot: allocation.sourceSnapshot as Prisma.InputJsonValue,
        calculationSnapshot: allocation.calculationSnapshot as Prisma.InputJsonValue,
        notes: allocation.notes
      }))
    });
  }
};

const linePayloadToCreate = async (line: any) => {
  const sourceItem = await prisma.contractItem.findUnique({
    where: { id: line.sourceContractItemId },
    include: {
      product: true,
      contract: true
    }
  });

  if (!sourceItem || sourceItem.retiredAt) {
    throw new Error('Source contract item not found');
  }
  if (sourceItem.contract.isInactive) {
    throw new Error('Inactive contracts cannot be used for new loading operations');
  }

  const financiallyApprovedRecord = await prisma.accountingFinancialRecord.findFirst({
    where: {
      contractId: sourceItem.contractId,
      financiallyApprovedAt: { not: null }
    },
    select: { id: true }
  });

  if (!financiallyApprovedRecord && (sourceItem.contract.partnerKind || sourceItem.contract.partnerCaseId)) {
    throw new Error('Contract is not financially approved for logistics loading');
  }
  if (!await ordinaryLoadingEligible(prisma, sourceItem.contract)) {
    throw new DispatchAllocationConflictError('قرارداد برای بارگیری باید قطعی و دارای تأیید مالی، مجوز مدیر یا پوشش کامل دریافت و اعتبار باشد.');
  }

  const unit = String(line.unit || inferLogisticsContractUnit(sourceItem, null));
  const khatRas = line.khatRas === undefined || line.khatRas === null || line.khatRas === '' ? null : decimalInput(line.khatRas);
  const pieceCount = line.pieceCount === undefined || line.pieceCount === null || line.pieceCount === '' ? null : decimalInput(line.pieceCount);
  const plus = decimalInput(line.plus || 0);
  const minus = decimalInput(line.minus || 0);
  const rawQuantity = khatRas !== null && pieceCount !== null
    ? calculateLogisticsLinearQuantity(khatRas, pieceCount, plus, minus)
    : decimalInput(line.quantity);
  const calculated = normalizeLoadingQuantity(rawQuantity, unit);
  if (rawQuantity.gt(0) && calculated.isZero()) {
    throw new DispatchAllocationValidationError('مقدار بارگیری پس از گرد کردن به دو رقم اعشار باید بیشتر از صفر باشد.');
  }
  const productSnapshot = productSnapshotFor(sourceItem.contract, sourceItem);
  const projection = await readShipmentQuantityProjection(prisma, { contractId: sourceItem.contractId });
  const balance = projection.rows.find(row => row.contractItemId === sourceItem.id && row.productRowId === sourceItem.productRowId);
  if (!balance || balance.health !== 'CURRENT' || !balance.quantities || !balance.canAuthorizeLoading || balance.unit !== unit) {
    throw new DispatchAllocationConflictError('مانده معتبر این ردیف برای بارگیری در دسترس نیست؛ اطلاعات ارسال را بررسی کنید.');
  }
  productSnapshot.quantity = new ExactQuantityDecimal(balance.quantities.contracted).toNumber();
  productSnapshot.unit = balance.unit;

  return {
    sourceContractId: sourceItem.contractId,
    sourceContractItemId: sourceItem.id,
    productRowId: sourceItem.productRowId,
    productId: sourceItem.productId,
    quantity: calculated,
    unit,
    khatRas,
    pieceCount,
    plus,
    minus,
    productSnapshot,
    sourceSnapshot: {
      ...line.sourceSnapshot,
      contractId: sourceItem.contractId,
      contractNumber: sourceItem.contract.contractNumber,
      contractItemId: sourceItem.id,
      productRowId: sourceItem.productRowId,
      groupKey: productGroupKey(sourceItem, productSnapshot),
      contractedQuantity: productSnapshot.quantity,
      remainingQuantityExact: normalizeLoadingQuantity(balance.quantities.availableToLoad, unit).toFixed(),
      remainingQuantity: normalizeLoadingQuantity(balance.quantities.availableToLoad, unit).toNumber()
    },
    calculationSnapshot: {
      formula: khatRas !== null && pieceCount !== null ? 'khatRas * pieceCount + plus - minus' : 'direct',
      khatRas: khatRas?.toFixed() ?? null,
      pieceCount: pieceCount?.toFixed() ?? null,
      plus: plus.toFixed(),
      minus: minus.toFixed(),
      ...(!rawQuantity.eq(calculated) && { beforeRounding: rawQuantity.toFixed() }),
      calculatedQuantity: exactQuantityText(calculated),
      unit
    },
    notes: line.notes || null
  };
};

const buildLinesAndDriverAllocations = async (body: any) => {
  const driverAllocations = Array.isArray(body.driverAllocations) ? body.driverAllocations : [];
  if (!driverAllocations.length) {
    const lineCreates: any[] = [];
    for (const line of body.lines || []) lineCreates.push(await linePayloadToCreate(line));
    return { lineCreates, allocationCreatesByTurn: new Map<string, any[]>() };
  }

  const totals = new Map<string, any>();
  const allocationCreatesByTurn = new Map<string, any[]>();

  for (const driverAllocation of driverAllocations) {
    const queueTurnId = String(driverAllocation.queueTurnId || '');
    if (!queueTurnId) continue;
    const allocationCreates: any[] = [];
    for (const rawLine of driverAllocation.lines || []) {
      const payload = await linePayloadToCreate(rawLine);
      if (toNumber(payload.quantity) <= 0) continue;
      allocationCreates.push(payload);
      const key = payload.sourceContractItemId;
      const existing = totals.get(key);
      totals.set(key, existing ? { ...existing, quantity: decimalInput(existing.quantity).plus(payload.quantity) } : { ...payload });
    }
    allocationCreatesByTurn.set(queueTurnId, allocationCreates);
  }

  const lineCreates = Array.from(totals.values()).map((line) => ({
    ...line,
    khatRas: null,
    pieceCount: null,
    plus: 0,
    minus: 0,
    calculationSnapshot: {
      formula: 'sum_driver_allocations',
      calculatedQuantity: exactQuantityText(line.quantity),
      unit: line.unit
    }
  }));

  return { lineCreates, allocationCreatesByTurn };
};

const loadLoading = async (id: string) => {
  const loading = await prisma.logisticsLoading.findUnique({
    where: { id, sourceKind: 'SALES_CONTRACT' },
    include: {
      customer: true,
      project: true,
      driver: true,
      vehiclePair: true,
      visitTurn: true, guardQueueTurns: { orderBy: { reservedAt: 'asc' } },
      driverQueueTurns: { include: { vehiclePair: true }, orderBy: { reservedAt: 'asc' } },
      driverAssignments: {
        include: {
          queueTurn: { include: { vehiclePair: true } },
          vehiclePair: true,
          allocations: { orderBy: { createdAt: 'asc' } }
        },
        orderBy: { createdAt: 'asc' }
      },
      canonicalAllocationDrafts: { include: { queueTurn: true, lines: true }, orderBy: { createdAt: 'asc' } },
      canonicalAllocationRevisions: {
        include: { queueTurn: true, lines: true, physicalExit: { select: { id: true, method: true, occurredAt: true } },
          candidate: { include: { workItem: true, waybills: true } } },
        orderBy: { finalizedAt: 'asc' }
      },
      driverRequests: {
        include: {
          requester: { select: { id: true, firstName: true, lastName: true, username: true } },
          fulfiller: { select: { id: true, firstName: true, lastName: true, username: true } },
          queueTurn: { include: { vehiclePair: true } }
        },
        orderBy: { requestedAt: 'desc' }
      },
      lines: {
        include: {
          product: true,
          sourceContract: true,
          sourceContractItem: true,
          corrections: true
        },
        orderBy: { createdAt: 'asc' }
      },
      corrections: {
        include: {
          product: true,
          sourceContractItem: {
            include: { contract: true }
          }
        },
        orderBy: { createdAt: 'desc' }
      }
    }
  });
  if (!loading) return null;
  return {
    ...loading,
    guardQueueTurns: loading.visitTurn && loading.status === 'DRAFT'
      ? [{ ...loading.visitTurn, loadingId: id, status: 'RESERVED_FOR_LOADING' as const }] : loading.guardQueueTurns,
    cancellationRequest: await latestLoadingCancellationRequest(prisma, id),
    canonicalAllocationRevisions: loading.canonicalAllocationRevisions.map(revision => ({
      ...revision,
      candidate: revision.candidate ? {
        ...revision.candidate,
        waybills: revision.candidate.waybills.map(waybill => ({ ...waybill, number: waybill.number.toString() })),
      } : null,
    })),
  };
};

const validateLineRemaining = async (lines: Array<{ sourceContractItemId: string; quantity: Prisma.Decimal.Value; unit: string }>, excludeLoadingId?: string) => {
  const itemIds = lines.map((line) => line.sourceContractItemId);
  const sourceItems = await prisma.contractItem.findMany({
    where: { id: { in: itemIds }, retiredAt: null },
    include: { contract: true, product: true }
  });
  const sourceById = new Map(sourceItems.map((item) => [item.id, item]));
  const consumed = await getConsumptionByItemIds(itemIds);

  if (excludeLoadingId) {
    const existingLines = await prisma.logisticsLoadingLine.findMany({
      where: { loadingId: excludeLoadingId },
      select: { sourceContractItemId: true, quantity: true }
    });
    for (const existing of existingLines) {
      consumed.set(existing.sourceContractItemId, (consumed.get(existing.sourceContractItemId) || 0) - toNumber(existing.quantity));
    }
  }

  for (const line of lines) {
    const item = sourceById.get(line.sourceContractItemId);
    if (!item) throw new Error('Source contract item not found');
    if (item.contract.isInactive) throw new Error('Inactive contracts cannot be used for loading operations');
    const snapshot = productSnapshotFor((item as any).contract, item);
    const remaining = snapshot.quantity - (consumed.get(line.sourceContractItemId) || 0);
    const allowed = remaining + (isLinearUnit(line.unit) ? LINEAR_TOLERANCE : 0);
    if (decimalInput(line.quantity).gt(allowed + 0.0001)) {
      throw new Error(`Loaded quantity exceeds remaining for source row ${line.sourceContractItemId}`);
    }
  }
};

router.get('/dashboard', canView, canViewDashboard, async (req: any, res: Response) => {
  try {
    const { drafts, finalized, cancelled, drivers, recent } = await withLogisticsLoadingReadScope(prisma,
      { actorId: req.user.id, correlationId: randomUUID() }, async scope => {
    const [drafts, finalized, cancelled, drivers] = await Promise.all([
      scope.database.logisticsLoading.count({ where: scope.where({ status: EDITABLE_STATUS }) }),
      scope.database.logisticsLoading.count({ where: scope.where({ status: FINALIZED_STATUS }) }),
      scope.database.logisticsLoading.count({ where: scope.where({ status: CANCELLED_STATUS }) }),
      scope.database.guardDriverQueueTurn.count({ where: { status: GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING } })
    ]);

    const recent = await scope.database.logisticsLoading.findMany({
      where: scope.where(),
      take: 8,
      orderBy: { updatedAt: 'desc' },
      include: {
        customer: true, project: true, lines: true,
        driverAssignments: { select: { driverSnapshot: true }, orderBy: { createdAt: 'asc' } },
        guardQueueTurns: { select: { admissionSnapshot: true }, orderBy: { reservedAt: 'asc' } },
        canonicalAllocationRevisions: {
          distinct: ['queueTurnId'],
          select: { queueTurnId: true, queueTurn: { select: { admissionSnapshot: true } } },
          orderBy: { finalizedAt: 'asc' },
        },
        _count: { select: { canonicalAllocationDrafts: true } },
      }
    });
    return { drafts, finalized, cancelled, drivers, recent };
    });

    res.json({
      success: true,
      data: {
        metrics: { drafts, finalized, cancelled, drivers },
        recent: recent.map((loading) => ({
          drivers: dashboardDrivers(loading),
          id: loading.id,
          loadingNumber: loading.loadingNumber,
          status: loading.status,
          finalizationPrerequisite: finalizationPrerequisite(loading, loading._count.canonicalAllocationDrafts),
          customerName: `${loading.customer.firstName} ${loading.customer.lastName}`.trim(),
          projectName: loading.project?.projectName || loading.project?.address,
          loadingDate: loading.loadingDate,
          lineCount: loading.lines.length
        }))
      }
    });
  } catch (error) {
    console.error('Logistics dashboard error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

router.get('/customers', canView, canCreateLoadings, async (req: any, res: Response) => {
  try {
    const search = String(req.query.search || '').trim();
    const phoneSearch = normalizePhoneSearch(search);
    const phoneContains = phoneSearch.length >= 3 ? { contains: phoneSearch, mode: 'insensitive' as const } : null;
    const terms = normalizePersianSearchTokens(search);
    const customers = await prisma.crmCustomer.findMany({
      where: customerSearchWhere(search, terms, phoneContains),
      include: {
        phoneNumbers: { where: { isActive: true }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] },
        projectAddresses: {
          where: terms.length ? projectNameSearch(terms) : { id: { in: [] } },
          select: { id: true, projectName: true, projectManagerName: true, projectManagerNumber: true }
        },
        primaryContact: true
      },
      orderBy: { updatedAt: 'desc' },
      take: 50
    });

    const partnerCustomerIds = customers.filter(customer => {
      const name = normalizePersianSearchTokens(customerDisplayName(customer)).join(' ');
      return !search || (terms.length > 0 && terms.every(term => name.includes(term)));
    }).map(customer => customer.id);
    const partnerCounts = new Map<string, { deliveries: number; groups: number }>();
    if (partnerCustomerIds.length) {
      const deliveries = await findLoadablePartnerDeliveries(prisma, {
        actorId: req.user.id, correlationId: randomUUID(), customerIds: partnerCustomerIds,
      });
      for (const delivery of deliveries) {
        const count = partnerCounts.get(delivery.customerId) ?? { deliveries: 0, groups: 0 };
        count.deliveries++;
        count.groups += delivery.remainingCount;
        partnerCounts.set(delivery.customerId, count);
      }
    }

    const projectMatches: any[] = [];
    const loadableCustomers: any[] = [];
    for (const customer of customers) {
      const projects = await loadableProjectsForCustomer(customer.id);
      const matchingProjects = new Map(customer.projectAddresses.map(project => [project.id, project]));
      const matchesName = [customerDisplayName(customer), customer.companyName, customer.brandName]
        .some(name => {
          const normalized = normalizePersianSearchTokens(name).join(' ');
          return terms.every(term => normalized.includes(term));
        });

      for (const { project, remainingCount } of projects) {
        const match = matchingProjects.get(project.id);
        if (!match || matchesName) continue;
        const managerName = normalizePersianSearchTokens(match.projectManagerName).join(' ');
        projectMatches.push({
          id: customer.id,
          projectId: match.id,
          customerName: (terms.every(term => managerName.includes(term)) ? match.projectManagerName?.trim() : match.projectName?.trim())
            || match.projectManagerName?.trim() || customerDisplayName(customer),
          primaryPhone: match.projectManagerNumber,
          loadableProjectCount: 1,
          remainingGroupCount: remainingCount
        });
      }

      const partner = partnerCounts.get(customer.id);
      if (partner || (projects.length > 0 && (matchesName || matchingProjects.size === 0))) {
        loadableCustomers.push({
          id: customer.id,
          customerName: customerDisplayName(customer),
          companyName: customer.companyName,
          brandName: customer.brandName,
          projectManagerName: customer.projectManagerName,
          projectManagerNumber: customer.projectManagerNumber,
          primaryPhone: customer.phoneNumbers[0]?.number || customer.primaryContact?.mobile || customer.primaryContact?.phone || customer.homeNumber || customer.workNumber || null,
          loadableProjectCount: projects.length + (partner?.deliveries ?? 0),
          remainingGroupCount: projects.reduce((sum, item) => sum + item.remainingCount, partner?.groups ?? 0)
        });
      }
    }

    res.json({ success: true, data: [...projectMatches, ...loadableCustomers] });
  } catch (error) {
    console.error('Logistics customers error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

router.get('/customers/:customerId/projects', canView, canCreateLoadings, async (req: any, res: Response) => {
  try {
    const customer = await prisma.crmCustomer.findUnique({ where: { id: req.params.customerId } });
    if (!customer) return res.status(404).json({ success: false, error: 'Customer not found' });

    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    const projects = await loadableProjectsForCustomer(customer.id, projectId);
    const partnerDeliveries = !projectId && customer.isActive ? await findLoadablePartnerDeliveries(prisma, {
      actorId: req.user.id, correlationId: randomUUID(), customerIds: [customer.id],
    }) : [];
    res.json({
      success: true,
      data: [...projects.map(({ project, remainingCount, remainingTotal }) => ({
        id: project.id,
        projectName: project.projectName,
        projectType: project.projectType,
        address: project.address,
        city: project.city,
        customerId: project.customerId,
        customerName: customerDisplayName(project.customer),
        companyName: project.customer.companyName,
        projectManagerName: project.projectManagerName || project.customer.projectManagerName,
        projectManagerNumber: project.projectManagerNumber || project.customer.projectManagerNumber,
        remainingCount,
        remainingTotal: Number(remainingTotal)
      })), ...partnerDeliveries]
    });
  } catch (error) {
    console.error('Logistics customer projects error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

router.get('/projects', canView, canCreateLoadings, async (req: any, res: Response) => {
  try {
    const search = String(req.query.search || '').trim();
    const phoneSearch = normalizePhoneSearch(search);
    const phoneContains = phoneSearch.length >= 3 ? { contains: phoneSearch, mode: 'insensitive' as const } : null;
    const projects = await prisma.projectAddress.findMany({
      where: {
        isActive: true,
        ...(search ? {
          OR: [
            { projectName: { contains: search, mode: 'insensitive' } },
            { address: { contains: search, mode: 'insensitive' } },
            { city: { contains: search, mode: 'insensitive' } },
            ...(phoneContains ? [
              { projectManagerNumber: phoneContains },
              { marketerPhoneNumber: phoneContains },
              { customer: { phoneNumbers: { some: { number: phoneContains } } } },
              { customer: { homeNumber: phoneContains } },
              { customer: { workNumber: phoneContains } },
              { customer: { projectManagerNumber: phoneContains } },
              { customer: { referrerPhoneNumber: phoneContains } },
              { customer: { primaryContact: { is: { phone: phoneContains } } } },
              { customer: { primaryContact: { is: { mobile: phoneContains } } } },
              { customer: { contacts: { some: { OR: [{ phone: phoneContains }, { mobile: phoneContains }] } } } }
            ] : []),
            { customer: { firstName: { contains: search, mode: 'insensitive' } } },
            { customer: { lastName: { contains: search, mode: 'insensitive' } } },
            { customer: { companyName: { contains: search, mode: 'insensitive' } } }
          ]
        } : {})
      },
      include: { customer: true },
      orderBy: { updatedAt: 'desc' },
      take: 50
    });

    const loadableProjects: Array<{ project: any; remainingCount: number }> = [];
    for (const project of projects) {
      const remaining = await buildRemainingForProject(project.id);
      if (remaining.groups.length > 0) {
        loadableProjects.push({ project, remainingCount: remaining.groups.length });
      }
    }

    res.json({
      success: true,
      data: loadableProjects.map(({ project, remainingCount }) => ({
        id: project.id,
        projectName: project.projectName,
        address: project.address,
        city: project.city,
        customerId: project.customerId,
        customerName: `${project.customer.firstName} ${project.customer.lastName}`.trim(),
        companyName: project.customer.companyName,
        remainingCount
      }))
    });
  } catch (error) {
    console.error('Logistics projects error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

router.get('/projects/:projectId/remaining', canView, canCreateLoadings, async (req: any, res: Response) => {
  try {
    const data = await buildRemainingForProject(req.params.projectId);
    res.json({ success: true, data });
  } catch (error: any) {
    console.error('Logistics remaining error:', error);
    res.status(error.message === 'Project not found' ? 404 : 500).json({ success: false, error: error.message || 'Server error' });
  }
});

router.post('/projects/:projectId/draft', canEdit, canCreateLoadings, async (req: any, res: Response) => {
  try {
    const project = await getProjectWithCustomer(req.params.projectId);
    if (!project) return res.status(404).json({ success: false, error: 'Project not found' });

    const forceNew = req.body?.forceNew === true;
    if (!forceNew) {
      const existingDraft = await prisma.logisticsLoading.findFirst({
        where: {
          projectId: project.id, visitTurnId: null,
          status: EDITABLE_STATUS as any
        },
        orderBy: { updatedAt: 'desc' }
      });

      if (existingDraft) {
        return res.json({ success: true, resumed: true, data: await loadLoading(existingDraft.id) });
      }
    }

    const remaining = await buildRemainingForProject(project.id);
    if (remaining.groups.length === 0) {
      return res.status(400).json({ success: false, error: 'No loadable remaining exists for this project' });
    }

    const loading = await prisma.$transaction(async tx => tx.logisticsLoading.create({
      data: {
        loadingNumber: await allocateLoadingNumber(tx),
        customerId: project.customerId,
        projectId: project.id,
        loadingDate: req.body?.loadingDate ? new Date(req.body.loadingDate) : new Date(),
        notes: req.body?.notes || null,
        createdBy: req.user.id
      }
    }));

    res.status(201).json({ success: true, resumed: false, data: await loadLoading(loading.id) });
  } catch (error: any) {
    console.error('Create or resume logistics draft error:', error);
    res.status(error.statusCode || 500).json({ success: false, error: error.message || 'Server error' });
  }
});

router.get('/loadings', canView, canViewLoadings, async (req: any, res: Response) => {
  try {
    const status = req.query.status ? String(req.query.status) : undefined;
    const page = req.query.page === undefined ? undefined : Number(req.query.page);
    if ((page !== undefined && (!Number.isSafeInteger(page) || page < 1)) ||
        (status && !Object.values(LogisticsLoadingStatus).includes(status as LogisticsLoadingStatus))) {
      return res.status(400).json({ success: false, error: 'Invalid loading page or status' });
    }
    const projectId = req.query.projectId ? String(req.query.projectId) : undefined;
    const search = String(req.query.search ?? '').trim();
    const { loadings, pagination } = await withLogisticsLoadingReadScope(prisma,
      { actorId: req.user.id, correlationId: randomUUID() }, async scope => {
        const { ids, hits, pagination } = await loadingPage(scope.database, scope.loadingAccessSql,
          { page, status: status as LogisticsLoadingStatus | undefined, projectId, search });
        const loadings = await scope.database.logisticsLoading.findMany({
          where: scope.where({ id: { in: ids } }),
          include: {
            customer: true,
            project: true,
            driverAssignments: { include: { vehiclePair: true, queueTurn: true } },
            visitTurn: { select: { id: true, status: true, addingLoading: true, visitVersion: true, admissionSnapshot: true, admittedAt: true } },
            guardQueueTurns: { select: { id: true, status: true, admittedAt: true, driverSource: true, admissionSnapshot: true }, orderBy: { reservedAt: 'asc' } },
            canonicalAllocationRevisions: {
              select: { queueTurnId: true, revisionNumber: true, queueTurn: { select: { admissionSnapshot: true } } },
              orderBy: { finalizedAt: 'asc' },
            },
            _count: { select: { canonicalAllocationDrafts: true, lines: true, corrections: true } }
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        });
        const byId = new Map(loadings.map(l => [l.id,l]));
        const matched = new Set(hits);
        return { loadings: ids.map(id => ({ ...byId.get(id)!, searchHit: !!search && matched.has(id) })), pagination };
      });

    res.json({
      success: true,
      pagination,
      data: loadings.map((loading) => ({
        id: loading.id,
        sourceKind: loading.sourceKind,
        loadingNumber: loading.loadingNumber,
        status: loading.status,
        finalizationPrerequisite: finalizationPrerequisite(loading, loading._count.canonicalAllocationDrafts),
        loadingDate: loading.loadingDate,
        finalizedAt: loading.finalizedAt,
        cancelledAt: loading.cancelledAt,
        customerName: `${loading.customer.firstName} ${loading.customer.lastName}`.trim(),
        projectName: loading.project?.projectName || loading.project?.address,
        projectId: loading.projectId,
        lineCount: loading._count.lines,
        correctionCount: loading._count.corrections,
        driverSnapshot: loading.driverSnapshot,
        visitTurnId: loading.status === 'CANCELLED' ? null : loading.visitTurnId,
        visitVersion: loading.visitTurn?.visitVersion, updatedAt: loading.updatedAt,
        visitAdding: loading.visitTurn?.addingLoading, admittedAt: loading.visitTurn?.admittedAt ?? loading.guardQueueTurns[0]?.admittedAt, searchHit: loading.searchHit,
        canAddLoading: loading.visitTurn ? ['RESERVED_FOR_LOADING','LOADING_FINALIZED'].includes(loading.visitTurn.status)
          : loading.guardQueueTurns.length === 1 && loading.guardQueueTurns[0].driverSource !== 'PERSONAL_PICKUP' &&
            ['RESERVED_FOR_LOADING','LOADING_FINALIZED'].includes(loading.guardQueueTurns[0].status),
        guardQueueTurns: (loading.visitTurn ? [loading.visitTurn] : loading.guardQueueTurns).map(loadingListDriver),
        canonicalAllocationRevisions: loading.canonicalAllocationRevisions.map(revision => ({
          queueTurnId: revision.queueTurnId, revisionNumber: revision.revisionNumber, queueTurn: loadingListDriver(revision.queueTurn),
        })),
        drivers: loading.driverAssignments.map((assignment) => ({
          id: assignment.id,
          queueTurnId: assignment.queueTurnId,
          vehiclePairId: assignment.vehiclePairId,
          snapshot: assignment.driverSnapshot,
          firstName: assignment.vehiclePair.firstName,
          lastName: assignment.vehiclePair.lastName,
          vehiclePlate: assignment.vehiclePair.vehiclePlate,
          vehicleType: assignment.vehiclePair.vehicleType,
          queueStatus: assignment.queueTurn.status
        }))
      }))
    });
  } catch (error) {
    console.error('Logistics list error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

router.post('/loadings', canEdit, canCreateLoadings, [
  body('sourceKind').optional().isIn(['SALES_CONTRACT', 'PARTNER_CASE']),
  body('projectId').if((_value, { req }) => req.body?.sourceKind !== 'PARTNER_CASE').notEmpty().withMessage('Project is required'),
  body('lines').optional().isArray().withMessage('Lines must be an array')
], async (req: any, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });

    if (req.body.sourceKind === 'PARTNER_CASE') {
      if (Object.keys(req.body).some(key => !['sourceKind', 'expected', 'deliveryId', 'idempotencyKey', 'reason'].includes(key))) {
        return respondPartnerLoading(res, { ok: false, error: partnerError('INVALID_PAYLOAD') });
      }
      const result = await createPartnerCaseLoading(prisma, { expected: req.body.expected, deliveryId: req.body.deliveryId,
        actorId: req.user.id, correlationId: req.get('X-Correlation-Id') || randomUUID(), reason: req.body.reason,
        idempotencyKey: req.get('Idempotency-Key') || req.body.idempotencyKey });
      return respondPartnerLoading(res, result, result.ok && !result.value.replayed ? 201 : 200);
    }
    const project = await getProjectWithCustomer(req.body.projectId);
    if (!project) return res.status(404).json({ success: false, error: 'Project not found' });

    const { lineCreates, allocationCreatesByTurn } = await buildLinesAndDriverAllocations(req.body);

    const loading = await prisma.$transaction(async (tx) => {
      const loadingNumber = await allocateLoadingNumber(tx);
      await assertOrdinaryContractsDispatchEligible(tx, lineCreates.map(line => line.sourceContractId), DispatchAllocationConflictError);
      const created = await tx.logisticsLoading.create({
        data: { loadingNumber, customerId: project.customerId, projectId: project.id, loadingDate: req.body.loadingDate ? new Date(req.body.loadingDate) : new Date(), notes: req.body.notes || null, createdBy: req.user.id, lines: { create: lineCreates } }
      });
      await reconcileDriverAssignments(tx, created.id, req.body.driverTurnIds || [], req.user.id);
      await replaceDriverAllocationRecords(tx, created.id, allocationCreatesByTurn);
      return created;
    }, { isolationLevel: 'Serializable' });

    res.status(201).json({ success: true, data: await loadLoading(loading.id) });
  } catch (error: any) {
    console.error('Create loading error:', error);
    if (req.body?.sourceKind === 'PARTNER_CASE') return res.status(500).json({ success: false,
      error: 'ثبت بارگیری انجام نشد؛ دوباره تلاش کنید و در صورت تکرار با پشتیبانی تماس بگیرید.' });
    res.status(error.statusCode || 500).json({ success: false, error: error.message || 'Server error' });
  }
});

router.get('/loadings/:id', canView, canViewLoadings, async (req: any, res: Response) => {
  try {
    const owner = await prisma.logisticsLoading.findUnique({ where: { id: req.params.id }, select: { sourceKind: true } });
    const measurementDetails = async (status: string) => {
      if (status !== 'FINALIZED') return {};
      const [measurementCorrections, candidates] = await Promise.all([
        readLoadingMeasurementCorrections(prisma, req.params.id),
        isMeasurementManager(req.user.role) ? readExitedMeasurementRows(prisma, req.params.id) : null,
      ]);
      return { measurementCorrections, measurementCorrectableRows: candidates
        ? [...candidates].filter(([, row]) => row.eligible && row.quantity.gt(0)).map(([id]) => id) : [] };
    };
    if (owner?.sourceKind === 'PARTNER_CASE') {
      const result = await readPartnerCaseLoading(prisma, {
        loadingId: req.params.id, actorId: req.user.id, correlationId: req.get('X-Correlation-Id') || randomUUID(),
      });
      if (!result.ok) return respondPartnerLoading(res, result);
      return respondPartnerLoading(res, { ok: true, value: { ...result.value, ...await measurementDetails(result.value.status) } });
    }
    const loading = await loadLoading(req.params.id);
    if (!loading) return res.status(404).json({ success: false, error: 'Loading not found' });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ success: true, data: {
      ...loading,
      ...await measurementDetails(loading.status),
      finalizationPrerequisite: finalizationPrerequisite(loading, loading.canonicalAllocationDrafts.length),
    } });
  } catch (error) {
    console.error('Get loading error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

router.post('/loadings/:id/measurement-corrections', canEdit, canCreateCorrections, async (req: any, res: Response) => {
  try {
    return respondPartnerLoading(res, await correctExitedLoadingMeasurement(prisma, {
      loadingId: req.params.id,
      actorId: req.user.id,
      correlationId: req.get('X-Correlation-Id') || randomUUID(),
      productRowId: req.body?.productRowId,
      expectedQuantity: req.body?.expectedQuantity,
      reason: req.body?.reason,
    }));
  } catch (error) {
    if (error instanceof DispatchAllocationValidationError) {
      return res.status(400).json({ success: false, error: error.message });
    }
    if (error instanceof DispatchAllocationConflictError) {
      return res.status(409).json({ success: false, error: error.message });
    }
    console.error('Loading measurement correction failed:', error);
    return res.status(500).json({ success: false, error: 'اصلاح واحد بارگیری ثبت نشد.' });
  }
});

router.put('/loadings/:id', canEdit, canEditLoadings, async (req: any, res: Response) => {
  try {
    const existing = await prisma.logisticsLoading.findUnique({ where: { id: req.params.id, sourceKind: 'SALES_CONTRACT' } });
    if (!existing) return res.status(404).json({ success: false, error: 'Loading not found' });
    if (existing.status !== EDITABLE_STATUS) return res.status(400).json({ success: false, error: 'Only draft loadings can be edited' });

    const { lineCreates, allocationCreatesByTurn } = await buildLinesAndDriverAllocations(req.body);

    await prisma.$transaction(async (tx) => {
      const current = await tx.logisticsLoading.findUniqueOrThrow({ where: { id: existing.id } });
      if (current.status !== 'DRAFT' || req.body.expectedUpdatedAt && current.updatedAt.toISOString() !== req.body.expectedUpdatedAt)
        throw Object.assign(new Error('پیش‌نویس توسط کاربر دیگری تغییر کرده است. پیش از ادامه تغییرات را بررسی کنید.'), { statusCode: 409 });
      await reconcileDriverAssignments(tx, existing.id, req.body.driverTurnIds || [], req.user.id);
      await assertOrdinaryContractsDispatchEligible(tx, lineCreates.map(line => line.sourceContractId), DispatchAllocationConflictError);
      await tx.logisticsLoadingLine.deleteMany({ where: { loadingId: existing.id } });
      await tx.logisticsLoading.update({
        where: { id: existing.id },
        data: {
          loadingDate: req.body.loadingDate ? new Date(req.body.loadingDate) : existing.loadingDate,
          notes: req.body.notes ?? existing.notes,
          lines: { create: lineCreates }
        }
      });
      await replaceDriverAllocationRecords(tx, existing.id, allocationCreatesByTurn);
    }, { isolationLevel: 'Serializable' });

    res.json({ success: true, data: await loadLoading(existing.id) });
  } catch (error: any) {
    console.error('Update loading error:', error);
    res.status(error.statusCode || 500).json({ success: false, error: error.message || 'Server error' });
  }
});

const discardVisitDraft = async (id: string, actorId: string) => prisma.$transaction(async tx => {
  const turn = await visitForLoading(tx,id);
  if (!turn || turn.status !== 'RESERVED_FOR_LOADING' && turn.status !== 'LOADING_FINALIZED') return false;
  await changeVisit(tx,{ loadingId:id, targetId:id, actorId, action:'discard', manager:false, version:turn.visitVersion });
  return true;
}, { isolationLevel: 'Serializable' });

router.delete('/loadings/:id', canEdit, canEditLoadings, async (req: any, res: Response) => {
  try {
    const existing = await prisma.logisticsLoading.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, error: 'Loading not found' });
    if (existing.status === 'DRAFT' && await discardVisitDraft(existing.id,req.user.id)) return res.json({ success: true });
    if (existing.sourceKind === 'PARTNER_CASE') return respondPartnerLoading(res, await retirePartnerLoadingDraft(prisma, {
      loadingId: existing.id, actorId: req.user.id, action: 'DELETE_DRAFT', correlationId: req.get('X-Correlation-Id') || randomUUID(),
    }));
    if (existing.status !== EDITABLE_STATUS) return res.status(400).json({ success: false, error: 'Only draft loadings can be deleted' });

    await prisma.$transaction(async (tx) => {
      if (await retirePersonalLoadingDraft(tx, existing.id, req.user.id)) return;
      await releaseQueueTurn(tx, existing.id);
      await tx.logisticsLoading.delete({ where: { id: existing.id } });
    });
    res.json({ success: true });
  } catch (error: any) {
    console.error('Delete loading draft error:', error);
    res.status(error.statusCode || 500).json({ success: false, error: error.message || 'Server error' });
  }
});

router.post('/loadings/:id/finalize', canEdit, canFinalizeLoadings, async (req: any, res: Response) => {
  try {
    const canonicalDraftCount = await prisma.logisticsAllocationDraft.count({ where: { loadingId: req.params.id } });
    if (canonicalDraftCount > 0) {
      const idempotencyKey = String(req.get('Idempotency-Key') || req.body?.idempotencyKey || '').trim();
      const batch = await finalizeCanonicalLoadingAllocations(prisma, { loadingId: req.params.id, idempotencyKey, actorId: req.user.id,
        visitReview: req.body?.visitReview, expected: req.body?.expected, reason: req.body?.reason, correlationId: req.get('X-Correlation-Id'),
        effectiveAuthority: { actorRole: req.user.role, workspace: 'logistics', workspacePermission: String((req as any).workspacePermission || 'MANAGE') } });
      return res.json({ success: true, data: batch });
    }
    const loading = await loadLoading(req.params.id);
    if (!loading) return res.status(404).json({ success: false, error: 'Loading not found' });
    if (loading.status !== EDITABLE_STATUS) return res.status(400).json({ success: false, error: 'Only draft loadings can be finalized' });
    if (loading.driverAssignments.length) return res.status(410).json({ success: false, error: 'Legacy Security driver assignments cannot be finalized. Rebuild the allocation from the canonical queue after ticket #216.' });
    if (!loading.lines.length) return res.status(400).json({ success: false, error: 'At least one loading line is required' });
    if (loading.lines.some((line: any) => toNumber(line.quantity) <= 0)) return res.status(400).json({ success: false, error: 'All loading quantities must be greater than zero before finalization' });
    if (!loading.driverAssignments.length) return res.status(400).json({ success: false, error: 'Select at least one security-entered driver before finalization' });
    for (const assignment of loading.driverAssignments as any[]) {
      if (!validateDriverSnapshot(assignment.driverSnapshot)) return res.status(400).json({ success: false, error: 'Complete driver snapshot is required before finalization' });
      const carried = (assignment.allocations || []).reduce((sum: number, allocation: any) => sum + toNumber(allocation.quantity), 0);
      if (carried <= 0) return res.status(400).json({ success: false, error: 'Every selected driver must carry at least one positive quantity' });
      if (assignment.queueTurn?.status !== SecurityDriverQueueTurnStatus.RESERVED || assignment.queueTurn?.loadingId !== loading.id) return res.status(400).json({ success: false, error: 'Every selected driver must be reserved for this loading' });
    }

    await validateLineRemaining(loading.lines.map((line: any) => ({
      sourceContractItemId: line.sourceContractItemId,
      quantity: toNumber(line.quantity),
      unit: line.unit
    })), loading.id);

    const updated = await prisma.$transaction(async (tx) => {
      const saved = await tx.logisticsLoading.update({ where: { id: loading.id }, data: { status: FINALIZED_STATUS as any, finalizedAt: new Date(), finalizedBy: req.user.id } });
      await assertOrdinaryContractsDispatchEligible(tx, loading.lines.map((line: any) => line.sourceContractId), DispatchAllocationConflictError);
      await tx.securityDriverQueueTurn.updateMany({ where: { loadingId: loading.id, status: SecurityDriverQueueTurnStatus.RESERVED }, data: { status: SecurityDriverQueueTurnStatus.DISPATCHED, dispatchedAt: new Date(), dispatchedBy: req.user.id } });
      return saved;
    });

    res.json({ success: true, data: await loadLoading(updated.id) });
  } catch (error: any) {
    if (error instanceof PartnerLoadingCommandError) return respondPartnerLoading(res, { ok: false, error: error.error });
    if (error instanceof LoadingRowConflictError)
      return res.status(409).json({ success: false, code: 'LOADING_ROW_CONFLICT', error: error.message });
    console.error('Finalize loading error:', error);
    const status = error instanceof DispatchAllocationConflictError || error instanceof DispatchCommercialPricingError || error instanceof PilotSafetyPauseError ? 409
      : error instanceof DispatchAllocationValidationError ? 400 : 400;
    res.status(status).json({ success: false, error: error.message || 'Server error' });
  }
});

router.get('/loadings/:id/cancellation-documents', canEdit, canCancelLoadings, async (req: any, res: Response) => {
  try {
    const loadingId = req.params.id;
    const owner = await prisma.logisticsLoading.findUnique({ where: { id: loadingId },
      select: { sourceKind: true } });
    const result = owner?.sourceKind === 'PARTNER_CASE'
      ? await readPartnerLoadingSnapshot(prisma, async tx => {
        const partner = await tx.logisticsLoading.findUnique({ where: { id: loadingId }, select: { partnerCaseId: true } });
        if (!partner?.partnerCaseId) return { ok: false as const, error: partnerError('NOT_FOUND') };
        const authorized = await authorizePartnerLoading(tx, {
          actorId: req.user.id, correlationId: req.get('X-Correlation-Id') || randomUUID(),
        }, partner.partnerCaseId, 'SNAPSHOT_READ');
        if (!authorized.ok) return authorized;
        return { ok: true as const, value: await readLoadingCancellationDocuments(tx, loadingId, 'PARTNER_CASE') };
      })
      : { ok: true as const, value: await readLoadingCancellationDocuments(prisma, loadingId) };
    if (!result.ok) return respondPartnerLoading(res, result);
    const loading = result.value;
    if (!loading) return res.status(404).json({ success: false, error: 'بارگیری پیدا نشد.' });
    if (!loading.eligible) return res.status(409).json({ success: false, error: 'لغو بارگیری نهایی‌شده فقط پیش از ثبت خروج ممکن است.' });
    const { documents } = loading;
    if (owner?.sourceKind === 'PARTNER_CASE' && (documents.length || loading.hasExternalInvoice)) {
      return res.status(409).json({ success: false, error: 'ابتدا اسناد فعال این بارگیری همکار را در حسابداری تعیین تکلیف کنید.' });
    }
    const canVoidDocuments = documents.length === 0 || Boolean(await loadingCancellationAccountingAuthority(prisma, req.user.id));
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({ success: true, data: { documents, canVoidDocuments } });
  } catch (error) {
    console.error('Loading cancellation documents error:', error);
    return res.status(500).json({ success: false, error: 'بررسی اسناد بارگیری انجام نشد.' });
  }
});

router.post('/loadings/:id/cancellation-request', canEdit, canCancelLoadings, [
  body('reason').isString().trim().isLength({ min: 3, max: 2000 }),
], async (req: any, res: Response) => {
  if (!validationResult(req).isEmpty()) {
    return res.status(400).json({ success: false, error: 'دلیل لغو باید بین ۳ تا ۲۰۰۰ نویسه باشد.' });
  }
  try {
    const data = await requestLoadingCancellation(prisma, { loadingId: req.params.id, actorId: req.user.id, reason: req.body.reason });
    return res.json({ success: true, data });
  } catch (error) {
    if (error instanceof DispatchAllocationConflictError) return res.status(409).json({ success: false, error: error.message });
    console.error('Request loading cancellation error:', error);
    return res.status(500).json({ success: false, error: 'ثبت درخواست لغو بارگیری انجام نشد.' });
  }
});

router.post('/loadings/:id/cancel', canEdit, canCancelLoadings, [
  body('reason').if((value, { req }) => !hasManagerialLoadingAuthority(req.user?.role) || value !== undefined)
    .isString().trim().isLength({ max: 2000 }).withMessage('توضیح لغو باید حداکثر ۲۰۰۰ نویسه باشد.'),
  body('expectedDocumentIds').optional().isArray(),
  body('expectedDocumentIds.*').isString().notEmpty()
], async (req: any, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });

    const loading = await prisma.logisticsLoading.findUnique({ where: { id: req.params.id },
      include: { _count: { select: { canonicalAllocationRevisions: true } } },
    });
    if (!loading) return res.status(404).json({ success: false, error: 'Loading not found' });
    const reason = String(req.body.reason || '').trim() ||
      (hasManagerialLoadingAuthority(req.user.role) ? 'لغو بارگیری با اختیار مدیریتی' : '');
    if (!reason) return res.status(400).json({ success: false, error: 'دلیل لغو لازم است.' });
    if (loading.status === 'DRAFT' && await discardVisitDraft(loading.id,req.user.id)) return res.json({ success: true, data: { id: loading.id, status: 'CANCELLED' } });
    if (loading.sourceKind === 'PARTNER_CASE') {
      const input = { loadingId: loading.id, actorId: req.user.id, reason, correlationId: req.get('X-Correlation-Id') || randomUUID() };
      if (loading.status === 'DRAFT') {
        return respondPartnerLoading(res, await retirePartnerLoadingDraft(prisma, { ...input, action: 'CANCEL_DRAFT' }));
      }
      const loadingId = await cancelFinalizedPartnerLoading(prisma, { ...input, expectedDocumentIds: req.body.expectedDocumentIds });
      return respondPartnerLoading(res, { ok: true, value: { loadingId } });
    }
    if (loading._count.canonicalAllocationRevisions > 0) {
      const id = await cancelFinalizedOrdinaryLoading(prisma, { loadingId: loading.id, reason, actorId: req.user.id, expectedDocumentIds: req.body.expectedDocumentIds });
      return res.json({ success: true, data: await loadLoading(id) });
    }
    if (loading.status === CANCELLED_STATUS) return res.status(400).json({ success: false, error: 'Loading is already cancelled' });

    await prisma.$transaction(async (tx) => {
      if (loading.status === EDITABLE_STATUS && await retirePersonalLoadingDraft(tx, loading.id, req.user.id, reason)) return;
      const changed = await tx.logisticsLoading.updateMany({
        where: { id: loading.id, status: loading.status },
        data: { status: CANCELLED_STATUS, cancelledAt: new Date(), cancelledBy: req.user.id, cancellationReason: reason },
      });
      if (changed.count !== 1) throw new DispatchAllocationConflictError('وضعیت بارگیری تغییر کرده است. صفحه را به‌روز کنید.');
      await releaseQueueTurn(tx, loading.id);
    });

    res.json({ success: true, data: await loadLoading(loading.id) });
  } catch (error: any) {
    if (error instanceof PartnerLoadingCommandError) return respondPartnerLoading(res, { ok: false, error: error.error });
    if (error instanceof DispatchCutoverBusyError) {
      return res.status(409).json({ success: false, error: 'عملیات ارسال در حال تغییر است. دوباره تلاش کنید.' });
    }
    if (error instanceof LoadingCancellationAccountingAccessError) {
      return res.status(403).json({ success: false, error: error.message });
    }
    if (error instanceof DispatchAllocationConflictError || error instanceof GuardQueueConflictError || error instanceof PilotSafetyPauseError) {
      return res.status(409).json({ success: false, error: error.message });
    }
    console.error('Cancel loading error:', error);
    res.status(error.statusCode || 500).json({ success: false, error: error.message || 'Server error' });
  }
});

router.post('/loadings/:id/corrections', canEdit, canCreateCorrections, [
  body('sourceContractItemId').notEmpty().withMessage('Source row is required'),
  body('deltaQuantity').isNumeric().withMessage('Delta quantity is required'),
  body('reason').notEmpty().withMessage('Reason is required')
], async (req: any, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });

    const loading = await loadLoading(req.params.id);
    if (!loading) return res.status(404).json({ success: false, error: 'Loading not found' });
    if (loading.status !== FINALIZED_STATUS) return res.status(400).json({ success: false, error: 'Corrections require a finalized loading' });

    const sourceItem = await prisma.contractItem.findUnique({ where: { id: req.body.sourceContractItemId } });
    if (!sourceItem) return res.status(404).json({ success: false, error: 'Source contract item not found' });
    const deltaQuantity = decimalInput(req.body.deltaQuantity);
    const unit = String(req.body.unit || inferLogisticsContractUnit(sourceItem, null));

    if (deltaQuantity.gt(0)) {
      await validateLineRemaining([{ sourceContractItemId: sourceItem.id, quantity: deltaQuantity, unit }]);
    } else {
      const consumed = await getConsumptionByItemIds([sourceItem.id]);
      if (deltaQuantity.abs().toNumber() > (consumed.get(sourceItem.id) || 0) + 0.0001) {
        return res.status(400).json({ success: false, error: 'Correction cannot reduce loaded amount below zero' });
      }
    }

    const correction = await prisma.logisticsLoadingCorrection.create({
      data: {
        loadingId: loading.id,
        loadingLineId: req.body.loadingLineId || null,
        sourceContractItemId: sourceItem.id,
        productId: sourceItem.productId,
        deltaQuantity,
        unit,
        reason: req.body.reason,
        metadata: req.body.metadata || null,
        createdBy: req.user.id
      }
    });

    res.status(201).json({ success: true, data: correction });
  } catch (error: any) {
    console.error('Create correction error:', error);
    res.status(400).json({ success: false, error: error.message || 'Server error' });
  }
});

router.get('/drivers', canView, canViewDrivers, async (req: any, res: Response) => {
  try {
    const loadingId = String(req.query.loadingId || '').trim();
    const turns = await prisma.guardDriverQueueTurn.findMany({
      where: loadingId ? {
        OR: [
          { status: GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING },
          { status: GuardDriverQueueTurnStatus.RESERVED_FOR_LOADING, loadingId },
          { status: { in: ['LOADING_FINALIZED','RESERVED_FOR_LOADING'] }, visitLoadings: { some: { id: loadingId, status: 'DRAFT' } } },
        ],
      } : { status: GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING },
      include: { loading: { select: { id: true, loadingNumber: true } } },
      orderBy: [{ availableAt: 'asc' }, { admittedAt: 'asc' }, { id: 'asc' }],
    });
    const eligibleTurns = (await Promise.all(turns.map(async (turn) => (
      turn.status === GuardDriverQueueTurnStatus.RESERVED_FOR_LOADING || await isGuardQueueTurnCurrentlyReady(prisma, turn)
    ) ? turn : null)))
      .filter((turn): turn is (typeof turns)[number] => turn !== null);
    res.json({ success: true, data: eligibleTurns.map((turn) => {
      const snapshot = turn.admissionSnapshot as any;
      return {
        id: turn.id,
        source: turn.driverSource,
        firstName: snapshot?.driver?.firstName || '',
        lastName: snapshot?.driver?.lastName || '',
        phone: snapshot?.driver?.phone || '',
        nationalCode: snapshot?.driver?.nationalCode || '',
        vehiclePlate: snapshot?.plate?.plate || '',
        vehicleType: snapshot?.vehicle?.vehicleType || '',
        queueStatus: turn.status === GuardDriverQueueTurnStatus.AVAILABLE_FOR_LOADING ? 'ENTERED_LOADING_AREA' : 'RESERVED',
        canonicalQueueStatus: turn.status === 'LOADING_FINALIZED' ? 'RESERVED_FOR_LOADING' : turn.status,
        enteredLoadingAreaAt: turn.availableAt,
        reservedLoading: turn.loading && loadingId ? { id: loadingId } : turn.loading,
        admissionIntegrityHash: turn.integrityHash,
      };
    }) });
  } catch (error) {
    console.error('Drivers list error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

export default router;
