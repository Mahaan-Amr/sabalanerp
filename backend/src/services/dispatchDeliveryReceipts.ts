import { createHmac, randomUUID } from 'node:crypto';
import type { GuardDriverSource, Prisma, PrismaClient } from '@prisma/client';
import { readPartnerSnapshot } from './partnerSales/authorization/readSnapshot';

const CODE_LIFETIME_MS = 24 * 60 * 60_000;
const LIMIT_WINDOW_MS = 5 * 60_000;
const MAX_PUBLIC_ATTEMPTS = 80;
const MAX_PUBLIC_ATTEMPTS_PER_ADDRESS = 8;
const MAX_GUARD_ATTEMPTS_PER_EXIT = 8;
const addressLimit = Symbol('delivery receipt address limit');

export class DispatchDeliveryReceiptConflictError extends Error {}

function configuredDeliveryReceiptCutoff() {
  const value = process.env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT;
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const instant = new Date(value);
  return Number.isNaN(instant.getTime()) ? null : instant;
}

async function readDeliveryReceiptActivation(db: Prisma.TransactionClient, at: Date) {
  const where = { id: 1 };
  const existing = await db.dispatchDeliveryReceiptActivation.findUnique({ where });
  if (existing) return { effectiveAt: existing.effectiveAt, active: true };
  const configured = configuredDeliveryReceiptCutoff();
  if (!configured || at < configured) return { effectiveAt: configured, active: false };

  // Commit one cutoff for all processes. A changed environment can only affect
  // a planned activation, before any observer reaches its configured instant.
  await db.dispatchDeliveryReceiptActivation.createMany({ data: [{ ...where, effectiveAt: configured }], skipDuplicates: true });
  const activated = await db.dispatchDeliveryReceiptActivation.findUniqueOrThrow({ where });
  return { effectiveAt: activated.effectiveAt, active: true };
}

export async function dispatchDeliveryReceiptsEffectiveAt(db: Prisma.TransactionClient, at = new Date()) {
  return (await readDeliveryReceiptActivation(db, at)).effectiveAt;
}

export async function dispatchDeliveryReceiptsAreActive(db: Prisma.TransactionClient, at = new Date()) {
  return (await readDeliveryReceiptActivation(db, at)).active;
}

export function isDispatchDeliveryReceiptExempt(driverSource: GuardDriverSource) {
  return driverSource === 'PERSONAL_PICKUP' || driverSource === 'CUSTOMER_PICKUP';
}

export function isDispatchDeliveryReceiptEligible(driverSource: GuardDriverSource, actualOccurredAt: Date, effectiveAt: Date | null) {
  return (driverSource === 'INTERNAL' || driverSource === 'EXTERNAL') && effectiveAt !== null && actualOccurredAt >= effectiveAt;
}

const fingerprint = (secret: string, purpose: string, value: string) => createHmac('sha256', secret)
  .update(`dispatch-delivery-receipts:${purpose}:${value}`).digest();

function normalizeDigits(value: string) {
  return value
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 1776))
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 1632));
}

export function normalizeDispatchDeliveryPhone(value: string | null) {
  if (!value) return null;
  const digits = normalizeDigits(value).replace(/[\s()-]/g, '').replace(/^(?:\+98|0098|98)(?=9\d{9}$)/, '0');
  return /^09\d{9}$/.test(digits) ? digits : null;
}

function codeFromSeed(secret: string, seed: string, length: 6 | 8 = 6) {
  const value = fingerprint(secret, 'code', seed).readBigUInt64BE() % (10n ** BigInt(length));
  return value.toString().padStart(length, '0');
}

export function prepareDispatchDeliveryCode(row: { codeDigest: string | null; codeSeed: string | null }) {
  const secret = process.env.JWT_SECRET;
  if (!secret || !row.codeDigest || !row.codeSeed) return null;
  const currentCode = codeFromSeed(secret, row.codeSeed);
  if (fingerprint(secret, 'lookup', currentCode).toString('hex') === row.codeDigest) return currentCode;

  // Preserve already queued eight-digit codes through their original expiration.
  const legacyCode = codeFromSeed(secret, row.codeSeed, 8);
  return fingerprint(secret, 'lookup', legacyCode).toString('hex') === row.codeDigest ? legacyCode : null;
}

export async function enqueueDispatchDeliveryCode(tx: Prisma.TransactionClient, input: {
  receiptId: string;
  now: Date;
  phoneNumber?: string | null;
}) {
  await tx.$queryRaw`SELECT id FROM dispatch_delivery_receipts WHERE id = ${input.receiptId} FOR UPDATE`;
  const receipt = await tx.dispatchDeliveryReceipt.findUnique({ where: { id: input.receiptId } });
  if (!receipt || receipt.status !== 'PENDING') {
    throw new DispatchDeliveryReceiptConflictError('Only a pending delivery receipt can receive a new code.');
  }
  const phoneNumber = input.phoneNumber === undefined ? receipt.confirmationPhone : normalizeDispatchDeliveryPhone(input.phoneNumber);
  const secret = process.env.JWT_SECRET;
  const generation = receipt.deliveryGeneration + 1;
  const canIssue = Boolean(phoneNumber && secret);
  const status = canIssue ? 'PENDING' : 'NEEDS_ATTENTION';
  const base = {
    receiptId: receipt.id, generation, outcomeVersion: receipt.outcomeVersion, phoneNumber, status,
    expiresAt: new Date(input.now.getTime() + CODE_LIFETIME_MS), availableAt: input.now, createdAt: input.now,
  } as const;

  // Skipping a conflicting digest avoids aborting the exit transaction. Reservations
  // are retained, so an old SMS cannot ever match a newly issued code.
  let reserved = false;
  if (phoneNumber && secret) {
    for (let attempt = 0; attempt < 8 && !reserved; attempt++) {
      const codeSeed = randomUUID();
      const codeDigest = fingerprint(secret, 'lookup', codeFromSeed(secret, codeSeed)).toString('hex');
      reserved = (await tx.dispatchDeliveryCodeDelivery.createMany({
        data: [{ ...base, codeSeed, codeDigest }], skipDuplicates: true,
      })).count === 1;
    }
  }
  if (!reserved) {
    await tx.dispatchDeliveryCodeDelivery.create({
      data: { ...base, status: 'NEEDS_ATTENTION', lastError: !phoneNumber ? 'MISSING_PHONE' :
        !secret ? 'MISSING_CODE_KEY' : 'CODE_RESERVATION_EXHAUSTED' },
    });
  }
  await tx.dispatchDeliveryReceipt.update({
    where: { id: receipt.id }, data: { deliveryGeneration: generation, confirmationPhone: phoneNumber },
  });
  return { generation, status: reserved ? 'PENDING' as const : 'NEEDS_ATTENTION' as const };
}

type ReceiptExit = { physicalExitId: string; manualOutageExitId?: never } | {
  physicalExitId?: never; manualOutageExitId: string;
};

export async function createDispatchDeliveryReceipt(tx: Prisma.TransactionClient, input: ReceiptExit & {
  confirmationPhone: string | null;
  now: Date;
  sendCode: boolean;
}) {
  const receipt = await tx.dispatchDeliveryReceipt.create({
    data: {
      physicalExitId: input.physicalExitId, manualOutageExitId: input.manualOutageExitId,
      confirmationPhone: normalizeDispatchDeliveryPhone(input.confirmationPhone), createdAt: input.now,
    },
  });
  return {
    id: receipt.id,
    sms: input.sendCode ? await enqueueDispatchDeliveryCode(tx, { receiptId: receipt.id, now: input.now }) : null,
  };
}

async function consumeAttempt(tx: Prisma.TransactionClient, key: string, now: Date, limit: number) {
  const bucketStart = new Date(Math.floor(now.getTime() / LIMIT_WINDOW_MS) * LIMIT_WINDOW_MS);
  return (await tx.$executeRaw`
    INSERT INTO dispatch_delivery_code_attempt_limits ("key", "bucketStart", attempts)
    VALUES (${key}, ${bucketStart}, 1)
    ON CONFLICT ("key") DO UPDATE SET
      "bucketStart" = EXCLUDED."bucketStart",
      attempts = CASE WHEN dispatch_delivery_code_attempt_limits."bucketStart" < EXCLUDED."bucketStart"
        THEN 1 ELSE dispatch_delivery_code_attempt_limits.attempts + 1 END
    WHERE dispatch_delivery_code_attempt_limits."bucketStart" < EXCLUDED."bucketStart"
      OR (dispatch_delivery_code_attempt_limits."bucketStart" = EXCLUDED."bucketStart"
        AND dispatch_delivery_code_attempt_limits.attempts < ${limit})
  `) === 1;
}

type DeliveryCodeVerification = {
  code: unknown;
  now?: Date;
} & ({
  receiptId: string;
  actorId: string;
  authorizeGuard: (tx: Prisma.TransactionClient) => Promise<boolean>;
  ip?: never;
} | {
  receiptId?: never;
  actorId?: never;
  authorizeGuard?: never;
  ip?: string;
});

export async function verifyDispatchDeliveryCode(db: PrismaClient, input: DeliveryCodeVerification) {
  const now = input.now ?? new Date();
  const effectiveAt = await dispatchDeliveryReceiptsEffectiveAt(db, now);
  const secret = process.env.JWT_SECRET;
  if (!secret || !effectiveAt || now < effectiveAt || (input.receiptId && !input.actorId)) return false;
  const code = typeof input.code === 'string' && input.code.length <= 8 ? normalizeDigits(input.code) : '';
  const confirm = async (tx: Prisma.TransactionClient) => {
    if (input.authorizeGuard && !await input.authorizeGuard(tx)) return null;
    if (input.receiptId) {
      const scope = fingerprint(secret, 'guard-attempt', input.receiptId).toString('hex');
      if (!await consumeAttempt(tx, scope, now, MAX_GUARD_ATTEMPTS_PER_EXIT)) return false;
    } else {
      const scope = fingerprint(secret, 'public-address', input.ip ?? '').toString('hex');
      if (!await consumeAttempt(tx, 'public', now, MAX_PUBLIC_ATTEMPTS)) return false;
      // Roll back the global charge for a blocked address so one address
      // cannot exhaust the shared budget by repeating denied requests.
      if (!await consumeAttempt(tx, scope, now, MAX_PUBLIC_ATTEMPTS_PER_ADDRESS)) throw addressLimit;
    }
    if (!/^\d{6}(?:\d{2})?$/.test(code)) return false;
    const delivery = await tx.dispatchDeliveryCodeDelivery.findUnique({
      where: { codeDigest: fingerprint(secret, 'lookup', code).toString('hex') },
      select: { receiptId: true, generation: true, outcomeVersion: true, expiresAt: true },
    });
    if (!delivery || delivery.expiresAt <= now || (input.receiptId && delivery.receiptId !== input.receiptId)) return false;
    // The generation and outcome version are checked on the same row write that
    // competes with new-code issuance, full return, and reopening.
    return (await tx.dispatchDeliveryReceipt.updateMany({
      where: {
        id: delivery.receiptId, status: 'PENDING', outcomeVersion: delivery.outcomeVersion,
        deliveryGeneration: delivery.generation,
      },
      data: {
        status: 'CONFIRMED', outcomeVersion: { increment: 1 }, confirmedAt: now,
        confirmedBy: input.receiptId ? input.actorId : null,
      },
    })).count === 1;
  };
  return (input.authorizeGuard ? readPartnerSnapshot(db, confirm) : db.$transaction(confirm)).catch((error: unknown) => {
    if (error === addressLimit) return false;
    throw error;
  });
}
