import type { PrismaClient } from '@prisma/client';
import { appendQueueEvent, GuardQueueConflictError, GuardQueueValidationError } from './guardDriverQueue';
import { hasManagerialLoadingAuthority } from './managerialLoadingAuthority';
import { randomUUID } from 'node:crypto';
import { dispatchDeliveryReceiptsEffectiveAt, isDispatchDeliveryReceiptEligible } from './dispatchDeliveryReceipts';
import { readReceiptDeparture } from './dispatchActualDeparture';
import { canAccessGuardReceipt } from './partnerSales/fulfillment/guardReceiptScope';
import { readPartnerSnapshot } from './partnerSales/authorization/readSnapshot';

export class DeliveryReceiptOutcomeError extends Error {
  constructor(public readonly status: 403 | 404, message: string) { super(message); }
}

export async function changeGuardDeliveryReceipt(database: PrismaClient, input: {
  receiptId: string; outcomeVersion: number; actorId: string; action: 'return' | 'reopen' | 'override-admission' | 'confirm-paper' | 'cancel-paper';
  reason?: unknown; managerAccess?: boolean;
}) {
  const reopening = input.action === 'reopen';
  const overriding = input.action === 'override-admission';
  const confirming = input.action === 'confirm-paper';
  const cancelling = input.action === 'cancel-paper';
  const managerial = reopening || overriding || cancelling || (confirming && input.managerAccess);
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (cancelling && (!reason || reason.length > 500)) {
    throw new GuardQueueValidationError('دلیل لغو را در ۱ تا ۵۰۰ نویسه وارد کنید.');
  }
  const from = cancelling ? 'CONFIRMED' : reopening ? 'RETURNED' : 'PENDING';
  const status = confirming ? 'CONFIRMED' : cancelling || reopening ? 'PENDING' : 'RETURNED';
  return readPartnerSnapshot(database, async tx => {
    const departure = await readReceiptDeparture(tx, input.receiptId);
    if (!departure || !await canAccessGuardReceipt(tx, {
      actorId: input.actorId, correlationId: randomUUID(), reason: 'ثبت نتیجه یا رفع قفل رسید تحویل',
    }, departure.allocationRevision, managerial ? 'MANAGER_GUARD_WRITE' : 'GUARD_RECEIPT_WRITE')) return null;
    const turn = departure.queueTurn;
    if (confirming && !isDispatchDeliveryReceiptEligible(turn.driverSource, departure.occurredAt,
      await dispatchDeliveryReceiptsEffectiveAt(tx))) return null;
    if (managerial) {
      const [actor] = await tx.$queryRaw<{ role: string; isActive: boolean }[]>`
        SELECT role, "isActive" FROM users WHERE id = ${input.actorId} FOR SHARE
      `;
      if (!actor?.isActive || !hasManagerialLoadingAuthority(actor.role)) {
        throw new DeliveryReceiptOutcomeError(403, cancelling || confirming
          ? 'این عملیات به اختیار مدیریتی نیاز دارد.' : overriding
          ? 'رفع قفل پذیرش در اختیار مدیر یا ادمین است.'
          : 'اصلاح برگشت بار در اختیار مدیر یا ادمین است.');
      }
    }
    const evidence = {
      loadingId: departure.allocationRevision.loadingId, exitId: departure.id,
      source: departure.source, receiptId: input.receiptId,
      ...(departure.allocationRevision.partnerCaseId && { receiptCaseId: departure.allocationRevision.partnerCaseId }),
    };
    if (overriding) {
      const admissionOverrideAt = new Date();
      const changed = await tx.dispatchDeliveryReceipt.updateMany({
        where: { id: input.receiptId, status: 'PENDING', outcomeVersion: input.outcomeVersion, admissionOverrideAt: null },
        data: { admissionOverrideAt, admissionOverrideBy: input.actorId },
      });
      if (changed.count !== 1) {
        throw new GuardQueueConflictError('مانع پذیرش این خروج تغییر کرده است. سوابق تردد را دوباره بررسی کنید.');
      }
      await appendQueueEvent(tx, {
        turnId: turn.id, actorId: input.actorId, fromStatus: turn.status, toStatus: turn.status,
        eventType: 'DELIVERY_RECEIPT_ADMISSION_OVERRIDDEN',
        payload: { ...evidence, outcomeVersion: input.outcomeVersion, admissionOverrideAt },
      });
      return { receiptId: input.receiptId, status: 'PENDING', outcomeVersion: input.outcomeVersion, admissionOverrideAt };
    }

    // Both code verification and outcome changes use the same receipt row and version.
    const changed = await tx.dispatchDeliveryReceipt.updateMany({
      where: { id: input.receiptId, status: from, outcomeVersion: input.outcomeVersion,
        ...(cancelling && { paperConfirmed: true, historicalConfirmationCutoff: null }) },
      data: { status, outcomeVersion: { increment: 1 },
        ...(confirming && { paperConfirmed: true, confirmedAt: new Date(), confirmedBy: input.actorId }),
        ...(cancelling && { paperConfirmed: false, confirmedAt: null, confirmedBy: null }) },
    });
    if (changed.count !== 1) {
      throw new GuardQueueConflictError('نتیجهٔ این خروج تغییر کرده است. سوابق تردد را دوباره بررسی کنید.');
    }

    const outcomeVersion = input.outcomeVersion + 1;
    if (cancelling) {
      // Only carry forward the generation valid immediately before paper confirmation.
      // Keep the original secret, expiry, send history and attempt limits.
      const { deliveryGeneration } = await tx.dispatchDeliveryReceipt.findUniqueOrThrow({
        where: { id: input.receiptId }, select: { deliveryGeneration: true },
      });
      await tx.dispatchDeliveryCodeDelivery.updateMany({
        where: { receiptId: input.receiptId, generation: deliveryGeneration, outcomeVersion: input.outcomeVersion - 1,
          codeDigest: { not: null }, expiresAt: { gt: new Date() } },
        data: { outcomeVersion },
      });
    }
    await appendQueueEvent(tx, {
      turnId: turn.id, actorId: input.actorId, fromStatus: turn.status, toStatus: turn.status,
      reason: cancelling ? reason : null,
      eventType: confirming ? 'DELIVERY_PAPER_CONFIRMED' : cancelling ? 'DELIVERY_PAPER_CANCELLED' :
        reopening ? 'DELIVERY_RECEIPT_REOPENED' : 'DELIVERY_RECEIPT_RETURNED',
      payload: {
        ...evidence, previousOutcome: from, outcome: status, outcomeVersion,
      },
    });
    return { receiptId: input.receiptId, status, outcomeVersion };
  }).then(result => {
    if (!result) throw new DeliveryReceiptOutcomeError(404, 'رسید خروج یافت نشد.');
    return result;
  });
}
