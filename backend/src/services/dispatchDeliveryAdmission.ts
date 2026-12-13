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

type BlockingExit = { exitId: string; source: 'PHYSICAL' | 'MANUAL_OUTAGE'; occurredAt: Date };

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
          { physicalExit: { deliveryReceipt: blockingReceipt } },
          { manualOutageExit: { status: 'REGISTERED', deliveryReceipt: blockingReceipt } },
        ] },
      ],
    },
    select: {
      driverSource: true, internalDriverId: true, externalDriverId: true,
      physicalExit: { select: { id: true, occurredAt: true, deliveryReceipt: { select: { status: true, admissionOverrideAt: true } } } },
      manualOutageExit: { select: { id: true, actualOccurredAt: true, status: true, deliveryReceipt: { select: { status: true, admissionOverrideAt: true } } } },
    },
  });
  const result = new Map<string, BlockingExit[]>();
  for (const turn of turns) {
    const key = deliveryDriverKey(turn)!;
    const departures = result.get(key) ?? [];
    const { physicalExit, manualOutageExit } = turn;
    if (physicalExit?.deliveryReceipt?.status === 'PENDING' && physicalExit.deliveryReceipt.admissionOverrideAt === null) {
      departures.push({ exitId: physicalExit.id, source: 'PHYSICAL', occurredAt: physicalExit.occurredAt });
    }
    if (manualOutageExit?.status === 'REGISTERED' && manualOutageExit.deliveryReceipt?.status === 'PENDING' &&
        manualOutageExit.deliveryReceipt.admissionOverrideAt === null) {
      departures.push({ exitId: manualOutageExit.id, source: 'MANUAL_OUTAGE', occurredAt: manualOutageExit.actualOccurredAt });
    }
    result.set(key, departures);
  }
  for (const departures of result.values()) {
    departures.sort((first, second) => first.occurredAt.getTime() - second.occurredAt.getTime() || first.exitId.localeCompare(second.exitId));
  }
  return result;
}
