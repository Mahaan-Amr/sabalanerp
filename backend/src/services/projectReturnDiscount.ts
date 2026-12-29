import { hashAccountingEvidence } from './accountingLedgerFoundation';
import type { Prisma } from '@prisma/client';
import { StoneReturnAllocationError } from './stoneReturnAllocationRules';

function inconsistent(): never {
  throw new StoneReturnAllocationError(409, 'مبلغ فاکتور، تخفیف تسویه و مرجوعی‌های قبلی را تطبیق دهید.');
}

// Round the cumulative target once. Out-of-order cancellation can leave one
// rial already accounted for, so never issue a negative deduction.
export function returnDiscountShare({ basis, discount, gross, redelivery, returned, applied }: {
  basis: bigint; discount: bigint; gross: bigint; redelivery: bigint; returned: bigint; applied: bigint;
}) {
  if (basis <= 0n || discount < 0n || discount > basis || redelivery < 0n || redelivery > gross ||
      returned < 0n || applied < 0n || applied > discount) return inconsistent();
  const final = gross - redelivery;
  const cumulative = returned + final;
  const target = cumulative >= basis ? discount : (discount * cumulative + basis / 2n) / basis;
  const delta = target - applied;
  return delta <= 0n ? 0n : delta > final ? final : delta;
}

type Application = { caseId: string; finalRials: string; shareRials: string; voucherIds: string[] };
export type ReturnDiscount = Application & { basisRials: string; discountRials: string };

export function priceDiscountedReturn(basis: bigint, discounts: { id: string; amount: bigint }[], gross: bigint,
  redelivery: bigint, history: Application[], caseId: string): ReturnDiscount | undefined {
  if (gross === redelivery) return;
  const prior = history.filter(entry => entry.caseId !== caseId);
  const voucherIds = discounts.map(row => row.id);
  if (prior.some(entry => entry.voucherIds.length !== voucherIds.length || entry.voucherIds.some(id => !voucherIds.includes(id)))) return inconsistent();
  if (!discounts.length) return;
  const discount = discounts.reduce((sum, row) => sum + row.amount, 0n);
  const share = returnDiscountShare({
    basis, discount, gross, redelivery,
    returned: prior.reduce((sum, row) => sum + BigInt(row.finalRials), 0n),
    applied: prior.reduce((sum, row) => sum + BigInt(row.shareRials), 0n),
  });
  return { caseId, voucherIds, basisRials: String(basis), discountRials: String(discount),
    finalRials: String(gross - redelivery), shareRials: String(share) };
}

type Tx = Prisma.TransactionClient;
export const discountReturnBlock = 'برای تغییر تخفیف تسویه، ابتدا مرجوعی قطعی این فاکتور را اصلاح یا لغو کنید.';

export async function activeFinalReturns(tx: Tx, invoiceIds: string[], asOf?: Date) {
  if (!invoiceIds.length) return [];
  const notes = await tx.accountingCommercialCustomerInvoice.findMany({
    where: { referenceInvoiceId: { in: invoiceIds }, status: 'CREDIT_NOTE',
      controlEvidenceType: { in: ['PROJECT_RETURN','EXCESS_RETURN_FINALIZED','GUARD_RETURN_VERIFIED'] } },
    select: { id: true, ledgerVoucherId: true, referenceInvoiceId: true },
  });
  if (!notes.length) return [];
  const reversals = await tx.projectReturnCreditReversal.findMany({
    where: { creditInvoiceId: { in: notes.map(row => row.id) } },
  });
  const undone = asOf && reversals.length ? await tx.accountingLedgerVoucher.findMany({
    where: { id: { in: reversals.map(row => row.voucherId) }, postedAt: { lte: asOf } }, select: { id: true },
  }) : null;
  const withdrawn = new Set(reversals.filter(row => !undone || undone.some(v => v.id === row.voucherId))
    .map(row => row.creditInvoiceId));
  const active = notes.filter(row => !withdrawn.has(row.id));
  if (!active.length) return [];
  const vouchers = await tx.accountingLedgerVoucher.findMany({
    where: { id: { in: active.map(row => row.ledgerVoucherId) }, status: 'POSTED', ...(asOf && { postedAt: { lte: asOf } }) },
    select: { id: true, sourceHash: true, sourcePayload: true },
  });
  return active.flatMap(row => {
    const voucher = vouchers.find(v => v.id === row.ledgerVoucherId);
    if (!voucher && asOf) return [];
    if (!voucher || voucher.sourceHash !== hashAccountingEvidence(voucher.sourcePayload)) return inconsistent();
    const payload = voucher.sourcePayload as { returnDiscount?: ReturnDiscount; group?: { returnDiscount?: ReturnDiscount; rows?: { amountRials: string; redeliveryRials: string }[] }; stoneReturn?: { returnDiscount?: ReturnDiscount } };
    const application = payload.group?.returnDiscount ?? payload.stoneReturn?.returnDiscount ?? payload.returnDiscount;
    const rows = payload.group?.rows;
    if (!application && rows?.length && rows.every(line => line.amountRials === line.redeliveryRials)) return [];
    return [{ invoiceId: row.referenceInvoiceId!, application }];
  });
}

export async function activeReturnDiscounts(tx: Tx, invoiceIds: string[], asOf?: Date) {
  return (await activeFinalReturns(tx,invoiceIds,asOf)).flatMap(row => row.application ?? []);
}

export async function invoiceReturnDiscount(tx: Tx, invoiceId: string, gross: bigint, redelivery: bigint,
  caseId: string, replacedCaseId?: string) {
  if (gross === redelivery) return;
  const history = await tx.accountingLedgerVoucher.findMany({ where: { sourceId: invoiceId, status: 'POSTED',
    sourceType: { in: ['SETTLEMENT_DISCOUNT','SETTLEMENT_DISCOUNT_REVERSAL','DISPATCH_CORRECTION'] } },
    orderBy: { sourceVersion: 'asc' }, select: { id: true, sourceType: true, sourceHash: true, sourcePayload: true } });
  if (!history.length) return;
  const discounts = new Map<string,bigint>();
  const reversed = new Set<string>();
  let corrected: bigint | undefined;
  for (const entry of history) {
    if (entry.sourceHash !== hashAccountingEvidence(entry.sourcePayload)) return inconsistent();
    if (entry.sourceType === 'DISPATCH_CORRECTION') {
      const amounts = entry.sourcePayload as { netRials: string; taxRials: string };
      corrected = BigInt(amounts.netRials) + BigInt(amounts.taxRials);
    } else {
      const { request } = entry.sourcePayload as { request: { reverseId: string | null; amountRials: string } };
      if (request.reverseId) reversed.add(request.reverseId);
      else discounts.set(entry.id, BigInt(request.amountRials));
    }
  }
  for (const id of reversed) discounts.delete(id);
  if (!discounts.size) return;
  const original = await tx.accountingCommercialCustomerInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
  const prior = await activeReturnDiscounts(tx,[invoiceId]);
  return priceDiscountedReturn(corrected ?? BigInt(original.grossRials.toFixed()),
    [...discounts].map(([id,amount]) => ({id,amount})),gross,redelivery,
    prior.filter(row => row.caseId !== replacedCaseId),caseId);
}

// A financial-only row has no invoice identity. Never guess which dispatch,
// discount or tax basis to use when the same sale row has an active discount.
export async function assertUnlinkedReturn(tx: Tx, invoiceIds: string[], productRows: string[]) {
  if (!invoiceIds.length || !productRows.length) return;
  const invoices = await tx.accountingCommercialCustomerInvoice.findMany({
    where: { id: { in: invoiceIds } }, select: { ledgerVoucherId: true },
  });
  const sales = await tx.accountingLedgerVoucher.findMany({
    where: { id: { in: invoices.map(row => row.ledgerVoucherId) }, status: 'POSTED', sourceType: 'CONTROL_TRANSFER' },
    select: { sourceHash: true, sourcePayload: true },
  });
  if (sales.length !== invoiceIds.length) return inconsistent();
  for (const sale of sales) {
    const { assessedLines } = sale.sourcePayload as { assessedLines?: { productRowId: string }[] };
    if (!assessedLines?.length || sale.sourceHash !== hashAccountingEvidence(sale.sourcePayload)) return inconsistent();
    if (assessedLines.some(row => productRows.includes(row.productRowId))) {
      throw new StoneReturnAllocationError(409,
        'برای این ردیف تخفیف تسویه ثبت شده است. ابتدا بهای تمام‌شده و مرجع فاکتور خروج را تطبیق دهید و همان فاکتور را انتخاب کنید.');
    }
  }
}
