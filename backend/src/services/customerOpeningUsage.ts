import type { Prisma } from '@prisma/client';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';

export const usageKind = 'OPENING_USAGE_CONFIRMED';
type Review = { id: string; evidence: Prisma.JsonValue };
type Confirmation = { result: Prisma.JsonValue };

export function pendingOpeningSources(review: Review | undefined, confirmations: Confirmation[]) {
  const held = new Map<string, string>();
  if (!review) return held;
  const evidence = review.evidence as { pendingUsage?: { lineKey: string; sourceIds: string[] }[] };
  for (const row of evidence.pendingUsage ?? []) {
    if (confirmations.some(command => {
      const result = command.result as { reviewId: string; lineKey: string };
      return result.reviewId === review.id && result.lineKey === row.lineKey;
    })) continue;
    for (const id of row.sourceIds) held.set(id, row.lineKey);
  }
  return held;
}

export async function requireVerifiedOpeningSource(tx: Prisma.TransactionClient, profileId: string, id: string) {
  const review = await tx.accountingCustomerOpeningReview.findUnique({ where: { profileId } });
  if (!review || !pendingOpeningSources(review, []).has(id)) return;
  const confirmed = await tx.accountingCustomerCommand.findMany({ where: { profileId, kind: usageKind }, select: { result: true } });
  if (pendingOpeningSources(review, confirmed).has(id))
    throw new AccountingCustomerTreasuryError('OPENING_USAGE_UNKNOWN', 'مصرف قبلی این منبع هنوز در افتتاحیه تأیید نشده است.', 409);
}
