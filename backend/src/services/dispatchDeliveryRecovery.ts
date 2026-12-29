import { smsActivation } from './smsTracking';
import { companyManagementAuthority } from './companyManagementAuthority';
import { appendQueueEvent } from './guardDriverQueue';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  dispatchDeliveryReceiptsEffectiveAt, enqueueDispatchDeliveryCode, isDispatchDeliveryReceiptEligible,
  normalizeDispatchDeliveryPhone, prepareDispatchDeliveryCode,
} from './dispatchDeliveryReceipts';
import { readPartnerDispatchAccountingCapability, readPartnerDispatchAccountingViewCapability } from './partnerSales/accounting/capabilities';
import { createAuditedPartnerAuthorization } from './partnerSales/authorization/audited';
import { readPartnerSnapshot } from './partnerSales/authorization/readSnapshot';
import { readReceiptDeparture } from './dispatchActualDeparture';
import { canAccessGuardReceipt } from './partnerSales/fulfillment/guardReceiptScope';
import { randomUUID } from 'node:crypto';

export class DispatchDeliveryRecoveryError extends Error {
  constructor(public readonly status: 400 | 404 | 409, message: string) { super(message); }
}

export async function assertDeliveryRecoveryReceipt(tx: Prisma.TransactionClient, receiptId: string) {
  const exit = await readReceiptDeparture(tx, receiptId);
  if (!exit || !isDispatchDeliveryReceiptEligible(exit.queueTurn.driverSource, exit.occurredAt, await dispatchDeliveryReceiptsEffectiveAt(tx))) {
    throw new DispatchDeliveryRecoveryError(404, 'رسید خروج یافت نشد.');
  }
  return exit.allocationRevision;
}

export async function canRecoverGuardReceipt(tx: Prisma.TransactionClient, receiptId: string, actorId: string) {
  const revision = await assertDeliveryRecoveryReceipt(tx, receiptId);
  return canAccessGuardReceipt(tx, {
    actorId, correlationId: randomUUID(), reason: 'پیگیری کد رسید تحویل خروج',
  }, revision, 'GUARD_RECEIPT_WRITE');
}

export async function deliveryCodeViewer(tx: Prisma.TransactionClient, actorId: string) {
  const actor = await tx.user.findFirst({
    where: { id: actorId, isActive: true, erasedAt: null }, select: { id: true, role: true },
  });
  return actor && companyManagementAuthority(tx, actor);
}

export function viewSentDeliveryCode(db: PrismaClient, receiptId: string, actorId: string) {
  return readPartnerSnapshot(db, async tx => {
    const authority = await deliveryCodeViewer(tx, actorId);
    if (!authority) return null;
    const departure = await readReceiptDeparture(tx, receiptId);
    if (!departure || !await canAccessGuardReceipt(tx, {
      actorId, correlationId: randomUUID(), reason: 'مشاهدهٔ کد ارسال‌شده به خریدار',
    }, departure.allocationRevision, 'GUARD_READ') || !isDispatchDeliveryReceiptEligible(
      departure.queueTurn.driverSource, departure.occurredAt, await dispatchDeliveryReceiptsEffectiveAt(tx),
    )) throw new DispatchDeliveryRecoveryError(404, 'رسید خروج یافت نشد.');

    await tx.$queryRaw`SELECT id FROM dispatch_delivery_receipts WHERE id = ${receiptId} FOR SHARE`;
    const receipt = await tx.dispatchDeliveryReceipt.findUniqueOrThrow({
      where: { id: receiptId }, select: { status: true, deliveryGeneration: true, outcomeVersion: true },
    });
    const delivery = receipt.status === 'PENDING' && await tx.dispatchDeliveryCodeDelivery.findUnique({
      where: { receiptId_generation: { receiptId, generation: receipt.deliveryGeneration } },
      select: { status: true, sentAt: true, expiresAt: true, outcomeVersion: true, codeSeed: true, codeDigest: true },
    });
    const code = delivery && delivery.status === 'SENT' && delivery.sentAt && delivery.expiresAt > new Date()
      && delivery.outcomeVersion === receipt.outcomeVersion && prepareDispatchDeliveryCode(delivery);
    if (!delivery || !code) throw new DispatchDeliveryRecoveryError(409, 'برای این خروج کد ارسال‌شده و معتبر وجود ندارد.');
    const { queueTurn } = departure;
    await appendQueueEvent(tx, {
      actorId, turnId: queueTurn.id, fromStatus: queueTurn.status, toStatus: queueTurn.status,
      eventType: 'DELIVERY_RECEIPT_CODE_VIEWED',
      payload: { receiptId, exitId: departure.id, loadingId: departure.allocationRevision.loadingId,
        generation: receipt.deliveryGeneration, authority },
    });
    return { code, expiresAt: delivery.expiresAt };
  });
}

async function resendCode(tx: Prisma.TransactionClient, input: { receiptId: string; actorId: string; phoneNumber?: string; expectedGeneration?: number; expectedOutcomeVersion?: number }) {
  // Capture the before value under the same row lock as generation issuance.
  await tx.$queryRaw`SELECT id FROM dispatch_delivery_receipts WHERE id = ${input.receiptId} FOR UPDATE`;
  const receipt = await tx.dispatchDeliveryReceipt.findUniqueOrThrow({
    where: { id: input.receiptId },
    include: { physicalExit: { select: { occurredAt: true } }, manualOutageExit: { select: { actualOccurredAt: true } } },
  });
  const activation = await smsActivation(tx);
  const departedAt = receipt.physicalExit?.occurredAt ?? receipt.manualOutageExit?.actualOccurredAt;
  if (!activation || receipt.createdAt <= activation || !departedAt || departedAt <= activation) {
    throw new DispatchDeliveryRecoveryError(409, 'ارسال مجدد پیامک برای این خروج فعال نیست.');
  }
  if (receipt.status !== 'PENDING') {
    throw new DispatchDeliveryRecoveryError(409, 'نتیجهٔ این خروج ثبت شده است.');
  }
  if (input.expectedGeneration !== undefined && (receipt.deliveryGeneration !== input.expectedGeneration ||
    receipt.outcomeVersion !== input.expectedOutcomeVersion)) {
    throw new DispatchDeliveryRecoveryError(409, 'اطلاعات رسید تغییر کرده است. پنجره را ببندید و شماره را دوباره بررسی کنید.');
  }
  const phoneNumber = input.phoneNumber ?? receipt.confirmationPhone;
  if (!phoneNumber) throw new DispatchDeliveryRecoveryError(409, 'شمارهٔ خریدار باید در حسابداری ثبت شود.');
  const now = new Date();
  const result = await enqueueDispatchDeliveryCode(tx, { receiptId: receipt.id, now, phoneNumber });
  await tx.dispatchDeliveryCodeRecovery.create({
    data: {
      receiptId: receipt.id, generation: result.generation, actorId: input.actorId,
      action: phoneNumber === receipt.confirmationPhone ? 'RESEND' : 'CORRECT_PHONE',
      previousPhone: receipt.confirmationPhone, phoneNumber, createdAt: now,
    },
  });
  return result;
}

export function guardDeliveryDestination(db: PrismaClient, receiptId: string, actorId: string) {
  return readPartnerSnapshot(db, async tx => {
    if (!await canRecoverGuardReceipt(tx, receiptId, actorId)) throw new DispatchDeliveryRecoveryError(404, 'رسید خروج یافت نشد.');
    const receipt = await tx.dispatchDeliveryReceipt.findUniqueOrThrow({
      where: { id: receiptId },
      select: { status: true, confirmationPhone: true, deliveryGeneration: true, outcomeVersion: true },
    });
    if (receipt.status !== 'PENDING') throw new DispatchDeliveryRecoveryError(409, 'نتیجهٔ این خروج ثبت شده است.');
    return receipt;
  });
}

export function resendGuardDeliveryCode(db: PrismaClient, input: {
  receiptId: string; actorId: string; phoneNumber?: unknown; expectedGeneration?: number; expectedOutcomeVersion?: number;
}) {
  return readPartnerSnapshot(db, async tx => {
    if (!await canRecoverGuardReceipt(tx, input.receiptId, input.actorId)) return null;
    if (input.phoneNumber === undefined) return resendCode(tx, { receiptId: input.receiptId, actorId: input.actorId });
    const phoneNumber = typeof input.phoneNumber === 'string' && input.phoneNumber.length <= 40
      ? normalizeDispatchDeliveryPhone(input.phoneNumber) : null;
    if (!phoneNumber || !Number.isSafeInteger(input.expectedGeneration) || !Number.isSafeInteger(input.expectedOutcomeVersion)) {
      throw new DispatchDeliveryRecoveryError(400, 'شمارهٔ همراه یا اطلاعات رسید معتبر نیست.');
    }
    return resendCode(tx, { ...input, phoneNumber });
  }).then(result => {
    if (!result) throw new DispatchDeliveryRecoveryError(404, 'رسید خروج یافت نشد.');
    return result;
  });
}

export function manageAccountingDeliveryCode(db: PrismaClient, input: {
  receiptId: string;
  actorId: string;
  correlationId: string;
} & ({ action: 'detail' | 'resend' } | { action: 'correct-phone'; phoneNumber: unknown })) {
  const phoneNumber = input.action === 'correct-phone' && typeof input.phoneNumber === 'string' && input.phoneNumber.length <= 40
    ? normalizeDispatchDeliveryPhone(input.phoneNumber) : null;
  if (input.action === 'correct-phone' && !phoneNumber) {
    throw new DispatchDeliveryRecoveryError(400, 'شمارهٔ همراه خریدار معتبر نیست.');
  }
  return readPartnerSnapshot(db, async tx => {
    const revision = await assertDeliveryRecoveryReceipt(tx, input.receiptId);
    if (revision.sourceKind === 'PARTNER_CASE') {
      if (!revision.partnerCaseId) return null;
      const authority = createAuditedPartnerAuthorization(tx, { actorId: input.actorId, purpose: 'ACCOUNTING', channel: 'API' },
        { correlationId: input.correlationId, reason: 'پیگیری کد رسید تحویل خروج' });
      if (!(await authority.authorize('ACCOUNTING_WRITE', { kind: 'CASE', id: revision.partnerCaseId })).ok) return null;
    } else {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${input.actorId} FOR UPDATE`;
      await tx.$queryRaw`SELECT revision FROM effective_authorization_state WHERE id = 1 FOR UPDATE`;
    }
    if (!await readPartnerDispatchAccountingCapability(tx, input.actorId) ||
      !await readPartnerDispatchAccountingViewCapability(tx, input.actorId)) return null;

    if (input.action !== 'detail') {
      return resendCode(tx, { receiptId: input.receiptId, actorId: input.actorId, phoneNumber: phoneNumber ?? undefined });
    }

    const receipt = await tx.dispatchDeliveryReceipt.findUniqueOrThrow({
      where: { id: input.receiptId },
      select: {
        status: true, confirmationPhone: true, deliveryGeneration: true, outcomeVersion: true,
        confirmedBy: true, confirmedAt: true, paperConfirmed: true, historicalConfirmationCutoff: true,
        codeDeliveries: {
          orderBy: { generation: 'desc' }, take: 1,
          select: { status: true, expiresAt: true, generation: true, outcomeVersion: true },
        },
      },
    });
    const confirmer = receipt.confirmedBy ? await tx.user.findUnique({
      where: { id: receipt.confirmedBy }, select: { firstName: true, lastName: true },
    }) : null;
    const [delivery] = receipt.codeDeliveries;
    const recoveries = await tx.dispatchDeliveryCodeRecovery.findMany({
      where: { receiptId: input.receiptId }, orderBy: { generation: 'desc' }, take: 25,
      select: { action: true, actorId: true, previousPhone: true, phoneNumber: true, createdAt: true, generation: true },
    });
    return {
      status: receipt.status, confirmationPhone: receipt.confirmationPhone, recoveries,
      confirmedAt: receipt.confirmedAt,
      confirmedByName: confirmer ? [confirmer.firstName, confirmer.lastName].join(' ').trim() : null,
      confirmationSource: receipt.status !== 'CONFIRMED' ? null : receipt.historicalConfirmationCutoff
        ? 'HISTORICAL_MANAGEMENT' : receipt.paperConfirmed ? 'PAPER' : 'SMS',
      deliveryStatus: delivery?.generation === receipt.deliveryGeneration && delivery.outcomeVersion === receipt.outcomeVersion
        ? (delivery.expiresAt <= new Date() ? 'EXPIRED' : delivery.status) : null,
    };
  });
}
