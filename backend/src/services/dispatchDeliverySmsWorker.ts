import type { DispatchDeliveryCodeDelivery, PrismaClient } from '@prisma/client';
import { projectAccountingDispatchCandidateSummary } from './accountingDispatchCandidatePresentation';
import { startBackgroundJob } from './backgroundJobLifecycle';
import { dispatchDeliveryReceiptsEffectiveAt, prepareDispatchDeliveryCode } from './dispatchDeliveryReceipts';
import { getRecoveryRuntimeState } from './recoveryRuntime';
import smsService from './smsService';

const POLL_INTERVAL_MS = 15_000;
const STALE_SENDING_MS = 5 * 60_000;
const MAX_ATTEMPTS = 3;
const readyStatuses = { in: ['PENDING', 'RETRY'] as ('PENDING' | 'RETRY')[] };
type Send = typeof smsService.sendDispatchDeliveryReceipt;

const exitSelect = {
  snapshot: true,
  allocationRevision: { select: { loadingId: true, snapshot: true } },
} as const;

async function deliver(db: PrismaClient, row: DispatchDeliveryCodeDelivery, now: Date, send: Send) {
  const identity = { receiptId: row.receiptId, generation: row.generation };
  const message = await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM dispatch_delivery_receipts WHERE id = ${row.receiptId} FOR UPDATE`;
    const receipt = await tx.dispatchDeliveryReceipt.findUniqueOrThrow({
      where: { id: row.receiptId },
      include: { physicalExit: { select: exitSelect }, manualOutageExit: { select: exitSelect } },
    });
    // Pause queued messages while paper confirmation holds. A cancelled receipt
    // may already have rebound this generation since the worker fetched it.
    if (receipt.paperConfirmed) return null;
    const stillCurrent = receipt.status === 'PENDING' && receipt.outcomeVersion === row.outcomeVersion &&
      receipt.deliveryGeneration === row.generation;
    const code = prepareDispatchDeliveryCode(row);
    const phoneNumber = row.phoneNumber;
    if (!stillCurrent || row.expiresAt <= now || !code || !phoneNumber) {
      await tx.dispatchDeliveryCodeDelivery.updateMany({
        where: { ...identity, outcomeVersion: row.outcomeVersion, status: readyStatuses },
        data: { status: 'NEEDS_ATTENTION', lastError: !stillCurrent ? 'SUPERSEDED' : row.expiresAt <= now ? 'EXPIRED' : 'CODE_UNAVAILABLE' },
      });
      return null;
    }
    const exit = receipt.physicalExit ?? receipt.manualOutageExit;
    if (!exit) throw new Error('Missing delivery exit');
    const summary = projectAccountingDispatchCandidateSummary(exit.allocationRevision.snapshot);
    const snapshot = exit.snapshot;
    const invoiceId = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
      ? snapshot.salesInvoiceId : null;
    // Keep retries tied to the invoice at exit, even after a replacement or split.
    const invoice = typeof invoiceId === 'string' ? await tx.salesDispatchInvoice.findFirst({
      where: { id: invoiceId, loadingId: exit.allocationRevision.loadingId },
      select: { number: true },
    }) : null;
    const claim = await tx.dispatchDeliveryCodeDelivery.updateMany({
      where: { ...identity, status: readyStatuses, availableAt: { lte: now }, attemptCount: row.attemptCount },
      data: { status: 'SENDING', lastAttemptAt: now, attemptCount: { increment: 1 } },
    });
    if (!claim.count) return null;
    return {
      phoneNumber, code, expiresAt: row.expiresAt, reference: receipt.physicalExitId ?? receipt.manualOutageExitId!,
      driverName: summary.driverName, vehiclePlate: summary.plate,
      projectName: summary.projectName, invoiceNumber: invoice?.number.toString() ?? null,
    };
  });
  if (!message) return;

  const where = { ...identity, status: 'SENDING' as const, attemptCount: row.attemptCount + 1 };
  try {
    const reply = await send(message);
    if (reply.success) {
      await db.dispatchDeliveryCodeDelivery.updateMany({
        where, data: { status: 'SENT', sentAt: now, providerMessageId: reply.messageId ? String(reply.messageId) : null, lastError: null },
      });
      return;
    }
    const ambiguous = /timeout|socket hang up/i.test(reply.error ?? '') ||
      (reply.failureKind === 'NETWORK' && ['ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET']
        .includes(String(reply.errorCode ?? '').toUpperCase()));
    const retryable = !ambiguous &&
      (reply.failureKind === 'NETWORK' || (reply.failureKind === 'HTTP' && (reply.httpStatus === 429 || Number(reply.httpStatus) >= 500)));
    const attempt = row.attemptCount + 1;
    const retryAt = new Date(now.getTime() + attempt * 60_000);
    const retry = retryable && attempt < MAX_ATTEMPTS && retryAt < row.expiresAt;
    await db.dispatchDeliveryCodeDelivery.updateMany({
      where, data: {
        status: ambiguous ? 'UNKNOWN' : retry ? 'RETRY' : 'NEEDS_ATTENTION',
        lastError: ambiguous ? 'DELIVERY_OUTCOME_UNKNOWN' : 'PROVIDER_REJECTED',
        ...(retry ? { availableAt: retryAt } : {}),
      },
    });
  } catch {
    // A thrown error may follow submission. Suppress automatic redelivery.
    await db.dispatchDeliveryCodeDelivery.updateMany({ where, data: { status: 'UNKNOWN', lastError: 'DELIVERY_OUTCOME_UNKNOWN' } });
  }
}

export async function deliverPendingDispatchDeliverySms(db: PrismaClient, now = new Date(), send: Send = message =>
  smsService.sendDispatchDeliveryReceipt(message)) {
  const effectiveAt = await dispatchDeliveryReceiptsEffectiveAt(db, now);
  if (!effectiveAt || now < effectiveAt) return;
  await db.dispatchDeliveryCodeDelivery.updateMany({
    where: { status: 'SENDING', lastAttemptAt: { lte: new Date(now.getTime() - STALE_SENDING_MS) } },
    data: { status: 'UNKNOWN', lastError: 'DELIVERY_OUTCOME_UNKNOWN' },
  });
  await db.dispatchDeliveryCodeAttemptLimit.deleteMany({ where: { bucketStart: { lt: new Date(now.getTime() - 24 * 60 * 60_000) } } });
  const ready = await db.dispatchDeliveryCodeDelivery.findMany({
    where: { status: readyStatuses, availableAt: { lte: now }, receipt: { paperConfirmed: false } },
    orderBy: [{ availableAt: 'asc' }, { receiptId: 'asc' }, { generation: 'asc' }], take: 50,
  });
  for (const delivery of ready) {
    try {
      await deliver(db, delivery, now, send);
    } catch (error) {
      // Query exceptions can include receipt data in their text.
      console.error('Dispatch delivery SMS attempt failed', { errorName: error instanceof Error ? error.name : 'Unknown' });
    }
  }
}

export function startDispatchDeliverySmsDelivery(database: PrismaClient) {
  const run = () => getRecoveryRuntimeState().mode === 'NORMAL'
    ? deliverPendingDispatchDeliverySms(database).catch(error =>
      console.error('Dispatch delivery SMS worker failed', { errorName: error instanceof Error ? error.name : 'Unknown' }))
    : Promise.resolve();
  return startBackgroundJob({ name: 'startDispatchDeliverySmsDelivery', intervalMs: POLL_INTERVAL_MS, run });
}
