import type { GuardDriverQueueEvent, Prisma, PrismaClient } from '@prisma/client';
import { readPartnerSnapshot } from '../authorization/readSnapshot';
import { authorizePartnerLoading, type PartnerLoadingActor } from './loadingAuthority';

const summarizeGuardQueueEvent = ({ id, eventType, fromStatus, toStatus, recordedAt }: GuardDriverQueueEvent) =>
  ({ id, eventType, fromStatus, toStatus, recordedAt });

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

const eventLoadingId = (event: GuardDriverQueueEvent) => {
  const payload = object(event.payload);
  return typeof payload?.loadingId === 'string' ? payload.loadingId : null;
};

type GuardLoadingInvoiceNumbers = { salesInvoiceNumber?: string; sepidarInvoiceNumbers?: string[] };

export async function readGuardLoadingInvoiceNumbers(database: PrismaClient, actor: PartnerLoadingActor,
  // History also needs scope for departures with a waybill but no current invoice.
  loadingIds: readonly string[], revisionIds: readonly string[] = []) {
  const visible = new Map<string, GuardLoadingInvoiceNumbers>();
  if (!loadingIds.length) return visible;

  return readPartnerSnapshot(database, async tx => {
    const loadings = await tx.logisticsLoading.findMany({
      where: { id: { in: [...new Set(loadingIds)] }, OR: [
        { salesDispatchInvoices: { some: { voidedAt: null } } },
        { sepidarInvoices: { some: {} } },
        ...(revisionIds.length ? [{ canonicalAllocationRevisions: { some: { id: { in: [...revisionIds] } } } }] : []),
      ] },
      select: { id: true, sourceKind: true, partnerCaseId: true,
        salesDispatchInvoices: { where: { voidedAt: null }, select: { number: true, queueTurnId: true } },
        sepidarInvoices: { select: { number: true }, orderBy: { number: 'asc' } } },
      orderBy: [{ partnerCaseId: 'asc' }, { id: 'asc' }],
    });
    const caseAccess = new Map<string, boolean>();
    for (const loading of loadings) {
      if (loading.sourceKind === 'PARTNER_CASE') {
        const caseId = loading.partnerCaseId;
        if (!caseId) continue;
        if (!caseAccess.has(caseId)) {
          caseAccess.set(caseId, (await authorizePartnerLoading(tx, actor, caseId, 'GUARD_READ')).ok);
        }
        if (!caseAccess.get(caseId)) continue;
      }
      const salesInvoice = loading.salesDispatchInvoices.find(invoice => !invoice.queueTurnId);
      for (const invoice of loading.salesDispatchInvoices) {
        if (invoice.queueTurnId) visible.set(JSON.stringify([loading.id, invoice.queueTurnId]), {
          salesInvoiceNumber: invoice.number.toString(),
        });
      }
      visible.set(loading.id, {
        ...(salesInvoice && { salesInvoiceNumber: salesInvoice.number.toString() }),
        ...(loading.sepidarInvoices.length && { sepidarInvoiceNumbers: loading.sepidarInvoices.map(invoice => invoice.number) }),
      });
    }
    return visible;
  });
}

/** Current Case authority governs retained audit text, even after release
 * cleared the turn's live loading reference. */
export function readGuardQueueTurnEvidence(database: PrismaClient, actor: PartnerLoadingActor,
  where: Prisma.GuardDriverQueueTurnWhereUniqueInput, redacted: boolean) {
  return readPartnerSnapshot(database, async tx => {
    const turn = await tx.guardDriverQueueTurn.findUnique({
      where, select: { loadingId: true, events: { orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }] } },
    });
    if (!turn) return null;
    if (redacted) return turn.events.map(summarizeGuardQueueEvent);

    const loadingIds = [...new Set([turn.loadingId, ...turn.events.map(eventLoadingId)].filter((id): id is string => id !== null))];
    const loadings = loadingIds.length ? await tx.logisticsLoading.findMany({
      where: { id: { in: loadingIds }, sourceKind: 'PARTNER_CASE' }, select: { id: true, partnerCaseId: true },
    }) : [];
    const byLoading = new Map(loadings.map(row => [row.id, row.partnerCaseId]));
    const receiptCaseId = (event: GuardDriverQueueEvent) => {
      const value = object(event.payload)?.receiptCaseId;
      return typeof value === 'string' ? value : null;
    };
    const caseIds = [...loadings.map(row => row.partnerCaseId), ...turn.events.map(receiptCaseId)];
    const allowed = new Set<string>();
    for (const caseId of [...new Set(caseIds.filter((id): id is string => Boolean(id)))].sort()) {
      if ((await authorizePartnerLoading(tx, actor, caseId, 'GUARD_READ')).ok) allowed.add(caseId);
    }

    const privateEvent = (event: GuardDriverQueueEvent) => {
      const receiptOwner = receiptCaseId(event);
      if (receiptOwner && !allowed.has(receiptOwner)) return true;
      const source = object(object(event.payload)?.source);
      const loadingId = eventLoadingId(event);
      const caseId = loadingId ? byLoading.get(loadingId) : undefined;
      if (loadingId && byLoading.has(loadingId)) {
        return !caseId || !allowed.has(caseId) || (source && object(source.owner)?.caseId !== caseId);
      }
      // Incomplete or orphaned Partner provenance must remain private.
      return source?.sourceKind === 'PARTNER_CASE' || Boolean(source && 'owner' in source);
    };
    const currentCase = turn.loadingId ? byLoading.get(turn.loadingId) : undefined;
    const hideCurrent = Boolean(turn.loadingId && byLoading.has(turn.loadingId) && (!currentCase || !allowed.has(currentCase)));
    return hideCurrent || turn.events.some(privateEvent) ? turn.events.map(summarizeGuardQueueEvent) : turn.events;
  });
}
