import { receiptIsCheck, type AccountOperationKind, type CustomerAccount } from './customerAccountModel';

type Receipt = CustomerAccount['receipts'][number];

export function reversalPermissionBlocker(kind: AccountOperationKind, allowed?: boolean, consumedRials = '0') {
  if (allowed) return;
  if (kind === 'CANCEL_RECEIPT' || kind === 'REVERSE_ALLOCATION'
    || (['CORRECT_RECEIPT', 'RESOLVE_RECEIPT'].includes(kind) && BigInt(consumedRials) > BigInt(0)))
    return 'برگشت تخصیص مصرف‌شده یا لغو دریافت قطعی به مجوز مدیر حسابداری نیاز دارد.';
}

export function cancellationBlocker(receipt: Receipt, checks: CustomerAccount['treasuryChecks']) {
  if (!receipt.postedVoucherId || BigInt(receipt.effectiveAmountRials ?? receipt.amountRials) <= BigInt(0))
    return 'دریافت قطعی با مبلغ مؤثر مثبت لازم است.';
  if (BigInt(receipt.refundedRials) > BigInt(0)) return 'ابتدا استرداد این دریافت را تعیین تکلیف کنید.';
  if (receiptIsCheck(receipt)) {
    const check = checks.find(row => row.id === receipt.checkInstrumentId);
    if (!check || check.status !== 'RECEIVED' || BigInt(check.clearedRials ?? '0') || BigInt(check.unpaidRials ?? '0') || BigInt(check.replacedRials ?? '0'))
      return 'فقط چک نزد صندوق و بدون سابقه وصول یا عدم پرداخت قابل لغو است.';
  }
}

export function cancellationPreview(receipt: Receipt, balance: string) {
  const reversals = receipt.allocations.filter(row => !row.reversedAt)
    .map(row => ({ allocationId: row.id, lines: row.lines }));
  const netAfter = (BigInt(balance) + BigInt(receipt.effectiveAmountRials ?? receipt.amountRials)).toString();
  return { reversals, netAfter };
}

const restricted: readonly AccountOperationKind[] = [
  'REVERSE_REFUND', 'CORRECT_RECEIPT', 'RESOLVE_RECEIPT', 'CHECK_DEPOSIT', 'CHECK_REPLACE', 'CHECK_SETTLE',
  'CHECK_ENDORSE', 'CHECK_RECIPIENT_RETURN', 'ATTRIBUTION',
];

export function operationBlocker(kind: AccountOperationKind, state: Pick<CustomerAccount, 'receiptCancellation' | 'sourceShareWrites'>) {
  if (kind !== 'CANCEL_RECEIPT' && !restricted.includes(kind)) return;
  const availability = kind === 'CANCEL_RECEIPT' ? state.receiptCancellation : state.sourceShareWrites;
  if (availability?.status !== 'AVAILABLE') return availability?.status === 'CLOSED'
    ? 'این عملیات در نسخه جاری فعال نشده است.' : 'وضعیت دسترسی به این عملیات تأیید نشده است.';
}

export function relatedReceiptDocuments(receipts: Receipt[], voucherId?: string) {
  if (!voucherId) return [];
  return receipts.flatMap(receipt => (receipt.adjustments ?? []).flatMap(row => {
    if (row.kind !== 'CANCEL_RECEIPT') return [];
    if (receipt.postedVoucherId === voucherId) return [{ id: row.ledgerVoucherId, label: 'سند برگشت دریافت' }];
    if (row.ledgerVoucherId === voucherId) return [{ id: receipt.postedVoucherId, label: 'سند اصلی دریافت' }];
    return [];
  }));
}

export function requiredConsumptionReversal(receipt: Receipt, nextRials: string) {
  const excess = BigInt(receipt.allocatedRials) + BigInt(receipt.refundedRials) - BigInt(nextRials);
  return excess > BigInt(0) ? excess.toString() : '0';
}

export function eligibleCheckReceipt(kind: AccountOperationKind, receipt: Receipt, checks: CustomerAccount['treasuryChecks']) {
  if (receipt.componentKind !== 'CHECK' || !receipt.checkInstrumentId || !receipt.postedVoucherId) return false;
  const check = checks.find(row => row.id === receipt.checkInstrumentId);
  if (!check?.events?.[0]?.sequence) return false;
  if (kind === 'CHECK_REPLACE') return ['RECEIVED', 'ENDORSED'].includes(check.status)
    && BigInt(check.amountRials) > BigInt(check.replacedRials ?? '0') + BigInt(check.clearedRials ?? '0') + BigInt(check.unpaidRials ?? '0');
  if (kind === 'CHECK_RECIPIENT_RETURN') return check.status === 'ENDORSED';
  if (kind === 'CHECK_SETTLE') return ['RECEIVED', 'DEPOSITED'].includes(check.status);
  if (kind === 'CHECK_DEPOSIT') return check.status === 'RECEIVED';
  return kind === 'CHECK_ENDORSE' && check.status === 'RECEIVED'
    && !BigInt(check.clearedRials ?? '0') && !BigInt(check.unpaidRials ?? '0') && !BigInt(check.replacedRials ?? '0');
}

export function chequeNonpaymentPreview(receipt: Receipt, unpaid: bigint) {
  const available = BigInt(receipt.effectiveAmountRials ?? receipt.amountRials)
    - BigInt(receipt.allocatedRials) - BigInt(receipt.refundedRials);
  const free = BigInt(receipt.freeRials ?? available);
  const reserved = BigInt(receipt.reservedRials ?? '0');
  let remaining = unpaid;
  function take(limit: bigint) {
    const amount = remaining < limit ? remaining : limit;
    remaining -= amount;
    return amount.toString();
  }
  return { free: take(free), designated: take(available - free - reserved), reserved: take(reserved), overdue: remaining.toString() };
}
