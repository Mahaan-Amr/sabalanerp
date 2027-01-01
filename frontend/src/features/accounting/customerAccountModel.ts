export type CustomerAccountRow = {
  sourceKind?: 'PARTNER'|'CUSTOMER';
  id: string; customerId: string; displayName: string; trustCategory: string; historical: boolean;
  receivableRials: string; unallocatedCreditRials: string; netBalanceRials: string; openItemCount: number; hasActivity: boolean;
};
export type OperationAvailability = { status: 'CLOSED'; message: string } | { status: 'AVAILABLE' };
export type CollectionPlan = { note: string; reminderDate: string | null; promiseDate: string | null; amountRials: string | null };
export type CollectionEvent = CollectionPlan & { id: string; createdAt: string; ownerId: string; ownerName: string };
export type DispatchTrip = {
  exitId:string; at:string; invoiceId?:string|null; number?:string; loadingId:string; loadingNumber:string;
  waybill:string; waybillId:string; waybillArtifactId?:string; contracts:string[]; contractIds?:string[]; message?:string; amount?:string|null; currency?:string;
  drivers:{name:string;plate:string}[];
  lines:{label:string;quantity:string;unit:string;netAmount:string;discountAmount:string}[];
  postings:{id:string;returnBlock?:string;discounts?:{id:string;returnBlock?:string;postedAt:string;amountRials:string;reason:string;reverseId:string|null}[];contractId:string;grossRials:string;expectedVoucherId:string}[];
};
export type CommercialRow = {
  status: 'EXACT' | 'CONFLICT' | 'UNPROVEN'; flags: string[]; itemId: string; linkedItemId: string | null;
  invoiceNumber: string | null; voucherId: string | null; originalRials: string | null; paidRials: string | null;
  remainingRials: string | null; invoiceRials: string | null; sepidarRials: string | null; overpaidRials: string;
  ledgerRials: string | null; verifiedRemainingRials: string | null;
};
export type CustomerAccount = {
  dispatchTrips?:DispatchTrip[];
  exitedSales?: Array<{ id:string; label:string; amountRials:string; contractId:string|null; at:string; voucherId:string|null }>;
  measures?: Array<{ key:string; label:string; amountRials:string|null; rows:Array<{
    id:string; at:string; label:string; amountRials:string; groupId?:string|null; receiptId?:string|null; creditItemId?:string|null;
    invoiceId?:string|null; contractId?:string|null; originId?:string|null; voucherId?:string|null; checkInstrumentId?:string|null;
  }> }>;
  sourceKind?: 'PARTNER'|'CUSTOMER';
  allocationVersion?: string;
  replacementHistory?: Array<{ receiptId: string; checkInstrumentId: string; occurredAt: string; ledgerVoucherId: string;
    actorId: string; sequence: number; disposition: string; amountRials: string; reference: string; obligationId: string | null;
    shares: Array<{ receiptId: string; amountRials: string; appliedRials: string }> }>;
  advanceMovements?: Array<{ kind?: string; createdAt?: string; id: string; availableRials?: string; originId?: string | null; receiptId: string | null; creditItemId: string | null; contractId: string;
    actorId: string; occurredAt: string; deltaRials: string; reservedDeltaRials: string; reason: string; commandKey: string }>;
  collections?: CollectionEvent[];
  reconciliation?: {
    commercial?: CommercialRow[];
    ledgerRials: string | null; allocatableRials: string; appliedRials: string; refundedRials: string;
    recognition?: Array<{ status: 'EXACT' | 'CONFLICT' | 'UNPROVEN'; itemId: string; voucherId: string | null;
      invoiceNumber: string | null; originalRials: string | null; ledgerRials: string | null; remainingRials: string | null }>;
    issues: { code: string; recordId: string | null; expectedRials: string; actualRials: string | null }[];
  } | null;
  sourceShareWrites?: OperationAvailability;
  chequeLifecycleWrites?: OperationAvailability;
  receiptCancellation?: OperationAvailability;
  movements: Array<{ recordedAt?: string | null; id: string; label: string; at: string; debit: string; credit: string; balance: string; voucherId: string | null; contractId: string | null }>;
  customerId: string; displayName: string; bookId: string | null; profile: { id: string } | null;
  customer: { trustCategory: string; cardDeletedAt: string | null; workNumber: string | null; homeNumber: string | null } | null;
  credit: { limitRials: string | null; usedRials: string; availableRials: string | null } | null;
  receivableRials: string; unallocatedCreditRials: string; netBalanceRials: string;
  debitOpenRials?: string; standaloneCreditRials?: string; refundableRials?: string;
  pendingOpeningLines?: string[];
  openingSnapshotHash?: string;
  openingReview?: { id: string; basisAt: string; totalRials: string; transferRials: string; createdAt?: string; evidence: { review: { lines: Array<{ key: string; amountRials?: string; designate?: boolean; reference: string; contractId?: string; financialRecordId?: string }> } } } | null;
  openingAttributions?: Array<{ id: string; lineKey: string; sequence: number; contractId: string | null; financialRecordId: string | null; reason: string; reference: string; createdAt: string }>;
  openingChequeHistory?: Array<{ id: string; serialNumber: string; amountRials: string; basis: { status: string };
    events: Array<{ sequence: number; occurredAt: string; eventType: string; ledgerVoucherId: string | null }> }>;
  openingSources?: Array<{ priorSettlementRials?: string; designatedRials?: string; id: string; kind: 'RECEIVABLE' | 'CREDIT'; description: string | null; amountRials: string; contractId: string | null; voucherId: string | null }>;
  creditAllocations?: Array<{ id: string; creditItemId: string; reversalAvailable?: boolean; occurredAt: string; reversedAt: string | null; ledgerVoucherId: string | null;
    lines: Array<{ openItemId: string; amountRials: string }> }>;
  capabilities: { canReviewDispatch?:boolean; canViewEvidence?: boolean; canExport: boolean; canManageTreasury: boolean; canReverseSettlement?: boolean; canManageAccount: boolean; canRefund: boolean };
  contracts: Array<{ salesTerms?: { historical: boolean; rows: Array<{
    paymentMethod: string | null; cashType: string | null; amount: string | null; currency: string;
    paymentDate: string | null; handoverDate: string | null; checkNumber: string | null; checkOwnerName: string | null;
    notes: string | null; installments: Array<{ installmentNumber: number; amount: string; dueDate: string; notes: string | null }>;
  }> }; currentFinal?: boolean; advance?: { grossRials?: string; needsReview?: boolean; awaitingExitRials: string; designatedRials: string; version: string }; id: string; contractNumber: string; titlePersian: string; totalAmount: string | null; currency: string;
    status: string; isInactive: boolean; createdAt: string; commercialFlowVersion: number; customerCreditAmountRials: string; customerCreditPromisedDate: string | null }>;
  financialRecords: Array<{ id: string; contractId: string | null; kind: string; status: string; amount: string; currency: string; systemInvoiceNumber: string | null;
    systemInvoiceDate?: string | null; sepidarAmount?: string | null; createdAt: string; financiallyApprovedAt: string | null }>;
  receivables: Array<{ createdAt?: string; id: string; contractId: string | null; originalAmount: string; remainingAmount: string; paidAmount: string; currency: string; dueDate: string; status: string }>;
  payments: Array<{ createdAt?: string; id: string; contractId: string | null; method: string; amount: string; currency: string; status: string; checkStatus: string | null; checkNumber: string | null; checkDueDate: string | null; occurredAt: string | null }>;
  chequeReceiptCandidates?: Array<{ id: string; serialNumber: string; bankName: string; amountRials: string; receivedAt: string; dueAt: string }>;
  treasuryChecks: Array<{ history?: Array<{ sequence: number; eventType: string; createdAt: string; occurredAt: string; ledgerVoucherId: string | null }>;
    id: string; serialNumber: string; sayadId?: string | null; receipt?: { id: string } | null; bankName: string; amountRials: string; clearedRials?: string; unpaidRials?: string; replacedRials?: string;
    dueAt: string; status: string; direction: string; events?: Array<{ sequence: number }> }>;
  openItems: AccountItem[]; activityItems: AccountItem[];
  receipts: Array<{ id: string; contractId?: string | null; pledgedRials?: string; amountRials: string; freeRials?: string; reservedRials?: string; effectiveAmountRials?: string; remainingRials?: string; refundableRials?: string;
    componentKind?: string; payerName?: string; receiptGroupId?: string | null; checkInstrumentId?: string | null; sourceParentId?: string | null; sourceAssetLedgerId?: string | null; source?: { type: string; id: string };
    allocatedRials: string; refundedRials: string; occurredAt: string; postedVoucherId: string;
    adjustments?: Array<{ id: string; kind: string; deltaRials: string; occurredAt: string; ledgerVoucherId: string; reason: string; reference: string }>;
    allocations: Array<{ id: string; createdAt: string; reversedAt: string | null; reversalVoucherId?: string | null; ledgerVoucherId: string; lines: Array<{ openItemId: string; amountRials: string }> }> }>;
  refunds: Array<{ id: string; amountRials: string; occurredAt: string; postedVoucherId: string; refundOfId?: string | null; reversalVoucherId?: string | null; legacyRefundId?: string | null }>;
  receiptHistory?: Array<{ id: string; amountRials: string; effectiveAmountRials: string; occurredAt: string; postedVoucherId: string; resolutionOccurredAt: string;
    adjustments: Array<{ id: string; reason: string; reference: string; deltaRials: string; occurredAt: string; ledgerVoucherId: string }> }>;
};
export type AccountItem = { transferReversed?: boolean; occurredAt?: string; invoiceId?: string | null; correctionInvoiceId?: string | null; checkInstrumentId?: string | null; refundableRials?: string; freeRials?: string; id: string; kind: string; sourceKind: string; description: string | null; invoiceNumber: string;
  contractId: string | null; financialRecordId?: string | null; originalRials: string; remainingRials: string; dueAt: string; postedAt: string; ledgerVoucherId: string; agingDays: number };
export type AccountOperationKind = 'RECEIPT' | 'ALLOCATION' | 'ALLOCATE_CHEQUE' | 'REVERSE_ALLOCATION' | 'OPENING' | 'DEBIT' | 'CREDIT' | 'SET_BALANCE' | 'TRANSFER' | 'REVERSE_TRANSFER' | 'REFUND' | 'REVERSE_REFUND' | 'CORRECT_RECEIPT' | 'CANCEL_RECEIPT' | 'CHECK_DEPOSIT' | 'CHECK_SETTLE' | 'CHECK_REPLACE' | 'ATTRIBUTION' | 'RESOLVE_RECEIPT' | 'CHECK_ENDORSE' | 'CHECK_RECIPIENT_RETURN';
export const accountOperationLabels: Record<AccountOperationKind, string> = { RECEIPT: 'ثبت دریافت', ALLOCATION: 'تخصیص اعتبار', ALLOCATE_CHEQUE: 'تخصیص دریافت چکی', REVERSE_ALLOCATION: 'برگشت تخصیص',
  REVERSE_TRANSFER: 'برگشت انتقال اعتبار', TRANSFER: 'انتقال اعتبار به مشتری دیگر', OPENING: 'مانده افتتاحیه', DEBIT: 'ثبت بدهکاری', CREDIT: 'ثبت بستانکاری', SET_BALANCE: 'تنظیم مانده', REFUND: 'استرداد وجه', REVERSE_REFUND: 'برگشت استرداد',
  CORRECT_RECEIPT: 'اصلاح دریافت', CANCEL_RECEIPT: 'لغو دریافت', CHECK_DEPOSIT: 'واگذاری چک به بانک', CHECK_REPLACE: 'جایگزینی چک با وجه و چک', CHECK_SETTLE: 'وصول / عدم پرداخت چک', ATTRIBUTION: 'تطبیق انتساب افتتاحیه',
  RESOLVE_RECEIPT: 'تطبیق ابزار یا اصلاح بانک دریافت', CHECK_ENDORSE: 'خرج‌کردن چک مشتری', CHECK_RECIPIENT_RETURN: 'بازگشت چک از گیرنده' };
export const accountStatusLabels: Record<string, string> = {
  DRAFT: 'پیش‌نویس', READY: 'آماده بررسی', POSTED: 'ثبت قطعی', ISSUED: 'صادرشده', VOIDED: 'باطل‌شده',
  EXPECTED: 'در انتظار دریافت', RECEIVED: 'دریافت‌شده', RECONCILED: 'تطبیق‌شده', CLEARED: 'وصول‌شده',
  DEPOSITED: 'واگذارشده به بانک', BOUNCED: 'برگشت‌خورده', RETURNED: 'عودت‌شده', REVERSED: 'برگشت ثبت',
  ENDORSED: 'پشت‌نویسی‌شده', ASSIGNED: 'واگذارشده', REPLACED: 'جایگزین‌شده', CANCELLED: 'باطل‌شده',
  OPEN: 'باز', PARTIALLY_PAID: 'پرداخت بخشی', SETTLED: 'تسویه‌شده', OVERDUE: 'سررسید گذشته',
  PARTIAL_SETTLED: 'بخشی وصول، بخشی پرداخت‌نشده', CARD: 'کارت‌خوان', BANK: 'بانکی',
  INVOICE_CANDIDATE: 'صورتحساب', RECEIPT: 'دریافت', ADJUSTMENT: 'اصلاح مالی', CASH: 'نقدی', TRANSFER: 'واریز', BANK_TRANSFER: 'واریز بانکی', CHECK: 'چک',
};
export const receiptRemainingRials = (receipt: CustomerAccount['receipts'][number]) => receipt.remainingRials
  ?? (BigInt(receipt.effectiveAmountRials ?? receipt.amountRials) - BigInt(receipt.allocatedRials) - BigInt(receipt.refundedRials)).toString();
export const receiptIsCheck = (receipt: CustomerAccount['receipts'][number]) => receipt.componentKind === 'CHECK' || receipt.source?.type === 'CHECK_INSTRUMENT';
export const freeReceiptRials = (receipt: CustomerAccount['receipts'][number]) => receipt.freeRials ?? receiptRemainingRials(receipt);
export function replaceableReceiptRials(receipt: CustomerAccount['receipts'][number]) {
  const unpledged = BigInt(receipt.effectiveAmountRials ?? receipt.amountRials) - BigInt(receipt.pledgedRials ?? '0');
  const free = BigInt(freeReceiptRials(receipt));
  return unpledged < free ? unpledged : free;
}
export function refundableReceiptRials(receipt: CustomerAccount['receipts'][number]) {
  const free = freeReceiptRials(receipt);
  const backed = receipt.refundableRials ?? (receiptIsCheck(receipt) ? '0' : free);
  return BigInt(backed) < BigInt(free) ? backed : free;
}
export const singleChequeReceipt = (receipt: CustomerAccount['receipts'][number]) =>
  receipt.componentKind === 'CHECK' && Boolean(receipt.checkInstrumentId && receipt.sourceAssetLedgerId)
  && receipt.source?.type === 'CHECK_INSTRUMENT' && receipt.source.id === receipt.checkInstrumentId
  && !receipt.receiptGroupId && !receipt.sourceParentId;
export function isChequeOperation(kind: AccountOperationKind) {
  return ['CHECK_DEPOSIT', 'CHECK_REPLACE', 'CHECK_SETTLE', 'CHECK_ENDORSE', 'CHECK_RECIPIENT_RETURN'].includes(kind);
}

export function scopedChequeOperation(kind: AccountOperationKind, availability: OperationAvailability | undefined, receipts: CustomerAccount['receipts']) {
  return isChequeOperation(kind) && availability?.status === 'AVAILABLE' && receipts.some(singleChequeReceipt);
}
export function allocatableChequeReceipts(account: CustomerAccount) {
  const available = new Set(account.treasuryChecks
    .filter(row => ['RECEIVED', 'DEPOSITED', 'CLEARED', 'PARTIAL_SETTLED', 'ENDORSED', 'ASSIGNED'].includes(row.status))
    .map(row => row.id));
  return account.receipts.filter(row => row.checkInstrumentId && available.has(row.checkInstrumentId)
    && row.postedVoucherId && BigInt(freeReceiptRials(row)) > BigInt(0));
}
export const accountBalanceLabel = (value: string) => BigInt(value) > BigInt(0) ? 'بدهکار' : BigInt(value) < BigInt(0) ? 'بستانکار' : 'تراز';
export const normalizeAccountAmount = (value: string) => value.replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
  .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[,٬\s]/g, '').replace(/−/g, '-');

function moneyText(value: string, rials: boolean) {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return null;
  const [, sign, digits, decimals = ''] = match;
  const whole = rials ? digits.slice(0, -1) || '0' : digits;
  const fraction = ((rials ? digits.slice(-1) : '') + decimals).replace(/0+$/, '');
  const integer = BigInt(whole).toLocaleString('fa-IR');
  return sign + integer + (fraction ? '٫' + fraction.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]) : '');
}

export function editableRials(rials: string) {
  return moneyText(rials, false) ?? '';
}

export function editableTomans(rials: string) {
  return moneyText(rials, true) ?? '';
}

export function tomanDisplay(value: string | null | undefined, currency = 'IRR') {
  if (value == null) return 'تعیین نشده';
  const rials = currency === 'IRR' || currency === 'ریال';
  const amount = moneyText(value, rials);
  if (amount === null) return 'مبلغ نامعتبر';
  return amount.replace('-', '−') + ' ' + (rials || currency === 'IRT' ? 'تومان' : currency);
}

export function accountMoney(value: string | null | undefined, ...sourceUnit: [] | [string | undefined]) {
  if (value == null) return 'تعیین نشده';
  // A ledger field is already in rials. A commercial amount needs a declared unit.
  const unit = sourceUnit.length ? sourceUnit[0]?.trim().toUpperCase() : 'IRR';
  if (!unit) return 'نیازمند بررسی';
  const toman = ['IRT', 'TOMAN', 'تومان'].includes(unit);
  if (!toman && !['IRR', 'RIAL', 'ریال'].includes(unit)) return 'نیازمند بررسی';
  // Shift one decimal place in the source string, preserving sub-rial precision.
  const source = toman ? value.replace(/^(-?\d+)(?:\.(\d+))?$/, (_, whole, fraction = '') =>
    whole + (fraction[0] ?? '0') + (fraction.length > 1 ? '.' + fraction.slice(1) : '')) : value;
  const amount = moneyText(source, false);
  return amount === null ? 'مبلغ نامعتبر' : amount.replace('-', '−') + ' ریال';
}

/** Compare durable activity rather than the server's changing report time. */
export function customerFinanceChanged(previous: CustomerAccount, next: CustomerAccount) {
  const keys: (keyof CustomerAccount)[] = [
    'profile', 'capabilities', 'dispatchTrips', 'contracts', 'financialRecords', 'receivables',
    'openItems', 'activityItems', 'receipts', 'refunds', 'payments', 'treasuryChecks',
    'advanceMovements', 'creditAllocations', 'openingSources', 'netBalanceRials',
    'receivableRials', 'unallocatedCreditRials',
  ];
  return keys.some(key => JSON.stringify(previous[key]) !== JSON.stringify(next[key]));
}
