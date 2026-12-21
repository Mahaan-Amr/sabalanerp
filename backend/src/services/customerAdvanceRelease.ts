import { amountInToman } from './sellerCommitments/money';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';
import { requireAllocationReservationWithin } from './accountingCustomerAllocationFence';

type Movement = { id: string; originId: string | null; deltaRials: bigint; reservedDeltaRials: bigint; kind?: string };

export function advanceShares<T extends Movement>(rows: T[]) {
  const shares = new Map<string, { origin: T; remaining: bigint; reserved: bigint }>();
  for (const origin of rows) {
    if (origin.deltaRials > 0n && (!origin.originId || origin.kind === 'TRANSFER_IN')) {
      shares.set(origin.id, { origin, remaining: origin.deltaRials, reserved: 0n });
    }
  }
  for (const row of rows) {
    if (shares.has(row.id)) continue;
    const share = shares.get(row.originId ?? '');
    if (!share) throw new AccountingCustomerTreasuryError('ADVANCE_HISTORY', 'گردش پیش‌دریافت نیاز به تطبیق دارد.', 409);
    share.remaining += row.deltaRials;
    share.reserved += row.reservedDeltaRials;
  }
  return [...shares.values()];
}

export function advanceReleasePlan<T extends Movement>(rows: T[], retain: bigint) {
  const shares = advanceShares(rows);
  let excess = shares.reduce((sum, share) => sum + share.remaining, 0n) - retain;
  const releases: { origin: T; amount: bigint }[] = [];
  for (const { origin, remaining, reserved } of shares) {
    const available = remaining - reserved;
    if (available < 0n || reserved < 0n) throw new Error('INVALID_ADVANCE_BALANCE');
    const amount = available < excess ? available : excess;
    if (amount > 0n) releases.push({ origin, amount });
    if (amount > 0n) excess -= amount;
  }
  if (excess > 0n) throw new AccountingCustomerTreasuryError('ADVANCE_RESERVED',
    'ابتدا رزرو فاکتور خروج را تعدیل یا لغو کنید.', 409);
  return releases;
}

// Called inside the commercial mutation after locking the contract row.
export async function releaseContractAdvanceWithin(tx: Prisma.TransactionClient, input: {
  contractId: string; actorId: string;
} & ({ kind: 'REDUCTION'; retainRials: bigint } | { kind: 'CANCELLATION' | 'CLOSURE' })) {
  const where = { contractId: input.contractId };
  const profiles = await tx.accountingCustomerAdvanceMovement.findMany({ where, distinct: ['profileId'],
    select: { profileId: true }, orderBy: { profileId: 'asc' } });
  for (const { profileId } of profiles) {
    await requireAllocationReservationWithin(tx, profileId);
    const rows = await tx.accountingCustomerAdvanceMovement.findMany({ where: { ...where, profileId },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
    const plan = advanceReleasePlan(rows.map(row => ({ ...row, deltaRials: BigInt(row.deltaRials.toFixed()),
      reservedDeltaRials: BigInt(row.reservedDeltaRials.toFixed()) })), input.kind === 'REDUCTION' ? input.retainRials : 0n);
    const commandKey = randomUUID();
    const occurredAt = new Date();
    for (const { origin, amount } of plan) {
      await tx.accountingCustomerAdvanceMovement.create({ data: {
        ...where, profileId, commandKey, occurredAt, actorId: input.actorId, kind: 'RELEASE', originId: origin.id,
        receiptId: origin.receiptId, creditItemId: origin.creditItemId, deltaRials: (-amount).toString(),
        reason: { REDUCTION: 'کاهش مبلغ قرارداد', CANCELLATION: 'لغو قرارداد', CLOSURE: 'پایان قطعی قرارداد' }[input.kind],
      } });
    }
  }
}

type Value = { totalAmount: Prisma.Decimal | string | null; currency: string };
export async function releaseOnReduction(tx: Prisma.TransactionClient, contractId: string, actorId: string,
  previous: Value, next: Value) {
  const prior = amountInToman(previous.totalAmount ?? '0', previous.currency);
  const updated = amountInToman(next.totalAmount ?? '0', next.currency);
  if (!prior || !updated || !updated.lt(prior)) return;
  await releaseContractAdvanceWithin(tx, { contractId, actorId, kind: 'REDUCTION',
    retainRials: BigInt(updated.mul(10).toFixed(0)) });
}
