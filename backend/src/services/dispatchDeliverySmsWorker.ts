import type { DispatchDeliveryCodeDelivery, PrismaClient } from '@prisma/client';
import { projectAccountingDispatchCandidateSummary } from './accountingDispatchCandidatePresentation';
import { startBackgroundJob } from './backgroundJobLifecycle';
import { dispatchDeliveryReceiptsEffectiveAt, prepareDispatchDeliveryCode } from './dispatchDeliveryReceipts';
import { assertSmsWorkerOwner, getRecoveryRuntimeState } from './recoveryRuntime';
import { MAX_SMS_ATTEMPTS, nextSmsRetryAt, smsSubmissionIsUnknown } from './smsSubmission';
import { smsActivation } from './smsTracking';
import smsService from './smsService';

const POLL_INTERVAL_MS = 15_000;
const STALE_SENDING_MS = 5 * 60_000;
const readyStatuses = { in: ['PENDING', 'RETRY'] as ('PENDING' | 'RETRY')[] };
type Send = typeof smsService.sendDispatchDeliveryReceipt;

const exitSelect = {
  snapshot: true,
  allocationRevision: { select: { loadingId: true, snapshot: true } },
} as const;

async function deliver(db: PrismaClient, row: DispatchDeliveryCodeDelivery, activation: Date, clock: () => Date, send: Send) {
  if (row.attemptCount >= MAX_SMS_ATTEMPTS || !(row.createdAt > activation)) return;
  const identity = { receiptId: row.receiptId, generation: row.generation };
  const message = await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM dispatch_delivery_receipts WHERE id = ${row.receiptId} FOR UPDATE`;
    const receipt = await tx.dispatchDeliveryReceipt.findUniqueOrThrow({
      where: { id: row.receiptId },
      include: { physicalExit: { select: { ...exitSelect, occurredAt: true } },
        manualOutageExit: { select: { ...exitSelect, actualOccurredAt: true } } },
    });
    // Pause queued messages while paper confirmation holds. A cancelled receipt
    // may already have rebound this generation since the worker fetched it.
    const departedAt = receipt.physicalExit?.occurredAt ?? receipt.manualOutageExit?.actualOccurredAt;
    if (receipt.paperConfirmed || !(receipt.createdAt > activation) || !departedAt || departedAt <= activation) return null;
    const now = clock();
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
    assertSmsWorkerOwner();
    // The original deadline also applies after invoice lookup and claim commit.
    const now = clock();
    if (row.expiresAt <= now) {
      await db.dispatchDeliveryCodeDelivery.updateMany({
        where, data: { status: 'NEEDS_ATTENTION', lastError: 'EXPIRED' },
      });
      return;
    }
    const reply = await send(message);
    if (reply.success) {
      await db.dispatchDeliveryCodeDelivery.updateMany({
        where, data: { status: 'SENT', sentAt: now, providerMessageId: reply.messageId ? String(reply.messageId) : null, lastError: null },
      });
      return;
    }
    const ambiguous = smsSubmissionIsUnknown(reply);
    const retryable = !ambiguous &&
      (reply.failureKind === 'NETWORK' || (reply.failureKind === 'HTTP' && reply.httpStatus === 429));
    const attempt = row.attemptCount + 1;
    const retryAt = retryable ? nextSmsRetryAt(clock(), attempt) : null;
    const retry = retryAt && retryAt < row.expiresAt;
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

export async function deliverPendingDispatchDeliverySms(db: PrismaClient, at?: Date, send: Send = message =>
  smsService.sendDispatchDeliveryReceipt(message)) {
  assertSmsWorkerOwner();
  const clock = () => at ?? new Date();
  const now = clock();
  const effectiveAt = await dispatchDeliveryReceiptsEffectiveAt(db, now);
  if (!effectiveAt || now < effectiveAt) return;
  await db.dispatchDeliveryCodeDelivery.updateMany({
    where: { status: 'SENDING', lastAttemptAt: { lte: new Date(now.getTime() - STALE_SENDING_MS) } },
    data: { status: 'UNKNOWN', lastError: 'DELIVERY_OUTCOME_UNKNOWN' },
  });
  await db.dispatchDeliveryCodeAttemptLimit.deleteMany({ where: { bucketStart: { lt: new Date(now.getTime() - 24 * 60 * 60_000) } } });
  const activation = await smsActivation(db);
  if (!activation) return;
  const ready = await db.dispatchDeliveryCodeDelivery.findMany({
    where: { status: readyStatuses, availableAt: { lte: now }, attemptCount: { lt: MAX_SMS_ATTEMPTS },
      createdAt: { gt: activation }, receipt: { paperConfirmed: false, createdAt: { gt: activation }, OR: [
        { physicalExit: { occurredAt: { gt: activation } } },
        { manualOutageExit: { actualOccurredAt: { gt: activation } } },
      ] } },
    orderBy: [{ availableAt: 'asc' }, { receiptId: 'asc' }, { generation: 'asc' }], take: 50,
  });
  for (const delivery of ready) {
    assertSmsWorkerOwner();
    try {
      await deliver(db, delivery, activation, clock, send);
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
