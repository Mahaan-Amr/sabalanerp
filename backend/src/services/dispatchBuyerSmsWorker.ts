import { smsActivation } from './smsTracking';
import { startBackgroundJob } from './backgroundJobLifecycle';
import { DispatchBuyerSmsStatus, GuardDriverSource, PrismaClient } from '@prisma/client';
import smsService from './smsService';
import { PhysicalGateExitService } from './physicalGateExit';
import { MAX_SMS_ATTEMPTS, smsSubmissionIsUnknown } from './smsSubmission';
import { assertSmsWorkerOwner, getRecoveryRuntimeState } from './recoveryRuntime';
import { sendBuyerInvoiceConfirmation } from './salesDispatchInvoice/buyerConfirmation';
import { dispatchDeliveryReceiptsAreActive } from './dispatchDeliveryReceipts';
import { MANAGER_RECORDED_PAST_EXIT_SOURCE } from './shipmentQuantityProjection';

const POLL_INTERVAL_MS = 15_000;
const STALE_SENDING_MS = 5 * 60_000;

export const deliverPendingDispatchBuyerSms = async (prisma: PrismaClient, now = new Date()) => {
  assertSmsWorkerOwner();
  let recoveredUnknown = 0;
  const stale = await prisma.dispatchBuyerSmsIntent.findMany({ where: { status: DispatchBuyerSmsStatus.SENDING,
    lastAttemptAt: { lte: new Date(now.getTime() - STALE_SENDING_MS) } }, take: 50 });
  for (const intent of stale) {
    recoveredUnknown += await prisma.$transaction(async (tx) => {
      const changed = await tx.dispatchBuyerSmsIntent.updateMany({ where: { id: intent.id, attemptCount: intent.attemptCount, lastAttemptAt: intent.lastAttemptAt, status: DispatchBuyerSmsStatus.SENDING }, data: {
        status: DispatchBuyerSmsStatus.UNKNOWN, unknownAt: now, lastError: 'Worker stopped after provider request; delivery outcome is unknown.',
      } });
      if (changed.count && intent.sessionId) await tx.dispatchConfirmationAlert.create({ data: { sessionId: intent.sessionId,
        alertType: 'BUYER_EXIT_SMS_UNKNOWN', payload: { physicalExitId: intent.physicalExitId, manualOutageExitId: intent.manualOutageExitId,
          smsIntentId: intent.id, dispatchNumber: intent.dispatchNumber, status: 'UNKNOWN', detail: 'Recovered stale SENDING intent' } } });
      else if (changed.count) await tx.dispatchEvidenceException.create({ data: { exceptionType: 'BUYER_EXIT_SMS_UNKNOWN',
        aggregateType: intent.manualOutageExitId ? 'MANUAL_OUTAGE_EXIT' : 'DISPATCH_BUYER_SMS',
        aggregateId: intent.manualOutageExitId || intent.id, createdBy: 'SYSTEM', detail: {
          smsIntentId: intent.id, dispatchNumber: intent.dispatchNumber, status: 'UNKNOWN', detail: 'Recovered stale SENDING intent',
        } } });
      return changed.count;
    });
  }
  const activation = await smsActivation(prisma);
  if (!activation) return { recoveredUnknown, attempted: 0, outcomes: [] };
  const buyerLinksRetired = await dispatchDeliveryReceiptsAreActive(prisma, now);
  const exemptTurn = { driverSource: { in: [GuardDriverSource.PERSONAL_PICKUP, GuardDriverSource.CUSTOMER_PICKUP] } };
  const ready = await prisma.dispatchBuyerSmsIntent.findMany({ where: { status: { in: [DispatchBuyerSmsStatus.PENDING, DispatchBuyerSmsStatus.RETRY] },
    createdAt: { gt: activation }, availableAt: { lte: now }, unknownAt: null, attemptCount: { lt: MAX_SMS_ATTEMPTS },
    ...(buyerLinksRetired ? { invoiceConfirmation: null } : {}),
    AND: { OR: [
      { physicalExit: { occurredAt: { gt: activation }, ...(buyerLinksRetired ? { queueTurn: exemptTurn } : {}) } },
      { manualOutageExit: { actualOccurredAt: { gt: activation }, ...(buyerLinksRetired ? { queueTurn: exemptTurn } : {}) } },
    ] },
    OR: [{ phoneNumber: { not: null } },
      { invoiceConfirmation: { is: { codeExpiresAt: { gt: now }, decidedAt: null, invoice: { voidedAt: null } } } }] }, orderBy: [{ availableAt: 'asc' }, { createdAt: 'asc' }], take: 50 });
  const service = new PhysicalGateExitService(prisma, { now: () => now, sendBuyerSms: async (message) => {
    const confirmation = await prisma.salesInvoiceBuyerConfirmation.findUnique({
      where: { initialSmsIntentId: message.intentId },
      include: { invoice: { select: { number: true, voidedAt: true,
        partnerCustomerInvoice: { select: { number: true } } } },
        initialSmsIntent: { select: { physicalExit: { select: { method: true } } } } },
    });
    if (!buyerLinksRetired && await dispatchDeliveryReceiptsAreActive(prisma)) {
      return { outcome: 'FAILED', retryable: true, detail: 'Dispatch delivery workflow changed before provider submission.' };
    }
    const historical = confirmation?.initialSmsIntent.physicalExit?.method === MANAGER_RECORDED_PAST_EXIT_SOURCE;
    if (historical && (confirmation.decidedAt || confirmation.codeExpiresAt <= now)) {
      return { outcome: 'FAILED', retryable: false, detail: 'The buyer confirmation is no longer active.' };
    }
    assertSmsWorkerOwner();
    const result = confirmation && (!confirmation.invoice.voidedAt || historical) && !confirmation.decidedAt && confirmation.codeExpiresAt > now
      ? await sendBuyerInvoiceConfirmation(confirmation,
        (confirmation.invoice.partnerCustomerInvoice?.number ?? confirmation.invoice.number).toString(), prisma)
      : await smsService.sendDispatchExitNotice(message);
    if (result.success) return { outcome: 'SENT', providerMessageId: String(result.messageId || `sandbox:${message.idempotencyKey}`) };
    const detail = result.error || 'SMS.ir rejected the dispatch exit notice.';
    if (smsSubmissionIsUnknown(result)) return { outcome: 'UNKNOWN', detail };
    const retryable = result.failureKind === 'NETWORK'
      || (result.failureKind === 'HTTP' && result.httpStatus === 429);
    return { outcome: 'FAILED', retryable, detail };
  } });
  const outcomes: Awaited<ReturnType<PhysicalGateExitService['deliverBuyerSms']>>[] = [];
  for (const intent of ready) {
    try { outcomes.push(await service.deliverBuyerSms(intent.id)); }
    catch (error) { console.error('Dispatch buyer SMS delivery failed:', error); }
  }
  return { recoveredUnknown, attempted: ready.length, outcomes };
};

export const startDispatchBuyerSmsDelivery = (prisma: PrismaClient) => {
  const run = () => getRecoveryRuntimeState().mode === 'NORMAL'
    ? deliverPendingDispatchBuyerSms(prisma).catch((error) => console.error('Dispatch buyer SMS worker failed:', error))
    : Promise.resolve();
  return startBackgroundJob({ name: 'startDispatchBuyerSmsDelivery', intervalMs: POLL_INTERVAL_MS, run });
};
