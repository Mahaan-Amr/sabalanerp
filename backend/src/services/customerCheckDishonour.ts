import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';
import { advanceShares } from './customerAdvanceRelease';

type Movement = {
  id: string; kind?: string; contractId: string; originId: string | null; invoiceId: string | null;
  deltaRials: bigint; reservedDeltaRials: bigint;
};
type Reduction = { contractId: string; originId: string; invoiceId: string | null; amountRials: bigint };

function invalid(): never {
  throw new AccountingCustomerTreasuryError('CHECK_HISTORY_INVALID', 'گردش پیش‌دریافت چک نیاز به بررسی دارد.', 409);
}

/** Rows are ordered chronologically. Never touch another cheque on the same contract. */
export function chequeDishonourPlan(rows: Movement[], remainingCredit: bigint, unpaid: bigint) {
  const shares = advanceShares(rows);
  const free = remainingCredit - shares.reduce((sum, share) => sum + share.remaining, 0n);
  if (free < 0n || remainingCredit < 0n || unpaid < 0n) invalid();
  const unused = unpaid < remainingCredit ? unpaid : remainingCredit;
  const reductions: Reduction[] = [];
  let required = unused > free ? unused - free : 0n;
  function reduce(origin: Movement, invoiceId: string | null, available: bigint) {
    if (available < 0n) invalid();
    const amountRials = required < available ? required : available;
    if (amountRials) reductions.push({ originId: origin.id, contractId: origin.contractId, invoiceId, amountRials });
    required -= amountRials;
  }
  for (const { origin, remaining, reserved } of shares) {
    if (reserved < 0n) invalid();
    reduce(origin, null, remaining - reserved);
  }
  for (const { origin, reserved } of shares) {
    if (!required) break;
    const invoices = new Map<string, bigint>();
    for (const row of rows) {
      if (row.originId !== origin.id || !row.reservedDeltaRials) continue;
      if (!row.invoiceId) invalid();
      invoices.set(row.invoiceId, (invoices.get(row.invoiceId) ?? 0n) + row.reservedDeltaRials);
    }
    let total = 0n;
    for (const [invoiceId, available] of invoices) {
      reduce(origin, invoiceId, available);
      total += available;
    }
    if (total !== reserved) invalid();
  }
  if (required) invalid();
  return { unused, overdue: unpaid - unused, reductions };
}
