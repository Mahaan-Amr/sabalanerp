import { CommitmentDecimal } from './sellerCommitments/money';
import type { Prisma } from '@prisma/client';

export async function designatedSourceRials(tx: Prisma.TransactionClient, source: { receiptId: string } | { creditItemId: string }) {
  const sums = await tx.accountingCustomerAdvanceMovement.aggregate({ where: source, _sum: { deltaRials: true } });
  return BigInt(sums._sum.deltaRials?.toString() ?? '0');
}

export function advanceBalance(rows: { deltaRials: bigint; reservedDeltaRials: bigint }[], remaining: bigint) {
  const designatedRials = rows.reduce((sum, row) => sum + row.deltaRials, 0n);
  const reservedRials = rows.reduce((sum, row) => sum + row.reservedDeltaRials, 0n);
  return { designatedRials, reservedRials, freeRials: remaining - designatedRials };
}

export function recordPendingProduct(pending: Map<string,string[]>, contractId:string, product:string|undefined,
  unit:string, quantities:{contracted:string;physicallyDispatched:string}) {
  const count = new CommitmentDecimal(quantities.contracted).minus(quantities.physicallyDispatched);
  if (!count.gt(0)) return;
  const labels:Record<string,string> = { meter:'متر', m:'متر', squareMeter:'متر مربع', m2:'متر مربع', 'm²':'متر مربع',
    ton:'تن', count:'عدد', piece:'عدد', kg:'کیلوگرم', kilogram:'کیلوگرم' };
  const quantity = count.toFixed().replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]).replace('.', '٫');
  const rows = pending.get(contractId) ?? [];
  rows.push([product || 'کالای قرارداد', quantity, labels[unit] ?? (/^[آ-ی ]+$/.test(unit) ? unit : '')].join(' '));
  pending.set(contractId,rows);
}

/** Prorate the contract discount by line gross as in dispatchCommercialPricing.
 * Keep exact shipment precision through the sum, round once to whole rials. */
export function awaitingExitValue(payable: bigint, lines: { gross: string; contracted: string; approvedGrossContracted?: string | null; dispatched: string }[]) {
  let total = new CommitmentDecimal(0);
  let outstanding = new CommitmentDecimal(0);
  for (const line of lines) {
    const gross = new CommitmentDecimal(line.gross);
    const contracted = new CommitmentDecimal(line.contracted);
    // A final return retires units without repricing the units still due.
    const pricedQuantity = new CommitmentDecimal(line.approvedGrossContracted ?? line.contracted);
    const remaining = contracted.minus(line.dispatched);
    total = total.plus(gross);
    if (remaining.gt(0) && pricedQuantity.gt(0)) outstanding = outstanding.plus(gross.mul(remaining).div(pricedQuantity));
  }
  return total.gt(0) ? BigInt(outstanding.mul(payable.toString()).div(total).toFixed(0)) : payable;
}
