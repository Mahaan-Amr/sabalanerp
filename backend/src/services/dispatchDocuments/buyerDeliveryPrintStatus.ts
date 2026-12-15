import type { Prisma } from '@prisma/client';
import type { BuyerDeliveryPrintStatus } from '../../documents/dispatch/dispatchPrintLayout';

export async function readBuyerDeliveryPrintStatus(
  tx: Prisma.TransactionClient,
  waybillIds: readonly string[],
): Promise<BuyerDeliveryPrintStatus> {
  const ids = [...new Set(waybillIds)];
  if (!ids.length) return { confirmed: 0, total: 0 };
  const confirmed = await tx.accountingDispatchWaybill.count({
    where: {
      id: { in: ids },
      OR: [
        { physicalExit: { deliveryReceipt: { status: 'CONFIRMED' } } },
        { manualOutageExit: { status: 'REGISTERED', deliveryReceipt: { status: 'CONFIRMED' } } },
      ],
    },
  });
  return { confirmed, total: ids.length };
}
