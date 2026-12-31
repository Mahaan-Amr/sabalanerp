import type { GuardDriverSource, Prisma, PrismaClient } from '@prisma/client';
import { normalizePersianSearchTokens } from './crmCustomerSearch';
import { projectAccountingDispatchCandidateSummary } from './accountingDispatchCandidatePresentation';
import { DispatchDocumentAuthorizationError } from './dispatchDocuments/service';
import { readPartnerDispatchAccountingCapability, readPartnerDispatchAccountingViewCapability } from './partnerSales/accounting/capabilities';
import { createAuditedPartnerAuthorization } from './partnerSales/authorization/audited';
import { readPartnerSnapshot } from './partnerSales/authorization/readSnapshot';
import { MANAGER_RECORDED_PAST_EXIT_SOURCE } from './shipmentQuantityProjection';
import { dispatchDeliveryReceiptsEffectiveAt, isDispatchDeliveryReceiptEligible } from './dispatchDeliveryReceipts';

type ExitKind = 'GUARD_PHYSICAL_EXIT' | 'MANUAL_OUTAGE_EXIT';
type Cursor = { occurredAt: string; exitId: string; exitKind: ExitKind };
const pageSize = 50;
export type DriverDistributionStatus = 'CONFIRMED' | 'UNCONFIRMED' | 'RETURNED';

type DistributionFilters = { q?: string; status?: DriverDistributionStatus };

export function parseDriverDistributionFilters(query: { q?: unknown; status?: unknown }): DistributionFilters | null {
  const { q, status } = query;
  if (q !== undefined && (typeof q !== 'string' || q.length > 120)) return null;
  if (status !== undefined && status !== 'CONFIRMED' && status !== 'UNCONFIRMED' && status !== 'RETURNED') return null;
  return { q, status };
}

const record = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null;

export function parseDriverDistributionCursor(value: unknown): Cursor | null {
  if (typeof value !== 'string' || value.length > 300 || !/^[\w-]+$/.test(value)) return null;
  try {
    const { occurredAt, exitId, exitKind } = record(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
    if (typeof occurredAt !== 'string' || new Date(occurredAt).toISOString() !== occurredAt ||
      typeof exitId !== 'string' || !/^[\w-]{1,100}$/.test(exitId) ||
      (exitKind !== 'GUARD_PHYSICAL_EXIT' && exitKind !== 'MANUAL_OUTAGE_EXIT')) return null;
    return { occurredAt, exitId, exitKind };
  } catch {
    return null;
  }
}

const invoiceSelect = { id: true, number: true, issuedAt: true, voidedAt: true, snapshot: true } satisfies Prisma.SalesDispatchInvoiceSelect;
const revisionSelect = {
  loadingId: true,
  sourceKind: true,
  partnerCaseId: true,
  snapshot: true,
  loading: { select: { salesDispatchInvoices: {
    select: invoiceSelect,
    orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
  } } },
} satisfies Prisma.LogisticsAllocationRevisionSelect;

const commonSelect = {
  id: true, waybillId: true, recordedAt: true, snapshot: true,
  allocationRevision: { select: revisionSelect },
  queueTurn: { select: { id: true, internalDriverId: true, externalDriverId: true, driverSource: true, admissionSnapshot: true } },
  deliveryReceipt: { select: { id: true, status: true, paperConfirmed: true, historicalConfirmationCutoff: true } },
} as const;
const pickupAuthorizationSelect = {
  status: true, driverSource: true, driverId: true, waybillId: true, waybillIntegrityHash: true,
  method: true, issuedAt: true, validUntil: true, consumedAt: true, revokedAt: true,
} satisfies Prisma.DispatchExitAuthorizationSelect;
const pickupMethods: Partial<Record<GuardDriverSource, string>> = {
  CUSTOMER_PICKUP: 'CUSTOMER_PICKUP_OTP',
  PERSONAL_PICKUP: 'PERSONAL_PICKUP_ACCOUNTING',
};
const physicalSelect = {
  ...commonSelect, occurredAt: true, method: true,
  waybill: { select: { integrityHash: true, exitAuthorizations: { where: {
    method: { in: Object.values(pickupMethods) }, status: { in: ['ACTIVE', 'EXPIRED', 'REVOKED'] },
  }, select: pickupAuthorizationSelect } } },
  authorization: { select: pickupAuthorizationSelect },
} satisfies Prisma.GuardPhysicalExitSelect;
const outageSelect = { ...commonSelect, actualOccurredAt: true } satisfies Prisma.ManualOutageExitSelect;

type PhysicalExit = Prisma.GuardPhysicalExitGetPayload<{ select: typeof physicalSelect }>;
type OutageExit = Prisma.ManualOutageExitGetPayload<{ select: typeof outageSelect }>;
type Departure = (PhysicalExit & { kind: 'GUARD_PHYSICAL_EXIT' }) |
  (OutageExit & { kind: 'MANUAL_OUTAGE_EXIT'; occurredAt: Date });

function hasValidPickupAuthorization(exit: PhysicalExit) {
  const { authorization, queueTurn, occurredAt } = exit;
  const method = pickupMethods[queueTurn.driverSource];
  if (!method) return false;
  const matchesAtDeparture = (candidate: NonNullable<PhysicalExit['authorization']>) =>
    candidate.driverSource === queueTurn.driverSource && candidate.driverId === queueTurn.id &&
    candidate.method === method && candidate.waybillId === exit.waybillId &&
    candidate.waybillIntegrityHash === exit.waybill.integrityHash && candidate.issuedAt <= occurredAt &&
    candidate.validUntil > occurredAt && (!candidate.revokedAt || candidate.revokedAt > occurredAt);
  if (exit.method === MANAGER_RECORDED_PAST_EXIT_SOURCE) {
    return exit.waybill.exitAuthorizations.some(candidate => candidate.consumedAt === null &&
      (candidate.status !== 'REVOKED' || candidate.revokedAt !== null) && matchesAtDeparture(candidate));
  }
  return Boolean(authorization?.status === 'CONSUMED' &&
    authorization.consumedAt?.getTime() === occurredAt.getTime() && matchesAtDeparture(authorization));

}

function projectDeparture(exit: Departure) {
  const revision = exit.allocationRevision;
  const summary = projectAccountingDispatchCandidateSummary(revision.snapshot);
  const admission = record(exit.queueTurn.admissionSnapshot);
  const driver = record(admission.driver);
  const driverName = summary.driverName || [text(driver.firstName), text(driver.lastName)].filter(Boolean).join(' ') ||
    text(admission.driverName) || text(admission.fullName) ||
    [text(admission.firstName), text(admission.lastName)].filter(Boolean).join(' ') ||
    (exit.queueTurn.driverSource === 'PERSONAL_PICKUP' ? 'راننده شخصی' : null);

  const boundInvoiceId = text(record(exit.snapshot).salesInvoiceId);
  const invoices = revision.loading.salesDispatchInvoices;
  const invoice = boundInvoiceId
    ? invoices.find(item => item.id === boundInvoiceId)
    : invoices.find(item => {
      const evidence = record(item.snapshot).evidence;
      return item.issuedAt <= exit.occurredAt && (!item.voidedAt || item.voidedAt > exit.occurredAt) &&
        Array.isArray(evidence) && evidence.some(line => record(line).waybillId === exit.waybillId);
    });

  const trackedDriver = exit.queueTurn.driverSource === 'INTERNAL' || exit.queueTurn.driverSource === 'EXTERNAL';
  const status = exit.deliveryReceipt?.status;
  const pickupConfirmed = !trackedDriver && exit.kind === 'GUARD_PHYSICAL_EXIT' && hasValidPickupAuthorization(exit);
  return {
    id: `${exit.kind}:${exit.id}`,
    visitKey: exit.queueTurn.id, loadingId: revision.loadingId,
    exitId: exit.id,
    exitKind: exit.kind,
    driverSource: exit.queueTurn.driverSource,
    occurredAt: exit.occurredAt.toISOString(),
    recordedAt: exit.recordedAt?.toISOString() ?? null,
    driverName,
    customerName: summary.customerName,
    projectName: summary.projectName || (revision.sourceKind === 'PARTNER_CASE' ? summary.projectAddress : null),
    salesInvoiceNumber: invoice?.number.toString() ?? null,
    buyerConfirmed: (status === 'CONFIRMED' && Boolean(exit.deliveryReceipt?.historicalConfirmationCutoff)) || ((trackedDriver && status === 'CONFIRMED') || pickupConfirmed),
    buyerConfirmationSource: exit.deliveryReceipt?.historicalConfirmationCutoff ? 'HISTORICAL_MANAGEMENT' as const
      : pickupConfirmed ? 'EXIT_AUTHORIZATION' as const
      : !trackedDriver || status !== 'CONFIRMED' ? null : exit.deliveryReceipt?.paperConfirmed ? 'PAPER' as const : 'SMS' as const,
    returned: trackedDriver && status === 'RETURNED',
  };
}

function matchesDistributionFilters(row: ReturnType<typeof projectDeparture>, tokens: string[], status?: DriverDistributionStatus) {
  const result = row.returned ? 'RETURNED' : row.buyerConfirmed ? 'CONFIRMED' : 'UNCONFIRMED';
  if (status && status !== result) return false;
  if (!tokens.length) return true;
  const fields = [row.driverName, row.customerName, row.projectName, row.salesInvoiceNumber]
    .map(value => normalizePersianSearchTokens(value).join(' '));
  return tokens.every(token => fields.some(value => value.includes(token)));
}

function beforeCursor<K extends 'occurredAt' | 'actualOccurredAt'>(dateField: K, kind: ExitKind, before: Cursor) {
  const occurredAt = new Date(before.occurredAt);
  return [
    { [dateField]: { lt: occurredAt } },
    { [dateField]: occurredAt, id: kind < before.exitKind ? { lte: before.exitId } : { lt: before.exitId } },
  ];
}

const descending = (a: string, b: string) => a === b ? 0 : a > b ? -1 : 1;

export async function readDriverDistribution(database: PrismaClient, input: {
  actorId: string;
  correlationId: string;
  performance?: boolean;
  before?: Cursor;
  signal?: AbortSignal;
} & DistributionFilters) {
  return readPartnerSnapshot(database, async tx => {
    const partnerProfile = await tx.partnerProfile.findUnique({ where: { userId: input.actorId }, select: { id: true } });
    const authority = createAuditedPartnerAuthorization(tx, { actorId: input.actorId, purpose: 'ACCOUNTING', channel: 'LIST' },
      { correlationId: input.correlationId, reason: 'بررسی دسترسی توزیع رانندگان پرونده همکار' });
    const caseRead = new Map<string, boolean>();
    const allocationRevision: Prisma.LogisticsAllocationRevisionWhereInput = {
      OR: [{ sourceKind: 'SALES_CONTRACT', partnerCaseId: null },
        ...(!partnerProfile ? [{ sourceKind: 'PARTNER_CASE' as const, partnerCaseId: { not: null } }] : [])],
    };
    const tokens = normalizePersianSearchTokens(input.q).map(token =>
      /^[0-9,٬]+$/.test(token) ? token.replace(/[,٬]/g, '') : token).filter(Boolean);
    const deliveryReceipt = input.status === 'RETURNED' ? { status: 'RETURNED' as const } : undefined;
    const departures: { exit: Departure; row: ReturnType<typeof projectDeparture> }[] = [];
    const performance = new Map<string,{name:string; visits:Set<string>; loadings:Set<string>}>();
    let before = input.performance ? undefined : input.before;
    // Scan to the next authorized match. The returned cursor belongs to the last displayed row.
    while (departures.length <= pageSize) {
      input.signal?.throwIfAborted();
      const [physical, manual] = await Promise.all([
        tx.guardPhysicalExit.findMany({
          where: { allocationRevision, deliveryReceipt, OR: before && beforeCursor('occurredAt', 'GUARD_PHYSICAL_EXIT', before) },
          select: physicalSelect, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: pageSize + 1,
        }),
        tx.manualOutageExit.findMany({
          where: { status: 'REGISTERED', allocationRevision, deliveryReceipt,
            OR: before && beforeCursor('actualOccurredAt', 'MANUAL_OUTAGE_EXIT', before) },
          select: outageSelect, orderBy: [{ actualOccurredAt: 'desc' }, { id: 'desc' }], take: pageSize + 1,
        }),
      ]);
      const candidates: Departure[] = [
        ...physical.map(exit => ({ ...exit, kind: 'GUARD_PHYSICAL_EXIT' as const })),
        ...manual.map(exit => ({ ...exit, kind: 'MANUAL_OUTAGE_EXIT' as const, occurredAt: exit.actualOccurredAt })),
      ];
      candidates.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || descending(a.id, b.id) || descending(a.kind, b.kind));
      for (const exit of candidates.slice(0, pageSize + 1)) {
        before = { occurredAt: exit.occurredAt.toISOString(), exitKind: exit.kind, exitId: exit.id };
        const row = projectDeparture(exit);
        if (!matchesDistributionFilters(row, tokens, input.status)) continue;
        const { partnerCaseId } = exit.allocationRevision;
        if (partnerCaseId && !caseRead.has(partnerCaseId)) {
          caseRead.set(partnerCaseId, (await authority.authorize('ACCOUNTING_READ', { kind: 'CASE', id: partnerCaseId })).ok);
        }
        if (partnerCaseId && !caseRead.get(partnerCaseId)) continue;
        if (input.performance) {
          const turn = exit.queueTurn;
          // Unregistered drivers have no stable identity across admissions.
          const identity = turn.driverSource + ":" + (turn.internalDriverId ?? turn.externalDriverId ?? turn.id);
          const totals = performance.get(identity) ?? { name: row.driverName || 'بدون نام', visits: new Set<string>(), loadings: new Set<string>() };
          totals.visits.add(turn.id);
          totals.loadings.add(row.loadingId);
          performance.set(identity, totals);
        } else departures.push({ exit, row });
        if (departures.length > pageSize) break;
      }
      if (candidates.length <= pageSize) break;
    }
    // Partner authorization takes Case locks before the actor and revision.
    if (!caseRead.size) {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${input.actorId} FOR UPDATE`;
      await tx.$queryRaw`SELECT revision FROM effective_authorization_state WHERE id = 1 FOR UPDATE`;
    }
    if (!await readPartnerDispatchAccountingViewCapability(tx, input.actorId)) {
      throw new DispatchDocumentAuthorizationError('Current Accounting dispatch view authority is required.');
    }
    const manageCodes = !partnerProfile && await readPartnerDispatchAccountingCapability(tx, input.actorId);
    const effectiveAt = await dispatchDeliveryReceiptsEffectiveAt(tx);
    const caseWrite = new Map<string, boolean>();
    const rows: (ReturnType<typeof projectDeparture> & { receiptId: string | null })[] = [];
    for (const { exit, row } of departures.slice(0, pageSize)) {
      const { partnerCaseId } = exit.allocationRevision;
      if (manageCodes && exit.deliveryReceipt && partnerCaseId && !caseWrite.has(partnerCaseId)) {
        caseWrite.set(partnerCaseId, (await authority.authorize('ACCOUNTING_WRITE', { kind: 'CASE', id: partnerCaseId })).ok);
      }
      const canRecover = manageCodes && (!partnerCaseId || caseWrite.get(partnerCaseId) === true) &&
        isDispatchDeliveryReceiptEligible(exit.queueTurn.driverSource, exit.occurredAt, effectiveAt);
      rows.push({ ...row, receiptId: canRecover ? exit.deliveryReceipt?.id ?? null : null });
    }
    const last = rows.at(-1);
    const nextCursor = last && departures.length > pageSize
      ? Buffer.from(JSON.stringify({ occurredAt: last.occurredAt, exitId: last.exitId, exitKind: last.exitKind })).toString('base64url')
      : null;
    return { rows, nextCursor, ...(input.performance ? { performance: Array.from(performance.values(), item => ({
      name: item.name, visits: item.visits.size, loadings: item.loadings.size,
    })) } : {}) };
  }, { signal: input.signal });
}
