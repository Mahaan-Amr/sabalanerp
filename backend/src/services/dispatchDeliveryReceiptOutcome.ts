import type { PrismaClient } from '@prisma/client';
import { appendQueueEvent, GuardQueueConflictError } from './guardDriverQueue';
import { hasManagerialLoadingAuthority } from './managerialLoadingAuthority';

export class DeliveryReceiptOutcomeError extends Error {
  constructor(public readonly status: 403 | 404, message: string) { super(message); }
}

const turnSelect = { id: true, status: true, driverSource: true } as const;

export async function changeDeliveryReceiptReturn(database: PrismaClient, input: {
  receiptId: string; outcomeVersion: number; actorId: string; action: 'return' | 'reopen';
}) {
  const reopening = input.action === 'reopen';
  const from = reopening ? 'RETURNED' : 'PENDING';
  const status = reopening ? 'PENDING' : 'RETURNED';
  return database.$transaction(async tx => {
    if (reopening) {
      const [actor] = await tx.$queryRaw<{ role: string; isActive: boolean }[]>`
        SELECT role, "isActive" FROM users WHERE id = ${input.actorId} FOR SHARE
      `;
      if (!actor?.isActive || !hasManagerialLoadingAuthority(actor.role)) {
        throw new DeliveryReceiptOutcomeError(403, 'اصلاح برگشت بار در اختیار مدیر یا ادمین است.');
      }
    }

    const receipt = await tx.dispatchDeliveryReceipt.findUnique({
      where: { id: input.receiptId },
      select: {
        physicalExit: { select: { id: true, queueTurn: { select: turnSelect }, allocationRevision: { select: { loadingId: true } } } },
        manualOutageExit: { select: { id: true, status: true, queueTurn: { select: turnSelect }, allocationRevision: { select: { loadingId: true } } } },
      },
    });
    const outage = receipt?.manualOutageExit;
    const departure = receipt?.physicalExit ?? (outage?.status === 'REGISTERED' ? outage : null);
    const turn = departure?.queueTurn;
    if (!departure || !turn || (turn.driverSource !== 'INTERNAL' && turn.driverSource !== 'EXTERNAL')) {
      throw new DeliveryReceiptOutcomeError(404, 'رسید خروج یافت نشد.');
    }

    // Both code verification and outcome changes use the same receipt row and version.
    const changed = await tx.dispatchDeliveryReceipt.updateMany({
      where: { id: input.receiptId, status: from, outcomeVersion: input.outcomeVersion },
      data: { status, outcomeVersion: { increment: 1 } },
    });
    if (changed.count !== 1) {
      throw new GuardQueueConflictError('نتیجهٔ این خروج تغییر کرده است. سوابق تردد را دوباره بررسی کنید.');
    }

    const outcomeVersion = input.outcomeVersion + 1;
    await appendQueueEvent(tx, {
      turnId: turn.id, actorId: input.actorId, fromStatus: turn.status, toStatus: turn.status,
      eventType: reopening ? 'DELIVERY_RECEIPT_REOPENED' : 'DELIVERY_RECEIPT_RETURNED',
      payload: {
        loadingId: departure.allocationRevision.loadingId, exitId: departure.id,
        source: receipt?.physicalExit ? 'PHYSICAL' : 'MANUAL_OUTAGE', receiptId: input.receiptId,
        previousOutcome: from, outcome: status, outcomeVersion,
      },
    });
    return { receiptId: input.receiptId, status, outcomeVersion };
  });
}
