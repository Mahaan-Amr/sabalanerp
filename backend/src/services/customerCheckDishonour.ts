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

type ReturnCredit = { id: string; referenceInvoiceId: string | null; originalRials: bigint; offsetRials?: bigint; requireBacking?: boolean };
type CashSource = {
  checkId: string | null; collected: bigint;
  lines: Array<{ invoiceId?: string | null; obligationCheckId?: string | null; dated?: boolean; amountRials: bigint }>;
};

/** Allocate proved collections once, in settlement order. A replacement can itself
 * be a cheque. Only its collected share flows to the prior instrument. */
export function returnCreditBacking(credits: ReturnCredit[], sources: CashSource[]) {
  const funded = new Map<string, bigint>();
  const chequeInvoices = new Set<string>();
  const byCheck = new Map<string, CashSource>();
  const applied = new Map<CashSource, bigint>();
  for (const source of sources) {
    if (!source.checkId) continue;
    byCheck.set(source.checkId, source);
    for (const line of source.lines) if (line.invoiceId) chequeInvoices.add(line.invoiceId);
  }
  const queue = sources.map(source => ({ source, amount: source.collected }));
  for (const { source, amount } of queue) {
    let skip = applied.get(source) ?? 0n;
    let available = amount;
    for (const line of source.lines) {
      if (available <= 0n) break;
      if (skip >= line.amountRials) { skip -= line.amountRials; continue; }
      const room = line.amountRials - skip;
      const used = available < room ? available : room;
      skip = 0n;
      available -= used;
      if (line.dated === false) continue;
      if (line.invoiceId) funded.set(line.invoiceId, (funded.get(line.invoiceId) ?? 0n) + used);
      const prior = line.obligationCheckId && byCheck.get(line.obligationCheckId);
      if (prior) queue.push({ source: prior, amount: used });
    }
    applied.set(source, (applied.get(source) ?? 0n) + amount - available);
  }
  const caps = new Map<string, bigint>();
  for (const credit of credits) {
    const invoice = credit.referenceInvoiceId;
    if (!credit.requireBacking && (!invoice || !chequeInvoices.has(invoice))) continue;
    const offset = credit.offsetRials ?? 0n;
    if (!invoice) { caps.set(credit.id, offset); continue; }
    const available = funded.get(invoice) ?? 0n;
    const residual = credit.originalRials - offset;
    const cap = available < residual ? available : residual;
    caps.set(credit.id, cap + offset);
    funded.set(invoice, available - cap);
  }
  return caps;
}
