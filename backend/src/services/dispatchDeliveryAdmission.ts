import { actualDepartureAllocation, actualDispatchDepartures } from './dispatchActualDeparture';
import { canAccessGuardReceipt, type DepartureAllocation } from './partnerSales/fulfillment/guardReceiptScope';
import type { PartnerLoadingActor } from './partnerSales/fulfillment/loadingAuthority';
import type { Prisma } from '@prisma/client';

type DeliveryDriver = {
  driverSource: string;
  internalDriverId: string | null;
  externalDriverId: string | null;
};

export function deliveryDriverKey(turn: DeliveryDriver) {
  if (turn.driverSource === 'INTERNAL' && turn.internalDriverId) return `INTERNAL:${turn.internalDriverId}`;
  if (turn.driverSource === 'EXTERNAL' && turn.externalDriverId) return `EXTERNAL:${turn.externalDriverId}`;
  return null;
}

type BlockingExit = { allocationRevision: DepartureAllocation; exitId: string; source: 'PHYSICAL' | 'MANUAL_OUTAGE'; occurredAt: Date };

export class DriverDeliveryAdmissionError extends Error {
  constructor(public readonly blockingExits: BlockingExit[]) {
    super('این راننده خروج تعیین‌تکلیف‌نشده دارد.');
  }
}

// Receipt creation and reopening write this same row through a database trigger.
// A serializable admission with an older snapshot must retry after a competing write.
export async function fenceDeliveryAdmission(tx: Prisma.TransactionClient, driverKey: string) {
  await tx.dispatchDeliveryAdmissionFence.upsert({
    where: { driverKey }, create: { driverKey }, update: { revision: { increment: 1 } },
  });
}

const blockingReceipt = { status: 'PENDING', admissionOverrideAt: null } as const;

export async function readDriverDeliveryBlocks(
  db: Prisma.TransactionClient,
  drivers: { internal: string[]; external: string[] },
) {
  const turns = await db.guardDriverQueueTurn.findMany({
    where: {
      AND: [
        { OR: [
          { driverSource: 'INTERNAL', internalDriverId: { in: drivers.internal } },
          { driverSource: 'EXTERNAL', externalDriverId: { in: drivers.external } },
        ] },
        { OR: [
          { physicalExit: { some: { deliveryReceipt: blockingReceipt } } },
          { manualOutageExit: { some: { status: 'REGISTERED', deliveryReceipt: blockingReceipt } } },
        ] },
      ],
    },
    select: {
      driverSource: true, internalDriverId: true, externalDriverId: true,
      physicalExit: { select: { id: true, occurredAt: true, allocationRevision: actualDepartureAllocation, deliveryReceipt: { select: { status: true, admissionOverrideAt: true } } } },
      manualOutageExit: { select: { id: true, actualOccurredAt: true, status: true, allocationRevision: actualDepartureAllocation, deliveryReceipt: { select: { status: true, admissionOverrideAt: true } } } },
    },
  });
  const result = new Map<string, BlockingExit[]>();
  for (const turn of turns) {
    const key = deliveryDriverKey(turn)!;
    const departures = result.get(key) ?? [];
    for (const { id, source, occurredAt, allocationRevision, deliveryReceipt } of actualDispatchDepartures(turn)) {
      if (deliveryReceipt?.status === 'PENDING' && deliveryReceipt.admissionOverrideAt === null) {
        departures.push({ exitId: id, source, occurredAt, allocationRevision });
      }
    }
    result.set(key, departures);
  }
  for (const departures of result.values()) {
    departures.sort((first, second) => first.occurredAt.getTime() - second.occurredAt.getTime() || first.exitId.localeCompare(second.exitId));
  }
  return result;
}

export async function visibleDriverDeliveryBlocks(tx: Prisma.TransactionClient, actor: PartnerLoadingActor | undefined,
  exits: BlockingExit[], caseAccess = new Map<string, boolean>()) {
  const visible: Omit<BlockingExit, 'allocationRevision'>[] = [];
  for (const { allocationRevision, ...exit } of exits) {
    const key = `${allocationRevision.sourceKind}:${allocationRevision.partnerCaseId ?? ''}`;
    if (!caseAccess.has(key)) {
      caseAccess.set(key, actor ? await canAccessGuardReceipt(tx, actor, allocationRevision, 'GUARD_READ')
        : allocationRevision.sourceKind === 'SALES_CONTRACT' && allocationRevision.partnerCaseId === null);
    }
    if (caseAccess.get(key)) visible.push(exit);
  }
  return visible;
}
