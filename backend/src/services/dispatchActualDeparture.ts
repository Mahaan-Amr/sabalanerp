import type { Prisma } from '@prisma/client';

export function actualDispatchDepartures<P extends { occurredAt: Date }, M extends { status: string; actualOccurredAt: Date }>(
  exits: { physicalExit: P | P[] | null; manualOutageExit: M | M[] | null },
) {
  const { physicalExit, manualOutageExit } = exits;
  return [
    ...[physicalExit ?? []].flat().map(exit => ({ ...exit, source: 'PHYSICAL' as const })),
    ...[manualOutageExit ?? []].flat().filter(exit => exit.status === 'REGISTERED')
      .map(exit => ({ ...exit, source: 'MANUAL_OUTAGE' as const, occurredAt: exit.actualOccurredAt })),
  ];
}

export const actualDepartureAllocation = { select: { loadingId: true, sourceKind: true, partnerCaseId: true } } as const;

const departureScope = {
  id: true,
  allocationRevision: actualDepartureAllocation,
  queueTurn: { select: { id: true, status: true, driverSource: true } },
} as const;

export async function readReceiptDeparture(tx: Prisma.TransactionClient, receiptId: string) {
  const receipt = await tx.dispatchDeliveryReceipt.findUnique({
    where: { id: receiptId },
    select: {
      physicalExit: { select: { ...departureScope, occurredAt: true } },
      manualOutageExit: { select: { ...departureScope, actualOccurredAt: true, status: true } },
    },
  });
  const exit = receipt && actualDispatchDepartures(receipt)[0];
  return exit && (exit.queueTurn.driverSource === 'INTERNAL' || exit.queueTurn.driverSource === 'EXTERNAL') ? exit : null;
}
