import { isFreshSmsWork } from './smsTracking';
import { MAX_SMS_ATTEMPTS, nextSmsRetryAt } from './smsSubmission';
import { assertSmsWorkerOwner } from './recoveryRuntime';
import { activeVisitBills, assertNoGuardDiscrepancy } from './loadingVisit';
import type { PartnerLoadingActor } from './partnerSales/fulfillment/loadingAuthority';
import { readGuardLoadingInvoiceNumbers } from './partnerSales/fulfillment/guardReadScope';
import { settleExitWithin } from './salesDispatchInvoice/settlement';
import { hasManagerialLoadingAuthority } from './managerialLoadingAuthority';
import { registerDispatchFinancialFollowup } from './dispatchFinancialFollowup';
import { assertDispatchCommercialPricingCurrent } from './dispatchCommercialPricing';
import { projectAccountingDispatchCandidateSummary } from './accountingDispatchCandidatePresentation';
import { exactQuantityText } from './exactQuantity';
import { assertLoadingSalesInvoice } from './salesDispatchInvoice/service';
import { SalesInvoiceError } from './salesDispatchInvoice/source';
import { registerBuyerConfirmationAtExit } from './salesDispatchInvoice/buyerConfirmation';
import { assertPartnerCommercialDispatchEligible } from './partnerSales/fulfillment/commercialSettlement';
import { createHash, randomUUID } from 'node:crypto';
import { assertOrdinaryContractsDispatchEligible, ordinaryDispatchSourcesEligible } from './ordinaryContractDispatchEligibility';
import { AccountingDispatchWaybillStatus, DispatchBuyerSmsStatus, GuardDriverQueueTurnStatus, Prisma, PrismaClient } from '@prisma/client';
import { isGuardQueueTurnCurrentlyReady, queueTurnDriverIdentity } from './guardDriverQueue';
import { lockHrVehicleOperations } from './hrVehicleOperations';
import { isRetryableDispatchTransactionError, refreshProjectionContracts } from './dispatchAllocation';
import { appendQueueEvent } from './guardDriverQueue';
import { lockShipmentTruth, persistShipmentQuantityProjection, readShipmentQuantityProjection, shipmentQuantityEvidenceIntegrityHash } from './shipmentQuantityProjectionStore';
import { shipmentSourceForAllocationLine } from './allocationSource';
import { MANAGER_RECORDED_PAST_EXIT_SOURCE } from './shipmentQuantityProjection';
import { readPartnerShipmentQuantityProjection } from './partnerSales/fulfillment/quantityStore';
import { assertCanonicalDispatchCommandAllowed } from './dispatchCutover';
import { createDispatchDeliveryReceipt, dispatchDeliveryReceiptsEffectiveAt,
  isDispatchDeliveryReceiptEligible, isDispatchDeliveryReceiptExempt } from './dispatchDeliveryReceipts';

const exitDeliverySelect = { smsIntent: true, deliveryReceipt: { select: {
  id: true, codeDeliveries: { select: { status: true }, orderBy: { generation: 'desc' }, take: 1 },
} } } satisfies Prisma.GuardPhysicalExitInclude;

type Tx = Prisma.TransactionClient;
export class PhysicalGateExitValidationError extends Error {}
export class PhysicalGateExitConflictError extends Error {}
export const GUARD_PHYSICAL_EXIT_REASON_CODE = 'GUARD_PHYSICAL_EXIT_CONFIRMED' as const;
export const guardPhysicalExitReasonEvidence = (detail?: string) => ({ reasonCode: GUARD_PHYSICAL_EXIT_REASON_CODE,
  reasonDetail: String(detail || '').trim() || null });

const stableValue = (value: unknown, field = ''): unknown => {
  if (Array.isArray(value)) return value.map(entry => stableValue(entry));
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Prisma.Decimal) return field.toLowerCase().includes('quantity') ? exactQuantityText(value) : value.toFixed(3);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => [key, stableValue(entry, key)]));
  return value;
};
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(stableValue(value))).digest('hex');
export const guardPhysicalExitIntegrityHash = (value: unknown) => digest(value);
export const guardPhysicalExitAuditIntegrityHash = (input: { aggregateType: string; aggregateId: string; eventType: string; payload: unknown; actorId: string; at: Date | string; previousHash: string | null }) =>
  digest({ ...input, at: input.at instanceof Date ? input.at : new Date(input.at), payload: stableValue(input.payload), previousHash: input.previousHash });
const json = (value: unknown) => stableValue(value) as Prisma.InputJsonValue;
const required = (value: unknown, name: string) => {
  const result = String(value || '').trim();
  if (!result) throw new PhysicalGateExitValidationError(`${name} is required.`);
  return result;
};
const asRecord = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};

const appendAudit = async (tx: Tx, input: { aggregateType: string; aggregateId: string; eventType: string; payload: unknown; actorId: string; at: Date }) => {
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `DISPATCH_AUDIT:${input.aggregateType}:${input.aggregateId}`);
  const previous = await tx.dispatchLifecycleAudit.findFirst({ where: { aggregateType: input.aggregateType, aggregateId: input.aggregateId }, orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }] });
  const payload = stableValue(input.payload || {});
  await tx.dispatchLifecycleAudit.create({ data: { aggregateType: input.aggregateType, aggregateId: input.aggregateId,
    eventType: input.eventType, payload: json(payload), actorId: input.actorId, recordedAt: input.at,
    previousHash: previous?.eventHash || null, eventHash: digest({ ...input, payload, previousHash: previous?.eventHash || null }) } });
};

const serializable = async <T>(prisma: PrismaClient, work: (tx: Tx) => Promise<T>) => {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { return await prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60_000 }); }
    catch (error) {
      lastError = error;
      if (!isRetryableDispatchTransactionError(error)) throw error;
    }
  }
  throw lastError;
};

type SmsResult = { outcome: 'SENT'; providerMessageId: string } | { outcome: 'UNKNOWN'; detail?: string } | { outcome: 'FAILED'; retryable: boolean; detail: string };

export class PhysicalGateExitService {
  constructor(private readonly prisma: PrismaClient, private readonly dependencies: {
    now?: () => Date;
    sendBuyerSms?: (message: { intentId: string; phoneNumber: string; dispatchNumber: string; vehiclePlate: string; idempotencyKey: string }) => Promise<SmsResult>;
  } = {}) {}

  private now() { return this.dependencies.now?.() || new Date(); }

  async listPastExitWaybills(loadingId: string) {
    const records = await this.prisma.accountingDispatchWaybill.findMany({
      where: { status: { in: ['ISSUED', 'VOIDED'] }, candidate: { allocationRevision: {
        loadingId, sealedAt: { not: null }, physicalExit: null, manualOutageExit: null,
        loading: { status: { in: ['FINALIZED', 'CANCELLED'] } },
      } } },
      select: { id: true, number: true, issuedAt: true, voidedAt: true, candidate: { select: {
        allocationRevision: { select: { snapshot: true, queueTurn: { select: { driverSource: true } } } },
      } } },
      orderBy: [{ issuedAt: 'desc' }, { id: 'asc' }],
    });
    const effectiveAt = await dispatchDeliveryReceiptsEffectiveAt(this.prisma, this.now());
    return records.map(({ candidate, number, ...record }) => ({ ...record, number: String(number),
      deliveryReceiptsEffectiveAt: effectiveAt?.toISOString() ?? null,
      pickup: isDispatchDeliveryReceiptExempt(candidate.allocationRevision.queueTurn.driverSource),
      driverName: projectAccountingDispatchCandidateSummary(candidate.allocationRevision.snapshot).driverName }));
  }

  async recordPastExit(input: { loadingId: string; waybillId: string; actorId: string; actorRole: string;
    occurredAt: Date; explanation?: string; notifyBuyer: boolean }) {
    if (!hasManagerialLoadingAuthority(input.actorRole)) {
      throw new PhysicalGateExitValidationError('فقط مدیر یا ادمین می‌تواند خروج انجام‌شده را ثبت کند.');
    }
    if (!Number.isFinite(input.occurredAt.getTime()) || input.occurredAt > this.now()) {
      throw new PhysicalGateExitValidationError('زمان واقعی خروج باید گذشته باشد.');
    }
    const method = MANAGER_RECORDED_PAST_EXIT_SOURCE;
    return serializable(this.prisma, async tx => {
      const [actor] = await tx.$queryRaw<{ role: string; isActive: boolean }[]>`
        SELECT role, "isActive" FROM users WHERE id = ${input.actorId} FOR SHARE
      `;
      if (!actor?.isActive || !hasManagerialLoadingAuthority(actor.role)) {
        throw new PhysicalGateExitConflictError('اختیار مدیریتی ثبت خروج دیگر فعال نیست.');
      }
      await assertCanonicalDispatchCommandAllowed(tx);
      const anchor = await tx.accountingDispatchWaybill.findUniqueOrThrow({ where: { id: input.waybillId },
        select: { candidate: { select: { allocationRevision: { select: { queueTurnId: true, loadingId: true } } } } } });
      const { queueTurnId, loadingId } = anchor.candidate.allocationRevision;
      if (loadingId !== input.loadingId) throw new PhysicalGateExitConflictError('بارنامه متعلق به این بارگیری نیست.');
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', 'GUARD_QUEUE:' + queueTurnId);
      const members = await tx.logisticsLoading.findMany({ where: { visitTurnId: queueTurnId,
        OR: [{ status: 'FINALIZED' }, { cancelledAt: { gt: input.occurredAt }, finalizedAt: { not: null } }] },
        select: { id: true }, orderBy: { id: 'asc' } });
      const existing = await tx.guardPhysicalExit.findMany({ where: { queueTurnId } });
      if (existing.length) {
        const previous = existing.find(e => e.waybillId === input.waybillId && e.method === method && e.occurredAt.getTime() === input.occurredAt.getTime());
        if (previous) return previous;
        throw new PhysicalGateExitConflictError('برای این مراجعه قبلاً خروج ثبت شده است.');
      }
      await assertNoGuardDiscrepancy(tx, queueTurnId, PhysicalGateExitConflictError);
      if (await tx.guardDriverQueueTurn.count({ where: { id: queueTurnId, OR: [
        { addingLoading: true }, { visitLoadings: { some: { status: 'DRAFT' } } },
      ] } })) throw new PhysicalGateExitConflictError('پیش از خروج باید همهٔ بارگیری‌ها تعیین تکلیف شوند.');
      const groupMovementIds = members.length > 1 ? new Set<string>() : undefined;
      const record = async (input: { loadingId: string; waybillId: string; actorId: string; actorRole: string;
        occurredAt: Date; explanation?: string; notifyBuyer: boolean }, last: boolean) => {
      const readWaybill = () => tx.accountingDispatchWaybill.findUnique({
        where: { id: input.waybillId }, include: { physicalExit: true, manualOutageExit: true, candidate: { include: {
          allocationRevision: { include: { loading: true, queueTurn: true, lines: true } },
        } } },
      });
      // Take the loading and invoice locks before the dispatch document locks, as cancellation does.
      for (const key of [`LOGISTICS_LOADING:${input.loadingId}`, `SALES_INVOICE:${input.loadingId}`]) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
      }
      const initial = await readWaybill();
      if (!initial || initial.candidate.allocationRevision.loadingId !== input.loadingId) {
        throw new PhysicalGateExitValidationError('بارنامه متعلق به این بارگیری نیست.');
      }
      const lockRevision = initial.candidate.allocationRevision;
      const relatedWaybills = await tx.accountingDispatchWaybill.findMany({
        where: { candidateId: initial.candidateId }, select: { id: true, status: true },
      });
      const authorizationIds = await tx.dispatchExitAuthorization.findMany({
        where: { waybillId: { in: relatedWaybills.map(waybill => waybill.id) }, status: 'ACTIVE' },
        select: { id: true, waybillId: true },
      });
      for (const key of [...new Set([...relatedWaybills.map(waybill => `ACCOUNTING_DISPATCH_WAYBILL:${waybill.id}`),
        `GUARD_QUEUE:${lockRevision.queueTurnId}`,
        `LOGISTICS_ALLOCATION_REVISION:${lockRevision.id}`,
        ...authorizationIds.map(({ id }) => `DISPATCH_EXIT_AUTHORIZATION:${id}`),
        ...lockRevision.lines.flatMap(line => line.partnerLineageId ? [`PARTNER_SHIPMENT_LINEAGE:${line.partnerLineageId}`] : []),
      ])].sort()) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
      }
      const waybill = (await readWaybill())!;
      const revision = waybill.candidate.allocationRevision;
      const { loading, queueTurn: turn } = revision;
      const cancelled = loading.status === 'CANCELLED';
      const explanation = input.explanation?.trim() || null;
      if (waybill.physicalExit?.method === method && waybill.physicalExit.occurredAt.getTime() === input.occurredAt.getTime()) {
        return waybill.physicalExit;
      }
      if (turn.id !== queueTurnId ||
          await tx.manualOutageExit.count({ where: { queueTurnId: turn.id, status: { not: 'SPOILED' } } })) {
        throw new PhysicalGateExitConflictError('برای این نوبت، خروج یا پروندهٔ خروج هنگام قطعی ثبت شده است.');
      }
      if (!revision.sealedAt || !revision.lines.length || !['FINALIZED', 'CANCELLED'].includes(loading.status) ||
          !['ISSUED', 'VOIDED'].includes(waybill.status) ||
          input.occurredAt < waybill.issuedAt || input.occurredAt < revision.sealedAt ||
          (waybill.voidedAt && input.occurredAt >= waybill.voidedAt) ||
          (loading.cancelledAt && input.occurredAt >= loading.cancelledAt)) {
        throw new PhysicalGateExitConflictError('در زمان واردشده، بارنامه و تخصیص معتبر نبوده‌اند.');
      }
      if ((!cancelled && (waybill.candidate.status !== 'ACCEPTED' ||
          turn.status !== 'LOADING_FINALIZED' || (turn.loadingId !== loading.id && loading.visitTurnId !== turn.id))) ||
          (cancelled && !loading.cancelledAt)) {
        throw new PhysicalGateExitConflictError('وضعیت فعلی بارگیری با ثبت این خروج سازگار نیست.');
      }
      if (turn.loadingId && (turn.loadingId !== loading.id && loading.visitTurnId !== turn.id)) {
        const other = await tx.logisticsLoading.findUnique({ where: { id: turn.loadingId }, select: { loadingNumber: true } });
        throw new PhysicalGateExitConflictError(`این نوبت در بارگیری ${other?.loadingNumber ?? turn.loadingId} استفاده شده است.`);
      }
      const driverId = queueTurnDriverIdentity(turn);
      const admission = asRecord(turn.admissionSnapshot);
      const plate = String(asRecord(admission.plate).plate || asRecord(admission.vehicle).plate || '').trim();
      if (!driverId || (!plate && turn.driverSource !== 'PERSONAL_PICKUP')) {
        throw new PhysicalGateExitConflictError('اطلاعات راننده یا خودرو در بارنامه کامل نیست.');
      }
      const itemIds = revision.lines.flatMap(line => line.sourceContractItemId ? [line.sourceContractItemId] : []);
      await lockShipmentTruth(tx, itemIds);
      const releases = cancelled ? await tx.shipmentQuantityEvidence.findMany({ where: { kind: 'ALLOCATION_RELEASED',
        sourceType: 'FINALIZED_LOADING_CANCELLATION', sourceId: { in: revision.lines.map(line => line.id) } } }) : [];
      const releaseByLine = new Map(releases.map(release => [release.sourceId, release]));
      if (cancelled && revision.lines.some(line => {
        const release = releaseByLine.get(line.id);
        return !release || !release.quantity.equals(line.quantity) || release.effectiveAt <= input.occurredAt ||
          asRecord(release.metadata).revisionId !== revision.id || asRecord(release.metadata).loadingId !== loading.id;
      })) {
        throw new PhysicalGateExitConflictError('سابقهٔ آزادسازی اقلام این بارگیری کامل نیست.');
      }
      const at = this.now();
      const exitId = randomUUID();
      const historicalInvoice = await tx.salesDispatchInvoice.findFirst({
        where: { loadingId: loading.id, issuedAt: { lte: input.occurredAt },
          AND: { OR: [{ queueTurnId: turn.id }, { queueTurnId: null }] },
          OR: [{ voidedAt: null }, { voidedAt: { gt: input.occurredAt } }] },
        select: { id: true, snapshot: true }, orderBy: { issuedAt: 'desc' },
      });
      const invoiceEvidence = asRecord(historicalInvoice?.snapshot).evidence;
      const invoiceId = historicalInvoice && Array.isArray(invoiceEvidence)
        && invoiceEvidence.some(item => asRecord(item).waybillId === waybill.id) ? historicalInvoice.id : null;
      const snapshot = { schemaVersion: 1, method, loadingId: loading.id, waybillId: waybill.id,
        ...(invoiceId ? { salesInvoiceId: invoiceId } : {}),
        dispatchNumber: String(waybill.number), waybillIntegrityHash: waybill.integrityHash, allocationRevisionId: revision.id,
        allocationIntegrityHash: revision.integrityHash, queueTurnId: turn.id, admissionIntegrityHash: turn.integrityHash,
        driverSource: turn.driverSource, driverId, vehiclePlate: plate, occurredAt: input.occurredAt, recordedAt: at,
        recordedBy: input.actorId, actorRole: actor.role, explanation, notifyBuyer: input.notifyBuyer };
      const exit = await tx.guardPhysicalExit.create({ data: { id: exitId, method, waybillId: waybill.id,
        queueTurnId: turn.id, allocationRevisionId: revision.id, occurredAt: input.occurredAt, recordedAt: at,
        recordedBy: input.actorId, snapshot: json(snapshot), integrityHash: digest(snapshot) } });
      for (const line of revision.lines) {
        const evidence = { id: `${exitId}:${line.id}`, ...shipmentSourceForAllocationLine(line), productRowId: line.productRowId,
          unit: line.unit, kind: 'PHYSICAL_EXIT' as const, quantity: exactQuantityText(line.quantity),
          effectiveAt: input.occurredAt.toISOString(), recordedAt: at.toISOString(), sourceType: method,
          sourceId: `${exitId}:${line.id}`, sourceVersion: 1, integrityHash: '', metadata: { loadingId: loading.id,
            waybillId: waybill.id, physicalExitId: exitId, allocationLineId: line.id, allocationRevisionId: revision.id,
            ...(cancelled ? { cancellationReleaseId: releaseByLine.get(line.id)!.id } : {}) } };
        evidence.integrityHash = shipmentQuantityEvidenceIntegrityHash(evidence);
        await tx.shipmentQuantityEvidence.create({ data: { ...evidence, quantity: line.quantity,
          effectiveAt: input.occurredAt, recordedAt: at, metadata: evidence.metadata } });
      }
      const projections = await Promise.all([...new Set(revision.lines.flatMap(line => line.sourceContractId ? [line.sourceContractId] : []))]
        .map(contractId => readShipmentQuantityProjection(tx, { contractId }, { cutoff: at.toISOString() })));
      const partnerProjection = revision.partnerCaseId
        ? await readPartnerShipmentQuantityProjection(tx, revision.partnerCaseId, { cutoff: at.toISOString() }) : null;
      const lineageIds = new Set(revision.lines.map(line => line.partnerLineageId));
      const affectedRows = [...projections.flatMap(projection => projection.rows.filter(row => itemIds.includes(row.contractItemId))),
        ...(partnerProjection?.rows.filter(row => lineageIds.has(row.lineageId)) ?? [])];
      if (affectedRows.length !== new Set(revision.lines.map(line => line.sourceContractItemId ?? line.partnerLineageId)).size ||
          affectedRows.some(row => row.health !== 'CURRENT' || !row.quantities)) {
        throw new PhysicalGateExitConflictError('ماندهٔ اقلام بارگیری قابل تأیید نیست.');
      }
      if (affectedRows.some(row => row.hasNegativeAvailability)) {
        const other = await tx.logisticsLoading.findMany({ where: { id: { not: loading.id }, status: 'FINALIZED',
          canonicalAllocationRevisions: { some: { lines: { some: { OR: [
            { sourceContractItemId: { in: itemIds } },
            { partnerLineageId: { in: [...lineageIds].filter((id): id is string => Boolean(id)) } },
          ] } } } } }, select: { loadingNumber: true }, orderBy: { loadingDate: 'desc' } });
        throw new PhysicalGateExitConflictError(other.length
          ? `ماندهٔ کالا با بارگیری‌های ${other.map(row => row.loadingNumber).join('، ')} تعارض دارد.`
          : 'مقدار خروج با ماندهٔ فعلی اقلام تعارض دارد.');
      }
      for (const projection of projections) await persistShipmentQuantityProjection(tx, projection);
      for (const { id, waybillId } of authorizationIds) {
        await tx.dispatchExitAuthorization.updateMany({ where: { id, status: 'ACTIVE' }, data: { status: 'REVOKED',
          revokedAt: at, revokedBy: input.actorId, revocationReason: method } });
        await appendAudit(tx, { aggregateType: 'DISPATCH_EXIT_AUTHORIZATION', aggregateId: id,
          eventType: 'REVOKED_BY_MANAGER_RECORDED_PAST_EXIT', payload: { physicalExitId: exitId, waybillId },
          actorId: input.actorId, at });
      }
      if (waybill.status === 'ISSUED') {
        await tx.accountingDispatchWaybill.update({ where: { id: waybill.id }, data: { status: 'EXIT_RECORDED' } });
      }
      for (const successor of relatedWaybills.filter(item => item.id !== waybill.id && item.status === 'ISSUED')) {
        await tx.accountingDispatchWaybill.update({ where: { id: successor.id }, data: { status: 'VOIDED',
          voidedAt: at, voidedBy: input.actorId, voidReason: 'خروج پیش از صدور این بارنامه انجام شده است.' } });
        await appendAudit(tx, { aggregateType: 'ACCOUNTING_DISPATCH_WAYBILL', aggregateId: successor.id,
          eventType: 'VOIDED_AFTER_MANAGER_RECORDED_PAST_EXIT', payload: { physicalExitId: exitId, historicalWaybillId: waybill.id },
          actorId: input.actorId, at });
      }
      const closeTurn = last && (!cancelled || turn.status === 'AVAILABLE_FOR_LOADING' || members.length > 1);
      if (closeTurn) {
        await tx.guardDriverQueueTurn.update({ where: { id: turn.id }, data: { status: 'EXIT_RECORDED',
          exitedAt: input.occurredAt, exitedBy: input.actorId } });
      }
      await appendQueueEvent(tx, { turnId: turn.id, eventType: method, fromStatus: turn.status,
        toStatus: closeTurn ? 'EXIT_RECORDED' : turn.status, actorId: input.actorId, reason: explanation, payload: snapshot });
      await appendAudit(tx, { aggregateType: 'GUARD_PHYSICAL_EXIT', aggregateId: exitId, eventType: method,
        payload: { ...snapshot, integrityHash: exit.integrityHash }, actorId: input.actorId, at });
      await registerDispatchFinancialFollowup(tx, revision.id, loading.id, input.occurredAt);
      const phoneNumber = String(asRecord(asRecord(revision.snapshot).notification).confirmationPhone || '').trim() || null;
      const effectiveAt = await dispatchDeliveryReceiptsEffectiveAt(tx, at);
      const buyerLinksRetired = effectiveAt !== null && at >= effectiveAt;
      if (isDispatchDeliveryReceiptEligible(turn.driverSource, input.occurredAt, effectiveAt)) {
        await createDispatchDeliveryReceipt(tx, { physicalExitId: exitId, confirmationPhone: phoneNumber,
          now: at, sendCode: input.notifyBuyer });
      } else if (input.notifyBuyer && (!buyerLinksRetired || isDispatchDeliveryReceiptExempt(turn.driverSource))) {
        const vehiclePlate = turn.driverSource === 'PERSONAL_PICKUP' ? 'سواری شخصی' : plate;
        const intent = await tx.dispatchBuyerSmsIntent.create({ data: { physicalExitId: exitId,
          idempotencyKey: `BUYER_EXIT:${exitId}`, phoneNumber, dispatchNumber: String(waybill.number), vehiclePlate,
          payload: { dispatchNumber: String(waybill.number), vehiclePlate }, status: phoneNumber ? 'PENDING' : 'NEEDS_ATTENTION', availableAt: at } });
        if (!buyerLinksRetired) {
          const confirmation = invoiceId && await registerBuyerConfirmationAtExit(tx, {
            invoiceId, smsIntentId: intent.id, phoneNumber, at, pastExitAt: input.occurredAt,
          });
          if (!confirmation) await tx.dispatchBuyerSmsIntent.update({ where: { id: intent.id },
            data: { status: 'NEEDS_ATTENTION', lastError: 'Buyer receipt confirmation was unavailable or already registered.' } });
        }
      }
      await settleExitWithin(tx,exit.id,invoiceId,groupMovementIds);
      return exit;
      };
      if (!members.length) return record(input,true);
      if (!members.some(m => m.id === input.loadingId)) throw new PhysicalGateExitConflictError('بارگیری در زمان خروج معتبر نبوده است.');
      const targets = await tx.accountingDispatchWaybill.findMany({ where: { candidate: { allocationRevision: {
        queueTurnId, loadingId: { in: members.map(m => m.id) } } }, issuedAt: { lte: input.occurredAt },
        OR: [{ voidedAt: null }, { voidedAt: { gt: input.occurredAt } }] },
        select: { id: true, candidate: { select: { allocationRevision: { select: { loadingId: true } } } } } });
      if (targets.length !== members.length || !targets.some(t => t.id === input.waybillId) ||
          new Set(targets.map(t => t.candidate.allocationRevision.loadingId)).size !== members.length)
        throw new PhysicalGateExitConflictError('در این ساعت برای هر بارگیری باید دقیقاً یک بارنامهٔ معتبر وجود داشته باشد.');
      for (const target of targets) if (target.id !== input.waybillId)
        await record({ ...input, loadingId: target.candidate.allocationRevision.loadingId, waybillId: target.id },false);
      return record(input,true);
    });
  }

  async listCurrentlyAuthorized(loadingId?: string, guard?: PartnerLoadingActor) {
    const at = this.now();
    const authorizations = await this.prisma.dispatchExitAuthorization.findMany({ where: {
      status: 'ACTIVE', validUntil: { gt: at }, waybill: { status: AccountingDispatchWaybillStatus.ISSUED,
        candidate: { allocationRevision: { ...(loadingId ? { loadingId } : {}), sealedAt: { not: null },
          queueTurn: { status: GuardDriverQueueTurnStatus.LOADING_FINALIZED } } } },
    }, include: { waybill: { include: { candidate: { include: { allocationRevision: { include: {
      queueTurn: true, lines: true,
      loading: { select: { sepidarInvoices: { select: { number: true }, orderBy: { number: 'asc' } } } },
    } } } } } } }, orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }] });
    const eligible = await Promise.all(authorizations.map(async authorization => {
      const revision = authorization.waybill.candidate.allocationRevision;
      if (await this.prisma.dispatchCommercialPricing.findUnique({ where: { revisionId: revision.id }, select: { revisionId: true } })) return true;
      return ordinaryDispatchSourcesEligible(this.prisma, revision.lines.map(line => line.sourceContractId));
    }));
    const blockedTurns = new Set(authorizations.flatMap((authorization, index) => {
      const revision = authorization.waybill.candidate.allocationRevision;
      return !eligible[index] || revision.queueTurn.addingLoading ? [revision.queueTurnId] : [];
    }));
    const active = authorizations.filter(item => !blockedTurns.has(item.waybill.candidate.allocationRevision.queueTurnId));
    const invoices = guard && await readGuardLoadingInvoiceNumbers(this.prisma, guard,
      active.map(item => item.waybill.candidate.allocationRevision.loadingId));
    return active.map((authorization) => {
      const revision = authorization.waybill.candidate.allocationRevision;
      const trip = invoices?.get(JSON.stringify([revision.loadingId, revision.queueTurnId]));
      const salesInvoiceNumber = trip?.salesInvoiceNumber
        ?? invoices?.get(revision.loadingId)?.salesInvoiceNumber;
      return {
        ...(salesInvoiceNumber && { salesInvoiceNumber }), id: authorization.id, waybillId: authorization.waybillId,
        dispatchNumber: authorization.waybill.number.toString(), validUntil: authorization.validUntil,
        method: authorization.method, queueTurnId: revision.queueTurnId,
        sepidarInvoiceNumbers: revision.loading.sepidarInvoices.map(({ number }) => number),
        ...(authorization.driverSource === 'PERSONAL_PICKUP' ? {
          summary: projectAccountingDispatchCandidateSummary(revision.snapshot),
        } : {}),
        admissionSnapshot: revision.queueTurn.admissionSnapshot,
      };
    });
  }

  async recordExit(input: { authorizationId: string; actorId: string; effectiveAuthority: unknown; idempotencyKey?: string;
    correlationId?: string; reasonDetail?: string; effectiveAt?: Date }) {
    const idempotencyKey = required(input.idempotencyKey, 'idempotencyKey'); const correlationId = required(input.correlationId, 'correlationId');
    const authorizationId = required(input.authorizationId, 'authorizationId');
    const actorId = required(input.actorId, 'actorId');
    const initial = await this.prisma.dispatchExitAuthorization.findUnique({ where: { id: authorizationId }, include: { physicalExit: { include: exitDeliverySelect }, waybill: { include: { candidate: { include: { allocationRevision: true } } } } } });
    if (!initial) throw new PhysicalGateExitValidationError('Exit authorization was not found.');
    if (initial.physicalExit) return initial.physicalExit;
    const revisionId = initial.waybill.candidate.allocationRevisionId;
    const queueTurnId = initial.waybill.candidate.allocationRevision.queueTurnId;
    try {
      const result = await serializable(this.prisma, async (tx) => {
      const replay = await tx.guardPhysicalExit.findUnique({ where: { authorizationId }, include: exitDeliverySelect });
      if (replay) return replay;
      const visit = await activeVisitBills(tx, queueTurnId, PhysicalGateExitConflictError);
      const at = this.now();
      const groupMovementIds = visit && visit.bills.length > 1 ? new Set<string>() : undefined;
      const grants = visit ? await tx.dispatchExitAuthorization.findMany({ where: {
        waybillId: { in: visit.bills.map(b => b.id) }, status: 'ACTIVE', validUntil: { gt: at },
      }, orderBy: { waybillId: 'asc' } }) : [initial];
      if (visit && (grants.length !== visit.bills.length || !grants.some(g => g.id === authorizationId) ||
          grants.some(g => digest(asRecord(g.evidenceSnapshot).visit ?? null) !== digest(visit.evidence))))
        throw new PhysicalGateExitConflictError('مجوز همهٔ بارنامه‌های این مراجعه معتبر نیست. تأیید راننده را دوباره بررسی کنید.');
      const consume = async (authorizationId: string, revisionId: string, waybillId: string) => {
      for (const key of [`ACCOUNTING_DISPATCH_WAYBILL:${waybillId}`, `DISPATCH_EXIT_AUTHORIZATION:${authorizationId}`, `GUARD_QUEUE:${queueTurnId}`, `LOGISTICS_ALLOCATION_REVISION:${revisionId}`].sort()) {
        await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', key);
      }
      const authorization = await tx.dispatchExitAuthorization.findUnique({ where: { id: authorizationId }, include: {
        physicalExit: { include: exitDeliverySelect },
        waybill: { include: { candidate: { include: { allocationRevision: { include: { lines: true, queueTurn: true } } } } } },
      } });
      if (!authorization) throw new PhysicalGateExitValidationError('Exit authorization was not found.');
      if (authorization.physicalExit) return authorization.physicalExit;

      if (authorization.status !== 'ACTIVE') throw new PhysicalGateExitConflictError('Only a currently active authorization permits physical exit.');
      if (authorization.validUntil <= at) {
        await tx.dispatchExitAuthorization.update({ where: { id: authorization.id }, data: { status: 'EXPIRED' } });
        await appendAudit(tx, { aggregateType: 'DISPATCH_EXIT_AUTHORIZATION', aggregateId: authorization.id, eventType: 'EXPIRED_AT_EXIT_DESK',
          payload: { workspace: 'security', effectiveAuthority: input.effectiveAuthority,
            beforeStatus: 'ACTIVE', afterStatus: 'EXPIRED', waybillId: authorization.waybillId,
            queueTurnId: authorization.waybill.candidate.allocationRevision.queueTurnId, sessionId: authorization.sessionId,
            authorizationIntegrityHash: authorization.integrityHash, correlationId: authorization.id }, actorId, at });
        return { expired: true as const };
      }
      const waybill = authorization.waybill;
      const revision = waybill.candidate.allocationRevision;
      let salesInvoiceId: string;
      try { salesInvoiceId = await assertLoadingSalesInvoice(tx, revision.loadingId, revision.queueTurnId); }
      catch (error) { if (error instanceof SalesInvoiceError) throw new PhysicalGateExitConflictError(error.message); throw error; }
      if (!await assertDispatchCommercialPricingCurrent(tx, revision.id, PhysicalGateExitConflictError)) {
        await assertOrdinaryContractsDispatchEligible(tx, revision.lines.map(line => line.sourceContractId), PhysicalGateExitConflictError);
        await assertPartnerCommercialDispatchEligible(tx, [revision.partnerCaseId, ...revision.lines.map(line => line.partnerCaseId)], PhysicalGateExitConflictError);
      }
      const turn = revision.queueTurn;
      {
        await lockHrVehicleOperations(tx);
        if (!await isGuardQueueTurnCurrentlyReady(tx, turn, at)) throw new PhysicalGateExitConflictError('خروج مجاز نیست؛ شرایط رانندگی یا خودروی پرونده معتبر نیست. صلاحیت، گواهینامه و تخصیص جاری را بررسی کنید.');
      }
      if (waybill.status !== AccountingDispatchWaybillStatus.ISSUED || waybill.integrityHash !== authorization.waybillIntegrityHash) {
        throw new PhysicalGateExitConflictError('The authorized waybill snapshot is no longer valid.');
      }
      if (waybill.candidate.status !== 'ACCEPTED' || !revision.sealedAt) {
        throw new PhysicalGateExitConflictError('The authorized allocation is not active and sealed.');
      }
      if (turn.status !== GuardDriverQueueTurnStatus.LOADING_FINALIZED || (!visit && turn.loadingId !== revision.loadingId)) {
        throw new PhysicalGateExitConflictError('The Guard queue turn is not awaiting physical exit.');
      }
      const expectedDriverId = queueTurnDriverIdentity(turn);
      if (!expectedDriverId || expectedDriverId !== authorization.driverId || turn.driverSource !== authorization.driverSource) {
        throw new PhysicalGateExitConflictError('The authorization does not match the admitted driver snapshot.');
      }
      const revisionSnapshot = asRecord(revision.snapshot);
      const admissionSnapshot = asRecord(turn.admissionSnapshot);
      const notification = asRecord(revisionSnapshot.notification);
      const plate = String(asRecord(admissionSnapshot.plate).plate || asRecord(admissionSnapshot.vehicle).plate || '').trim();
      const phoneNumber = String(notification.confirmationPhone || '').trim() || null;
      const exitId = randomUUID();
      const snapshot = { schemaVersion: 1, salesInvoiceId, authorizationId: authorization.id, authorizationIntegrityHash: authorization.integrityHash,
        waybillId: waybill.id, dispatchNumber: waybill.number.toString(), waybillIntegrityHash: waybill.integrityHash,
        allocationRevisionId: revision.id, allocationIntegrityHash: revision.integrityHash, queueTurnId: turn.id,
        admissionIntegrityHash: turn.integrityHash, driverSource: turn.driverSource, driverId: expectedDriverId,
        vehiclePlate: plate, occurredAt: at, recordedBy: actorId };
      const physicalExit = await tx.guardPhysicalExit.create({ data: { id: exitId, authorizationId: authorization.id,
        waybillId: waybill.id, queueTurnId: turn.id, allocationRevisionId: revision.id, occurredAt: at, recordedAt: at,
        recordedBy: actorId, snapshot: json(snapshot), integrityHash: digest(snapshot) } });
      for (const line of revision.lines) {
        const evidence = { id: `${exitId}:${line.id}`, ...shipmentSourceForAllocationLine(line),
          productRowId: line.productRowId, unit: line.unit, kind: 'PHYSICAL_EXIT' as const, quantity: exactQuantityText(line.quantity),
          effectiveAt: at.toISOString(), recordedAt: at.toISOString(), sourceType: 'GUARD_PHYSICAL_EXIT', sourceId: `${exitId}:${line.id}`,
          sourceVersion: 1, integrityHash: '', metadata: { loadingId: revision.loadingId, waybillId: waybill.id, physicalExitId: exitId,
            authorizationId: authorization.id, allocationLineId: line.id, allocationRevisionId: revision.id } };
        evidence.integrityHash = shipmentQuantityEvidenceIntegrityHash(evidence);
        await tx.shipmentQuantityEvidence.create({ data: { ...shipmentSourceForAllocationLine(line),
          productRowId: evidence.productRowId, unit: evidence.unit, kind: evidence.kind, quantity: line.quantity,
          effectiveAt: at, recordedAt: at, sourceType: evidence.sourceType, sourceId: evidence.sourceId, sourceVersion: 1,
          integrityHash: evidence.integrityHash, metadata: json(evidence.metadata) } });
      }
      const consumed = await tx.dispatchExitAuthorization.updateMany({ where: { id: authorization.id, status: 'ACTIVE' }, data: { status: 'CONSUMED', consumedAt: at, consumedBy: actorId } });
      if (consumed.count !== 1) throw new PhysicalGateExitConflictError('The authorization was finalized by a competing command.');
      await tx.accountingDispatchWaybill.update({ where: { id: waybill.id }, data: { status: AccountingDispatchWaybillStatus.EXIT_RECORDED } });
      const effectiveAt = await dispatchDeliveryReceiptsEffectiveAt(tx, at);
      if (isDispatchDeliveryReceiptEligible(turn.driverSource, at, effectiveAt)) {
        await createDispatchDeliveryReceipt(tx, { physicalExitId: exitId, confirmationPhone: phoneNumber, now: at, sendCode: true });
      } else {
        const smsIntent = await tx.dispatchBuyerSmsIntent.create({ data: { physicalExitId: exitId, idempotencyKey: `BUYER_EXIT:${exitId}`,
          sessionId: authorization.sessionId,
          phoneNumber, dispatchNumber: waybill.number.toString(), vehiclePlate: turn.driverSource === 'PERSONAL_PICKUP' ? 'سواری شخصی' : plate,
          payload: json({ dispatchNumber: waybill.number.toString(), vehiclePlate: turn.driverSource === 'PERSONAL_PICKUP' ? 'سواری شخصی' : plate }), status: phoneNumber ? 'PENDING' : 'NEEDS_ATTENTION', availableAt: at } });
        await registerBuyerConfirmationAtExit(tx, { invoiceId: salesInvoiceId, smsIntentId: smsIntent.id, phoneNumber, at });
        if (!phoneNumber) await tx.dispatchConfirmationAlert.create({ data: { sessionId: authorization.sessionId,
          alertType: 'BUYER_EXIT_SMS_NEEDS_ATTENTION', payload: json({ physicalExitId: exitId, smsIntentId: smsIntent.id,
            dispatchNumber: waybill.number.toString(), status: 'NEEDS_ATTENTION', detail: 'No confirmed buyer notification phone was snapshotted.' }) } });
      }
      await registerDispatchFinancialFollowup(tx, revisionId, revision.loadingId, at);
      await appendAudit(tx, { aggregateType: 'GUARD_PHYSICAL_EXIT', aggregateId: exitId, eventType: 'PHYSICAL_EXIT_RECORDED',
        payload: { workspace: 'security', effectiveAuthority: input.effectiveAuthority,
          ...guardPhysicalExitReasonEvidence(input.reasonDetail),
          idempotencyKey, effectiveAt: (input.effectiveAt ?? at).toISOString(),
          authorizationId: authorization.id, authorizationIntegrityHash: authorization.integrityHash,
          waybillId: waybill.id, waybillIntegrityHash: waybill.integrityHash, queueTurnId: turn.id, queueTurnIntegrityHash: turn.integrityHash,
          allocationRevisionId: revision.id, allocationIntegrityHash: revision.integrityHash, sessionId: authorization.sessionId,
          before: { authorization: 'ACTIVE', waybill: 'ISSUED', queueTurn: 'LOADING_FINALIZED' },
          after: { authorization: 'CONSUMED', waybill: 'EXIT_RECORDED', queueTurn: 'EXIT_RECORDED' }, correlationId }, actorId, at });
      await appendAudit(tx, { aggregateType: 'DISPATCH_EXIT_AUTHORIZATION', aggregateId: authorization.id, eventType: 'CONSUMED_AT_PHYSICAL_EXIT',
        payload: { workspace: 'security', effectiveAuthority: input.effectiveAuthority,
          beforeStatus: 'ACTIVE', afterStatus: 'CONSUMED', physicalExitId: exitId,
          waybillId: waybill.id, queueTurnId: turn.id, sessionId: authorization.sessionId,
          authorizationIntegrityHash: authorization.integrityHash, correlationId: exitId }, actorId, at });
      await refreshProjectionContracts(tx, revision.lines.filter(line => line.sourceKind === 'SALES_CONTRACT')
        .map(line => shipmentSourceForAllocationLine(line).contractId).filter((id): id is string => Boolean(id)));
      await settleExitWithin(tx,physicalExit.id,salesInvoiceId,groupMovementIds);
      return tx.guardPhysicalExit.findUniqueOrThrow({ where: { id: physicalExit.id }, include: exitDeliverySelect });
      };
      const exits: Exclude<Awaited<ReturnType<typeof consume>>, {expired: true}>[] = [];
      for (const grant of grants) {
        const member = visit?.bills.find(b => b.id === grant.waybillId);
        const item = await consume(grant.id, member?.candidate.allocationRevision.id ?? revisionId, grant.waybillId);
        if ('expired' in item) {
          if (visit) throw new PhysicalGateExitConflictError('مجوز خروج منقضی شد.');
          return item;
        }
        exits.push(item);
      }
      const main = exits.find(item => item.authorizationId === authorizationId);
      if (!main) throw new PhysicalGateExitConflictError('مجوز این خودرو دیگر معتبر نیست.');
      const closed = await tx.guardDriverQueueTurn.updateMany({ where: { id: queueTurnId, status: 'LOADING_FINALIZED' },
        data: { status: 'EXIT_RECORDED', exitedAt: at, exitedBy: actorId } });
      if (closed.count !== 1) throw new PhysicalGateExitConflictError('وضعیت خودرو هنگام ثبت خروج تغییر کرد.');
      await appendQueueEvent(tx, { turnId: queueTurnId, eventType: 'PHYSICAL_EXIT_RECORDED', fromStatus: 'LOADING_FINALIZED',
        toStatus: 'EXIT_RECORDED', actorId, payload: { physicalExitId: main.id, authorizationId, waybillId: main.waybillId,
          physicalExitIds: exits.map(item => item.id) } });
      return main;
      });
      if ('expired' in result) throw new PhysicalGateExitConflictError('The exit authorization expired before physical exit.');
      return result;
    } catch (error) {
      if (error instanceof PhysicalGateExitConflictError) {
        const at = this.now();
        const current = await this.prisma.dispatchExitAuthorization.findUnique({ where: { id: authorizationId }, include: {
          waybill: { include: { candidate: { include: { allocationRevision: true } } } },
        } });
        if (current && current.status !== 'EXPIRED') await this.prisma.$transaction((tx) => appendAudit(tx, {
          aggregateType: 'DISPATCH_EXIT_AUTHORIZATION', aggregateId: current.id, eventType: 'PHYSICAL_EXIT_DENIED',
          payload: { workspace: 'security', effectiveAuthority: input.effectiveAuthority,
            reason: error.message, authorizationStatus: current.status, waybillId: current.waybillId,
            queueTurnId: current.waybill.candidate.allocationRevision.queueTurnId, sessionId: current.sessionId,
            authorizationIntegrityHash: current.integrityHash, correlationId: current.id, deviceContext: null }, actorId, at,
        }));
      }
      throw error;
    }
  }

  async deliverBuyerSms(intentId: string) {
    assertSmsWorkerOwner();
    if (!this.dependencies.sendBuyerSms) throw new PhysicalGateExitValidationError('The buyer SMS gateway is not configured.');
    const at = this.now();
    const { intent, phoneNumber } = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `DISPATCH_BUYER_SMS:${intentId}`);
      const current = await tx.dispatchBuyerSmsIntent.findUnique({ where: { id: intentId },
        include: { physicalExit: { select: { occurredAt: true } },
          manualOutageExit: { select: { actualOccurredAt: true } },
          invoiceConfirmation: { select: { phoneNumber: true, codeExpiresAt: true, decidedAt: true, invoice: { select: { voidedAt: true } } } } } });
      const confirmation = current?.invoiceConfirmation;
      const phoneNumber = current?.phoneNumber ?? (confirmation && !confirmation.decidedAt &&
        !confirmation.invoice.voidedAt && confirmation.codeExpiresAt > at ? confirmation.phoneNumber : null);
      if (!current || (current.status !== DispatchBuyerSmsStatus.PENDING && current.status !== DispatchBuyerSmsStatus.RETRY)
        || current.unknownAt || !await isFreshSmsWork(tx, current.createdAt,
          current.physicalExit?.occurredAt ?? current.manualOutageExit?.actualOccurredAt)
        || current.attemptCount >= MAX_SMS_ATTEMPTS || current.availableAt > at || !phoneNumber) {
        throw new PhysicalGateExitConflictError('The buyer SMS intent is not ready for delivery.');
      }
      const intent = await tx.dispatchBuyerSmsIntent.update({ where: {
        id: current.id, status: current.status, attemptCount: current.attemptCount, unknownAt: null, availableAt: { lte: at },
      }, data: { status: DispatchBuyerSmsStatus.SENDING, attemptCount: { increment: 1 }, lastAttemptAt: at } });
      return { intent, phoneNumber };
    });
    let result: SmsResult;
    try { result = await this.dependencies.sendBuyerSms({ intentId: intent.id, phoneNumber, dispatchNumber: intent.dispatchNumber,
      vehiclePlate: intent.vehiclePlate, idempotencyKey: intent.idempotencyKey }); }
    catch { result = { outcome: 'UNKNOWN', detail: 'Buyer SMS submission outcome could not be established.' }; }
    const completedAt = this.now();
    const retryAt = result.outcome === 'FAILED' && result.retryable ? nextSmsRetryAt(completedAt, intent.attemptCount) : null;
    return this.prisma.$transaction(async (tx) => {
      const status = result.outcome === 'SENT' ? DispatchBuyerSmsStatus.SENT
        : result.outcome === 'UNKNOWN' ? DispatchBuyerSmsStatus.UNKNOWN
          : retryAt ? DispatchBuyerSmsStatus.RETRY : DispatchBuyerSmsStatus.NEEDS_ATTENTION;
      // Stale recovery may have already held this attempt for reconciliation.
      const updated = await tx.dispatchBuyerSmsIntent.update({ where: {
        id: intent.id, status: DispatchBuyerSmsStatus.SENDING, attemptCount: intent.attemptCount, lastAttemptAt: intent.lastAttemptAt,
      }, data: {
        status, sentAt: result.outcome === 'SENT' ? completedAt : undefined,
        providerMessageId: result.outcome === 'SENT' ? result.providerMessageId : undefined,
        unknownAt: result.outcome === 'UNKNOWN' ? completedAt : undefined,
        availableAt: retryAt ?? undefined,
        lastError: result.outcome === 'SENT' ? null : result.detail || 'Provider outcome is unknown',
      } });
      const detail = result.outcome === 'SENT' ? null : result.detail || 'Provider outcome is unknown';
      const sourceAggregateId = updated.physicalExitId || updated.manualOutageExitId || updated.id;
      await appendAudit(tx, { aggregateType: updated.physicalExitId ? 'GUARD_PHYSICAL_EXIT' : 'MANUAL_OUTAGE_EXIT', aggregateId: sourceAggregateId,
        eventType: `BUYER_SMS_${status}`, payload: { smsIntentId: updated.id, status, attemptCount: updated.attemptCount,
          providerMessageId: updated.providerMessageId, detail, correlationId: sourceAggregateId }, actorId: 'SYSTEM', at: completedAt });
      if (status === DispatchBuyerSmsStatus.UNKNOWN || status === DispatchBuyerSmsStatus.NEEDS_ATTENTION) {
        if (updated.sessionId) await tx.dispatchConfirmationAlert.create({ data: { sessionId: updated.sessionId,
          alertType: `BUYER_EXIT_SMS_${status}`, payload: json({ physicalExitId: updated.physicalExitId, smsIntentId: updated.id,
            dispatchNumber: updated.dispatchNumber, status, detail }) } });
        else await tx.dispatchEvidenceException.create({ data: { exceptionType: `BUYER_EXIT_SMS_${status}`,
          aggregateType: updated.manualOutageExitId ? 'MANUAL_OUTAGE_EXIT' : 'DISPATCH_BUYER_SMS',
          aggregateId: updated.manualOutageExitId || updated.id, createdBy: 'SYSTEM',
          detail: json({ smsIntentId: updated.id, dispatchNumber: updated.dispatchNumber, status, detail }) } });
      }
      return updated;
    });
  }
}
