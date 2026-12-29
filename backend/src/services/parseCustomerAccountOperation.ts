import { AccountingLedgerError } from './accountingLedgerFoundation';
import type { CustomerAccountOperation } from './accountingCustomerWorkspace';

const normalizeDigits = (value: unknown) => String(value ?? '')
  .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
  .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));

export const wholeRials = (value: unknown) => {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new AccountingLedgerError('INVALID_RIAL_AMOUNT', 'مبلغ بزرگ را به‌صورت رشته عدد صحیح ارسال کنید.', 400);
  const normalized = normalizeDigits(value).trim();
  if (!/^\d+$/.test(normalized)) throw new AccountingLedgerError('INVALID_RIAL_AMOUNT', 'مبلغ ریال باید عدد صحیح و بدون اعشار باشد.', 400);
  return BigInt(normalized);
};
export const signedRials = (value: unknown) => {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new AccountingLedgerError('INVALID_RIAL_AMOUNT', 'مبلغ بزرگ را به‌صورت رشته عدد صحیح ارسال کنید.', 400);
  const normalized = normalizeDigits(value).trim();
  if (!/^-?\d+$/.test(normalized)) throw new AccountingLedgerError('INVALID_RIAL_AMOUNT', 'مبلغ اصلاح ریال باید عدد صحیح باشد.', 400);
  return BigInt(normalized);
};

export const customerCommandArray = (value: unknown, label: string): any[] => {
  if (!Array.isArray(value) || value.some(item => item == null)) throw new AccountingLedgerError('INVALID_CUSTOMER_COMMAND', `${label} باید فهرست معتبر باشد.`, 400);
  return value;
};

export const validDate = (value: unknown, label: string) => {
  const date = new Date(String(value ?? ''));
  if (Number.isNaN(date.getTime())) throw new AccountingLedgerError('INVALID_DATE', `${label} معتبر نیست.`, 400);
  return date;
};

export const parseCustomerAccountOperation = (body: any, actor: CustomerAccountOperation['actor']): CustomerAccountOperation => ({
  transferVoucherId: typeof body.transferVoucherId === 'string' ? body.transferVoucherId.trim() : undefined,
  destinationId: typeof body.destinationId === 'string' ? body.destinationId.trim() : undefined,
  customerRequest: typeof body.customerRequest === 'string' ? body.customerRequest.trim() : undefined,
  managerApproved: body.managerApproved === true,
  kind: body.kind, refundId: typeof body.refundId === 'string' ? body.refundId : undefined, amountRials: signedRials(body.amountRials), expectedBalanceRials: body.expectedBalanceRials == null ? undefined : signedRials(body.expectedBalanceRials),
  periodId: String(body.periodId || ''), postingRuleId: String(body.postingRuleId || ''), counterAccountId: body.counterAccountId,
  financialAccountId: body.financialAccountId, bankLedgerId: body.bankLedgerId, receiptId: body.receiptId, creditItemId: body.creditItemId,
  occurredAt: validDate(body.occurredAt, 'تاریخ عملیات'), reason: ['DISCOUNT', 'REVERSE_DISCOUNT'].includes(body.kind) && typeof body.reason !== 'string' ? '' : String(body.reason || ''), reference: ['TRANSFER', 'REVERSE_TRANSFER'].includes(body.kind) && typeof body.reference !== 'string' ? '' : String(body.reference || ''),
  confirmed: body.confirmed === true, idempotencyKey: String(body.idempotencyKey || ''), actor,
  openingReview: body.openingReview == null ? undefined : {
    expectedSnapshotHash: String(body.openingReview.expectedSnapshotHash || ''), identityConfirmed: body.openingReview.identityConfirmed === true,
    sepidarEvidence: body.openingReview.sepidarEvidence == null ? undefined : {
      sourcePackageHash: String(body.openingReview.sepidarEvidence.sourcePackageHash ?? ''),
      sourceCustomerId: String(body.openingReview.sepidarEvidence.sourceCustomerId ?? ''),
      sourceVoucherItemId: String(body.openingReview.sepidarEvidence.sourceVoucherItemId ?? ''),
    },
    totalConfirmed: body.openingReview.totalConfirmed === true, lines: customerCommandArray(body.openingReview.lines, 'ریز افتتاحیه').map(line => ({
      key: String(line.key || ''), kind: line.kind, amountRials: wholeRials(line.amountRials), reference: String(line.reference || ''),
      financialRecordId: line.financialRecordId, contractId: line.contractId,
      ...(line.designate === true ? { designate: true } : {}),
      ...(line.usageConfirmed === true ? { usageConfirmed: true } : {}),
      existingSourceIds: customerCommandArray(line.existingSourceIds, 'منشأ موجود').map(id => String(id)),
    })),
  },
});
