import type { GuardDriverSource, Prisma, PrismaClient } from '@prisma/client';
import {
  dispatchDeliveryReceiptsEffectiveAt, enqueueDispatchDeliveryCode, isDispatchDeliveryReceiptEligible,
  normalizeDispatchDeliveryPhone,
} from './dispatchDeliveryReceipts';
import { readPartnerDispatchAccountingCapability, readPartnerDispatchAccountingViewCapability } from './partnerSales/accounting/capabilities';
import { createAuditedPartnerAuthorization } from './partnerSales/authorization/audited';
import { readPartnerSnapshot } from './partnerSales/authorization/readSnapshot';

export class DispatchDeliveryRecoveryError extends Error {
  constructor(public readonly status: 400 | 404 | 409, message: string) { super(message); }
}

export function isDispatchDeliveryRecoveryAvailable(driverSource: GuardDriverSource, occurredAt: Date) {
  const effectiveAt = dispatchDeliveryReceiptsEffectiveAt();
  return Boolean(effectiveAt && new Date() >= effectiveAt && isDispatchDeliveryReceiptEligible(driverSource, occurredAt));
}

const departureScope = {
  allocationRevision: { select: { sourceKind: true, partnerCaseId: true } },
  queueTurn: { select: { driverSource: true } },
} as const;

export async function assertDeliveryRecoveryReceipt(tx: Prisma.TransactionClient, receiptId: string) {
  const receipt = await tx.dispatchDeliveryReceipt.findUnique({
    where: { id: receiptId },
    select: {
      physicalExit: { select: { ...departureScope, occurredAt: true } },
      manualOutageExit: { select: { ...departureScope, actualOccurredAt: true, status: true } },
    },
  });
  const outage = receipt?.manualOutageExit;
  const exit = receipt?.physicalExit ??
    (outage?.status === 'REGISTERED' ? { ...outage, occurredAt: outage.actualOccurredAt } : null);
  if (!exit || !isDispatchDeliveryRecoveryAvailable(exit.queueTurn.driverSource, exit.occurredAt)) {
    throw new DispatchDeliveryRecoveryError(404, 'رسید خروج یافت نشد.');
  }
  return exit.allocationRevision;
}

async function resendCode(tx: Prisma.TransactionClient, input: { receiptId: string; actorId: string; phoneNumber?: string }) {
  // Capture the before value under the same row lock as generation issuance.
  await tx.$queryRaw`SELECT id FROM dispatch_delivery_receipts WHERE id = ${input.receiptId} FOR UPDATE`;
  const receipt = await tx.dispatchDeliveryReceipt.findUniqueOrThrow({ where: { id: input.receiptId } });
  if (receipt.status !== 'PENDING') {
    throw new DispatchDeliveryRecoveryError(409, 'نتیجهٔ این خروج ثبت شده است.');
  }
  const phoneNumber = input.phoneNumber ?? receipt.confirmationPhone;
  if (!phoneNumber) throw new DispatchDeliveryRecoveryError(409, 'شمارهٔ خریدار باید در حسابداری ثبت شود.');
  const now = new Date();
  const result = await enqueueDispatchDeliveryCode(tx, { receiptId: receipt.id, now, phoneNumber });
  await tx.dispatchDeliveryCodeRecovery.create({
    data: {
      receiptId: receipt.id, generation: result.generation, actorId: input.actorId,
      action: input.phoneNumber === undefined ? 'RESEND' : 'CORRECT_PHONE',
      previousPhone: receipt.confirmationPhone, phoneNumber, createdAt: now,
    },
  });
  return result;
}

export function resendGuardDeliveryCode(db: PrismaClient, input: { receiptId: string; actorId: string }) {
  return db.$transaction(async tx => {
    await assertDeliveryRecoveryReceipt(tx, input.receiptId);
    return resendCode(tx, { receiptId: input.receiptId, actorId: input.actorId });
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
        codeDeliveries: {
          orderBy: { generation: 'desc' }, take: 1,
          select: { status: true, expiresAt: true, generation: true, outcomeVersion: true },
        },
      },
    });
    const [delivery] = receipt.codeDeliveries;
    const recoveries = await tx.dispatchDeliveryCodeRecovery.findMany({
      where: { receiptId: input.receiptId }, orderBy: { generation: 'desc' }, take: 25,
      select: { action: true, actorId: true, previousPhone: true, phoneNumber: true, createdAt: true, generation: true },
    });
    return {
      status: receipt.status, confirmationPhone: receipt.confirmationPhone, recoveries,
      deliveryStatus: delivery?.generation === receipt.deliveryGeneration && delivery.outcomeVersion === receipt.outcomeVersion
        ? (delivery.expiresAt <= new Date() ? 'EXPIRED' : delivery.status) : null,
    };
  });
}
