import { parseRials, tomanRials } from './customerAllocationPlan';
import { normalizeAccountAmount, type CustomerAccount } from './customerAccountModel';
import type { CustomerFinanceContext } from './CustomerReceiptPartsFields';

export type ReceiptPartDraft = {
  key: string; kind: 'BANK' | 'CASH' | 'CARD' | 'CHECK'; amount: string; financialId: string; ledgerId: string;
  serial: string; bank: string; sayad: string; due: string; fee: string; feeLedgerId: string;
  payerName?: string;
  existingCheckId?: string;
  existingCheckStatus?: string;
  existingClearedRials?: string;
  collectedLedgerId?: string;
};
export const newReceiptPart = (key: string): ReceiptPartDraft => ({ key, kind: 'BANK', amount: '', financialId: '', ledgerId: '', serial: '', bank: '', sayad: '', due: '', fee: '', feeLedgerId: '' });
export type OpeningLineDraft = { usageConfirmed?: boolean; designate?: boolean; key: string; kind: 'RECEIVABLE' | 'CREDIT'; amount: string; reference: string; existingSourceIds: string[]; financialRecordId: string; contractId: string };
export const newOpeningLine = (key: string): OpeningLineDraft => ({ key, kind: 'RECEIVABLE', amount: '', reference: '', existingSourceIds: [], financialRecordId: '', contractId: '' });
export function previewRials(value: string, signed = false) {
  const normalized = normalizeAccountAmount(value);
  const negative = signed && normalized.startsWith('-');
  const magnitude = negative ? normalized.slice(1) : normalized;
  if (!magnitude) return null;
  const amount = parseRials(magnitude);
  return amount !== null && negative ? -amount : amount;
}

export function replacementPlan(check: { status: string; amountRials: string; replacedRials?: string; clearedRials?: string; unpaidRials?: string },
  drafts: Record<string, string>) {
  const replacements: { receiptId: string; amountRials: string }[] = [];
  let total = BigInt(0);
  for (const [receiptId, value] of Object.entries(drafts)) {
    if (!value.trim()) continue;
    const amount = previewRials(value);
    if (!amount || amount < BigInt(0)) return;
    total += amount;
    replacements.push({ receiptId, amountRials: amount.toString() });
  }
  const remaining = BigInt(check.amountRials) - BigInt(check.replacedRials ?? '0') - BigInt(check.clearedRials ?? '0')
    - BigInt(check.unpaidRials ?? '0') - total;
  if (!total || remaining < BigInt(0)) return;
  return { replacements, amountRials: total.toString(), remainingRials: remaining.toString(),
    disposition: check.status === 'ENDORSED' ? 'SUPPLIER_PENDING' : remaining ? 'HELD' : 'RETURNED' };
}

export function rialsInput(value: string, signed = false) {
  const amount = previewRials(value, signed);
  if (amount === null) throw new Error('مبلغ را به ریال و بدون اعشار وارد کنید.');
  return amount.toString();
}
export function receiptAccountOptions(accounts: CustomerFinanceContext['financialAccounts'], kind: ReceiptPartDraft['kind'], date: string) {
  const at = new Date(date).getTime();
  return accounts.filter(row => row.currency === 'IRR'
    && (kind === 'CHECK' || row.kind === (kind === 'CASH' ? 'CASH' : 'BANK'))
    && (!date || (new Date(row.activeFrom).getTime() <= at && (!row.activeTo || at <= new Date(row.activeTo).getTime()))));
}

export function receiptPartAccounts(context: CustomerFinanceContext | undefined, part: ReceiptPartDraft, date: string) {
  const collected = part.kind === 'CHECK' && (part.existingCheckStatus === 'CLEARED' || BigInt(part.existingClearedRials || '0') > BigInt(0));
  // The custody list contains every rial account overlapping an open posting period.
  return receiptAccountOptions(context?.chequeFinancialAccounts ?? context?.financialAccounts ?? [], collected ? 'BANK' : part.kind, date);
}

export function bankReceiptOptions(context: CustomerFinanceContext | undefined, date: string, postingRuleId: string) {
  const operationAt = new Date(date).getTime();
  const effective = (from: string, to: string | null) =>
    new Date(from).getTime() <= operationAt && (!to || operationAt <= new Date(to).getTime());
  const bankClearingAccountId = context?.rules.find(rule => rule.id === postingRuleId)?.bankClearingAccountId;
  return {
    financialAccounts: context?.bankFinancialAccounts?.filter(row => row.kind === 'BANK' && row.currency === 'IRR' && effective(row.activeFrom, row.activeTo)) ?? [],
    ledgerAccounts: context?.accounts.filter(row => row.id === bankClearingAccountId && row.statementRole === 'ASSET' && row.normalSide === 'DEBIT'
      && row.financialAccountRequirement === 'REQUIRED' && row.partyRequirement !== 'REQUIRED'
      && row.dimensionRules?.length === 0 && effective(row.effectiveFrom, row.effectiveTo)) ?? [],
  };
}

export function bankReceiptPayload(options: ReturnType<typeof bankReceiptOptions>, value: string, financialAccountId: string, bankLedgerId: string) {
  const amountRials = rialsInput(value);
  if (BigInt(amountRials) <= BigInt(0)) throw new Error('مبلغ دریافت باید بیشتر از صفر باشد.');
  if (!options.financialAccounts.some(row => row.id === financialAccountId) || !options.ledgerAccounts.some(row => row.id === bankLedgerId)) {
    throw new Error('حساب بانکی و معین معتبر برای تاریخ دریافت را انتخاب کنید.');
  }
  return { amountRials, financialAccountId, bankLedgerId };
}

export function receiptPartsPayload(parts: ReceiptPartDraft[], resolution = false) {
  return parts.map(part => ({ key: part.key, kind: part.kind, payerName: resolution ? undefined : part.payerName?.trim() || undefined, amountRials: rialsInput(part.amount), financialAccountId: part.financialId, ledgerAccountId: part.ledgerId,
    existingCheckId: part.existingCheckId || undefined,
    collectedLedgerAccountId: part.collectedLedgerId || undefined,
    feeRials: rialsInput(part.kind === 'CHECK' ? '0' : part.fee || '0'), feeLedgerAccountId: part.kind === 'CHECK' ? undefined : part.feeLedgerId || undefined,
    check: part.kind === 'CHECK' ? { serialNumber: part.serial, bankName: part.bank, sayadId: normalizeAccountAmount(part.sayad) || undefined, dueAt: new Date(part.due).toISOString() } : undefined }));
}
export function openingLinesPayload(lines: OpeningLineDraft[], account: CustomerAccount, total: string) {
  const payload = lines.map(line => ({ key: line.key, kind: line.kind, amountRials: rialsInput(line.amount), reference: line.reference,
    usageConfirmed: line.kind === 'CREDIT' && line.usageConfirmed === true, designate: line.designate === true,
    existingSourceIds: line.existingSourceIds, financialRecordId: line.financialRecordId || undefined, contractId: line.contractId || undefined }));
  const used = payload.flatMap(row => row.existingSourceIds);
  if (!payload.length || new Set(used).size !== used.length || (account.openingSources ?? []).some(row => !used.includes(row.id))) throw new Error('تمام اقلام قطعی موجود را یک بار در ریز افتتاحیه تطبیق دهید.');
  if (payload.reduce((sum, row) => sum + (row.kind === 'CREDIT' ? -BigInt(row.amountRials) : BigInt(row.amountRials)), BigInt(0)) !== BigInt(rialsInput(total, true))) throw new Error('جمع ریز با مانده کل تأییدشده برابر نیست.');
  for (const row of payload) {
    if (row.designate && (!row.usageConfirmed || !row.contractId)) throw new Error('مصرف قبلی را تأیید و قرارداد قطعی را انتخاب کنید.');
    const existing = (account.openingSources ?? []).filter(source => row.existingSourceIds.includes(source.id));
    if (!row.reference.trim() || existing.some(source => source.kind !== row.kind) || existing.reduce((sum, source) => sum + BigInt(source.amountRials), BigInt(0)) > BigInt(row.amountRials)) throw new Error('مدرک، جهت یا سهم موجود هر قلم افتتاحیه را بررسی کنید.');
  }
  return payload;
}
export type ChequeReceiptDraft = {
  mode: 'NEW' | 'EXISTING'; checkId: string; assetLedgerId: string;
  serialNumber: string; bankName: string; sayadId: string; dueAt: string;
};
export const emptyChequeReceipt: ChequeReceiptDraft = {
  mode: 'NEW', checkId: '', assetLedgerId: '', serialNumber: '', bankName: '', sayadId: '', dueAt: '',
};

export function chequeReceiptPayload(draft: ChequeReceiptDraft, candidates: NonNullable<CustomerAccount['chequeReceiptCandidates']>, date: string, value: string) {
  if (!draft.assetLedgerId) throw new Error('معین اسناد دریافتنی را انتخاب کنید.');
  if (draft.mode === 'EXISTING') {
    const existing = candidates.find(row => row.id === draft.checkId);
    if (!existing) throw new Error('چک دریافت‌شده را از خزانه انتخاب کنید.');
    return { occurredAt: existing.receivedAt, amountRials: '0',
      cheque: { assetLedgerId: draft.assetLedgerId, existingCheckId: existing.id } };
  }
  const amountRials = rialsInput(value);
  const serialNumber = draft.serialNumber.trim();
  const bankName = draft.bankName.trim();
  const sayadId = normalizeAccountAmount(draft.sayadId) || undefined;
  if (!serialNumber || !bankName || (sayadId && !/^\d{16}$/.test(sayadId)) || !draft.dueAt || BigInt(amountRials) <= BigInt(0)) {
    throw new Error('شماره، بانک، مبلغ و سررسید چک را بررسی کنید. شناسه صیادی، در صورت درج، ۱۶ رقمی باشد.');
  }
  return { occurredAt: new Date(date).toISOString(), amountRials,
    cheque: { assetLedgerId: draft.assetLedgerId, serialNumber, bankName, sayadId, dueAt: new Date(draft.dueAt).toISOString() } };
}

export function chequeReceiptAccountOptions(context: CustomerFinanceContext, at: string, postingRuleId: string) {
  const operationAt = new Date(at).getTime();
  const rule = context.rules.find(row => row.id === postingRuleId);
  const effective = (from: string, to: string | null) =>
    new Date(from).getTime() <= operationAt && (!to || operationAt <= new Date(to).getTime());
  return {
    financialAccounts: (context.chequeFinancialAccounts ?? context.financialAccounts).filter(row => row.currency === 'IRR' && effective(row.activeFrom, row.activeTo)),
    ledgerAccounts: context.accounts.filter(row => row.id !== rule?.receivableAccountId && row.id !== rule?.inventoryAccountId
      && row.statementRole === 'ASSET' && row.normalSide === 'DEBIT' && row.partyRequirement === 'REQUIRED'
      && row.financialAccountRequirement === 'FORBIDDEN' && row.dimensionRules?.length === 0 && effective(row.effectiveFrom, row.effectiveTo)),
  };
}

export function chequeOutcomePayload(collected: string, unpaid: string, fee: string, feeLedgerAccountId: string) {
  return {
    amountRials: rialsInput(collected),
    unpaidRials: rialsInput(unpaid),
    ...(fee.trim() ? { feeRials: rialsInput(fee), feeLedgerAccountId } : {}),
  };
}

export function treasuryPreviewRials(text: string) {
  return normalizeAccountAmount(text) ? tomanRials(text) : null;
}
export function treasuryTomanPayload<T extends { amountTomans: string }>({ amountTomans, ...details }: T) {
  const amount = treasuryPreviewRials(amountTomans);
  if (amount === null) throw new Error('مبلغ تومان را حداکثر با یک رقم اعشار وارد کنید.');
  return { ...details, amountRials: amount.toString() };
}
