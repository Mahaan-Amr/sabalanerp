import type { AccountingPaymentStatus, Prisma } from '@prisma/client';
import { CommitmentDecimal } from '../sellerCommitments/money';

export type DatedCollectionMovement = {occurredAt: Date; amount: Prisma.Decimal; kind: string};
const zero = () => new CommitmentDecimal(0);

export function verifiedCollectionMovements(payment: AccountingPaymentStatus) {
  const metadata = payment.metadata as {collectionMovements?: unknown} | null;
  const cheque = payment.method === 'CHECK';
  if (!cheque && !['CASH', 'BANK_TRANSFER', 'CARD'].includes(payment.method)) {
    return payment.status === 'EXPECTED' ? [] : null;
  }
  if (payment.status === 'DISPUTED') return null;
  const movements = metadata?.collectionMovements;
  if (!Array.isArray(movements)) {
    const pending = payment.status === 'EXPECTED' || (cheque && ['PENDING_HANDOVER', 'RECEIVED', 'DEPOSITED'].includes(payment.checkStatus ?? ''));
    return pending ? [] : null;
  }
  let all = zero();
  const dated: DatedCollectionMovement[] = [];
  let previousInstant = -Infinity;
  for (const movement of movements) {
    const occurred = typeof movement?.effectiveAt === 'string' ? Date.parse(movement.effectiveAt) : NaN;
    const positive = movement?.kind === (cheque ? 'CHECK_CLEARED' : 'RECEIVED');
    const negative = movement?.kind === 'REVERSED' || (cheque && ['CHECK_BOUNCED','CHECK_RETURNED'].includes(movement?.kind));
    if (!Number.isFinite(occurred) || occurred < previousInstant || (!positive && !negative) ||
      (movement.confidence !== undefined && movement.confidence !== 'authoritative') ||
      typeof movement.amount !== 'string' || !/^-?\d+(?:\.\d{1,2})?$/.test(movement.amount)) return null;
    const amount = new CommitmentDecimal(movement.amount);
    if (positive ? !amount.gt(0) : !amount.lt(0)) return null;
    all = all.plus(amount);
    if (all.isNegative() || all.gt(payment.amount)) return null;
    dated.push({occurredAt: new Date(occurred), amount, kind: movement.kind});
    previousInstant = occurred;
  }
  const currentlyCollected = cheque ? payment.checkStatus === 'CLEARED' : ['RECEIVED','RECONCILED'].includes(payment.status);
  if (currentlyCollected ? !all.eq(payment.amount) : !all.isZero()) return null;
  return dated;
}
