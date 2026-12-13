import type { GuardDriverSource, Prisma, PrismaClient } from '@prisma/client';
import { projectAccountingDispatchCandidateSummary } from './accountingDispatchCandidatePresentation';
import { DispatchDocumentAuthorizationError } from './dispatchDocuments/service';
import { readPartnerDispatchAccountingCapability, readPartnerDispatchAccountingViewCapability } from './partnerSales/accounting/capabilities';
import { createAuditedPartnerAuthorization } from './partnerSales/authorization/audited';
import { readPartnerSnapshot } from './partnerSales/authorization/readSnapshot';
import { isDispatchDeliveryRecoveryAvailable } from './dispatchDeliveryRecovery';

type ExitKind = 'GUARD_PHYSICAL_EXIT' | 'MANUAL_OUTAGE_EXIT';
type Cursor = { occurredAt: string; exitId: string; exitKind: ExitKind };
const pageSize = 50;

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
  queueTurn: { select: { id: true, driverSource: true, admissionSnapshot: true } },
  deliveryReceipt: { select: { id: true, status: true } },
} as const;
const physicalSelect = {
  ...commonSelect, occurredAt: true,
  waybill: { select: { integrityHash: true } },
  authorization: { select: { status: true, driverSource: true, driverId: true, waybillId: true,
    waybillIntegrityHash: true, method: true, issuedAt: true, validUntil: true, consumedAt: true, revokedAt: true } },
} satisfies Prisma.GuardPhysicalExitSelect;
const outageSelect = { ...commonSelect, actualOccurredAt: true } satisfies Prisma.ManualOutageExitSelect;

type PhysicalExit = Prisma.GuardPhysicalExitGetPayload<{ select: typeof physicalSelect }>;
type OutageExit = Prisma.ManualOutageExitGetPayload<{ select: typeof outageSelect }>;
type Departure = (PhysicalExit & { kind: 'GUARD_PHYSICAL_EXIT' }) |
  (OutageExit & { kind: 'MANUAL_OUTAGE_EXIT'; occurredAt: Date });

function hasValidPickupAuthorization(exit: PhysicalExit) {
  const { authorization, queueTurn, occurredAt } = exit;
  const methods: Partial<Record<GuardDriverSource, string>> = {
    CUSTOMER_PICKUP: 'CUSTOMER_PICKUP_OTP',
    PERSONAL_PICKUP: 'PERSONAL_PICKUP_ACCOUNTING',
  };
  return Boolean(authorization && authorization.status === 'CONSUMED' &&
    authorization.driverSource === queueTurn.driverSource && authorization.driverId === queueTurn.id &&
    authorization.method === methods[queueTurn.driverSource] &&
    authorization.waybillId === exit.waybillId && authorization.waybillIntegrityHash === exit.waybill.integrityHash &&
    authorization.issuedAt <= occurredAt && authorization.validUntil > occurredAt &&
    authorization.consumedAt?.getTime() === occurredAt.getTime() &&
    (!authorization.revokedAt || authorization.revokedAt > occurredAt));
}

function projectDeparture(exit: Departure, canRecover: boolean) {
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
  return {
    id: `${exit.kind}:${exit.id}`,
    exitId: exit.id,
    exitKind: exit.kind,
    driverSource: exit.queueTurn.driverSource,
    occurredAt: exit.occurredAt.toISOString(),
    recordedAt: exit.recordedAt?.toISOString() ?? null,
    driverName,
    customerName: summary.customerName,
    projectName: summary.projectName || (revision.sourceKind === 'PARTNER_CASE' ? summary.projectAddress : null),
    salesInvoiceNumber: invoice?.number.toString() ?? null,
    buyerConfirmed: trackedDriver ? status === 'CONFIRMED' :
      exit.kind === 'GUARD_PHYSICAL_EXIT' && hasValidPickupAuthorization(exit),
    receiptId: canRecover && isDispatchDeliveryRecoveryAvailable(exit.queueTurn.driverSource, exit.occurredAt) ? exit.deliveryReceipt?.id ?? null : null,
    returned: trackedDriver && status === 'RETURNED',
  };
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
  before?: Cursor;
}) {
  return readPartnerSnapshot(database, async tx => {
    const partnerProfile = await tx.partnerProfile.findUnique({ where: { userId: input.actorId }, select: { id: true } });
    const allowedPartnerCases: string[] = [];
    const writablePartnerCases = new Set<string>();
    let enteredCaseAuthority = false;
    if (!partnerProfile) {
      const partnerRevisions = await tx.logisticsAllocationRevision.groupBy({
        by: ['partnerCaseId'],
        where: { sourceKind: 'PARTNER_CASE', partnerCaseId: { not: null },
          OR: [{ physicalExit: { isNot: null } }, { manualOutageExit: { status: 'REGISTERED' } }] },
        orderBy: { partnerCaseId: 'asc' },
      });
      const authority = createAuditedPartnerAuthorization(tx, { actorId: input.actorId, purpose: 'ACCOUNTING', channel: 'LIST' },
        { correlationId: input.correlationId, reason: 'بررسی دسترسی توزیع رانندگان پرونده همکار' });
      for (const { partnerCaseId } of partnerRevisions) {
        if (!partnerCaseId) continue;
        enteredCaseAuthority = true;
        if ((await authority.authorize('ACCOUNTING_READ', { kind: 'CASE', id: partnerCaseId })).ok) {
          allowedPartnerCases.push(partnerCaseId);
          if ((await authority.authorize('ACCOUNTING_WRITE', { kind: 'CASE', id: partnerCaseId })).ok) {
            writablePartnerCases.add(partnerCaseId);
          }
        }
      }
    }
    // Partner authorization takes Case locks before the actor and revision.
    // The ordinary-only path enters the same actor -> revision fence here.
    if (!enteredCaseAuthority) {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${input.actorId} FOR UPDATE`;
      await tx.$queryRaw`SELECT revision FROM effective_authorization_state WHERE id = 1 FOR UPDATE`;
    }
    if (!await readPartnerDispatchAccountingViewCapability(tx, input.actorId)) {
      throw new DispatchDocumentAuthorizationError('Current Accounting dispatch view authority is required.');
    }
    const allocationRevision: Prisma.LogisticsAllocationRevisionWhereInput = {
      OR: [{ sourceKind: 'SALES_CONTRACT' }, { sourceKind: 'PARTNER_CASE', partnerCaseId: { in: allowedPartnerCases } }],
    };
    const [physical, manual] = await Promise.all([
      tx.guardPhysicalExit.findMany({
        where: { allocationRevision, OR: input.before && beforeCursor('occurredAt', 'GUARD_PHYSICAL_EXIT', input.before) },
        select: physicalSelect, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: pageSize + 1,
      }),
      tx.manualOutageExit.findMany({
        where: { status: 'REGISTERED', allocationRevision,
          OR: input.before && beforeCursor('actualOccurredAt', 'MANUAL_OUTAGE_EXIT', input.before) },
        select: outageSelect, orderBy: [{ actualOccurredAt: 'desc' }, { id: 'desc' }], take: pageSize + 1,
      }),
    ]);
    const departures: Departure[] = [
      ...physical.map(exit => ({ ...exit, kind: 'GUARD_PHYSICAL_EXIT' as const })),
      ...manual.map(exit => ({ ...exit, kind: 'MANUAL_OUTAGE_EXIT' as const, occurredAt: exit.actualOccurredAt })),
    ];
    departures.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || descending(a.id, b.id) || descending(a.kind, b.kind));
    const manageCodes = !partnerProfile && await readPartnerDispatchAccountingCapability(tx, input.actorId);
    const rows = departures.slice(0, pageSize).map(exit => {
      const { sourceKind, partnerCaseId } = exit.allocationRevision;
      return projectDeparture(exit, manageCodes &&
        (sourceKind === 'SALES_CONTRACT' || Boolean(partnerCaseId && writablePartnerCases.has(partnerCaseId))));
    });
    const last = rows.at(-1);
    const nextCursor = last && departures.length > pageSize
      ? Buffer.from(JSON.stringify({ occurredAt: last.occurredAt, exitId: last.exitId, exitKind: last.exitKind })).toString('base64url')
      : null;
    return { rows, nextCursor };
  });
}
