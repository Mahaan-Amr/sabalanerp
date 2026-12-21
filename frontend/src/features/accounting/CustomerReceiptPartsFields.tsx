'use client';
import FormattedNumberInput from '@/components/FormattedNumberInput';
import { ErpButton, ErpCard, ErpField, ErpInput, ErpPersianDateField, ErpSearchableSelect } from '@/components/erp';
import { tomanMoney, tomanRials } from './customerAllocationPlan';
import { newReceiptPart, type ReceiptPartDraft } from './customerFinanceDraft';
type CustomerFinancialAccount = { id: string; titlePersian: string; currency: string; kind: string; activeFrom: string; activeTo: string | null };
export type CustomerFinanceContext = {
  receiptCancellation?: import('./customerAccountModel').OperationAvailability;
  chequeLifecycleWrites?: CustomerFinanceContext['sourceShareWrites'];
  chequeReceiptWrites?: CustomerFinanceContext['sourceShareWrites'];
  sourceShareWrites: { status: 'CLOSED'; message: string } | { status: 'AVAILABLE' };
  periods: Array<{ id: string; titlePersian: string; startsAt: string; endsAt: string; fiscalYear: { titlePersian: string } }>;
  rules: Array<{ id: string; code: string; version: number; effectiveFrom: string; effectiveTo: string | null; bankClearingAccountId: string; receivableAccountId: string; inventoryAccountId?: string; customerAdvanceAccountId: string }>;
  accounts: Array<{ id: string; code: string; titlePersian: string; financialAccountRequirement: string; partyRequirement: string; statementRole: string; normalSide: string; effectiveFrom: string; effectiveTo: string | null; dimensionRules?: Array<{ id: string }> }>;
  financialAccounts: CustomerFinancialAccount[];
  bankFinancialAccounts?: CustomerFinancialAccount[];
  chequeFinancialAccounts?: CustomerFinancialAccount[];
  suppliers?: Array<{ id: string; displayName: string }>;
  supplierOpenItems?: Array<{ id: string; supplierPartyId: string; invoiceNumber: string; remainingRials: string }>;
};
export default function CustomerReceiptPartsFields({ parts, onChange, context, resolution }: { resolution?: boolean; parts: ReceiptPartDraft[]; onChange: (parts: ReceiptPartDraft[]) => void; context: CustomerFinanceContext }) {
  const amounts = parts.map(part => tomanRials(part.amount));
  const set = (key: string, patch: Partial<ReceiptPartDraft>) => onChange(parts.map(part => part.key === key ? { ...part, ...patch } : part));
  return <div className="space-y-3">{parts.map((part, index) => <ErpCard key={part.key} className="space-y-3 p-4">
    <div className="flex flex-wrap justify-between gap-3"><strong>جزء دریافت {(index + 1).toLocaleString('fa-IR')}</strong>{parts.length > 1 && <ErpButton label="حذف جزء" tone="neutral" onClick={() => onChange(parts.filter(row => row.key !== part.key))} />}</div>
    <div className="grid gap-3 md:grid-cols-2">
      <ErpField label="ابزار دریافت" required><ErpSearchableSelect aria-label={`ابزار دریافت ${index + 1}`} value={part.kind} onChange={event => set(part.key, { kind: event.target.value as ReceiptPartDraft['kind'], ledgerId: '', fee: '', feeLedgerId: '', existingCheckId: '', existingCheckStatus: undefined, existingClearedRials: undefined, collectedLedgerId: '' })}>
        <option value="BANK">واریز بانکی</option><option value="CASH">نقد</option><option value="CARD">کارت‌خوان</option><option value="CHECK">چک</option>
      </ErpSearchableSelect></ErpField>
      {!resolution && <ErpField label="پرداخت‌کننده واقعی" hint="برای پرداخت شخص دیگر، نام او را وارد کنید.">
        <ErpInput maxLength={150} value={part.payerName || ''} onChange={event => set(part.key, { payerName: event.target.value })} />
      </ErpField>}
      {resolution ? <ErpField label="مبلغ جزء (ریال)" required><FormattedNumberInput decimalScale={null} required value={part.amount} onTextChange={next => set(part.key, { amount: next })} /></ErpField>
        : <ErpField label="مبلغ جزء (تومان)" required><ErpInput inputMode="decimal" required value={part.amount} onChange={event => set(part.key, { amount: event.target.value })} /></ErpField>}
      <ErpField label={part.kind === 'CHECK' ? 'حساب مالی نگهداری ابزار' : 'حساب دریافت وجه'} required><ErpSearchableSelect required aria-label={`حساب مالی جزء ${index + 1}`} value={part.financialId} onChange={event => set(part.key, { financialId: event.target.value })}>
        <option value="">انتخاب حساب</option>{context.financialAccounts.filter(row => row.currency === 'IRR').map(row => <option key={row.id} value={row.id}>{row.titlePersian}</option>)}
      </ErpSearchableSelect></ErpField>
      <ErpField label={part.kind === 'CHECK' && part.existingCheckStatus !== 'CLEARED' ? 'معین اسناد در محل فعلی' : 'معین بانک / صندوق'} required><ErpSearchableSelect required aria-label={`معین جزء ${index + 1}`} value={part.ledgerId} onChange={event => set(part.key, { ledgerId: event.target.value })}>
        <option value="">انتخاب معین</option>{context.accounts.filter(row => row.statementRole === 'ASSET' && (part.kind === 'CHECK' && part.existingCheckStatus !== 'CLEARED' ? row.partyRequirement === 'REQUIRED' && row.financialAccountRequirement === 'FORBIDDEN' : row.financialAccountRequirement !== 'FORBIDDEN')).map(row => <option key={row.id} value={row.id}>{row.code} · {row.titlePersian}</option>)}
      </ErpSearchableSelect></ErpField>
      {part.kind === 'CHECK' ? <>
        {part.existingCheckStatus !== 'CLEARED' && BigInt(part.existingClearedRials || '0') > BigInt(0) && <ErpField label="معین بانکی بخش وصول‌شده قبلی" required hint="مانده در جریان وصول جدا از بخش وصول‌شده حفظ می‌شود."><ErpSearchableSelect required aria-label={`معین وصول قبلی جزء ${index + 1}`} value={part.collectedLedgerId || ''} onChange={event => set(part.key, { collectedLedgerId: event.target.value })}><option value="">انتخاب معین بانک</option>{context.accounts.filter(row => row.statementRole === 'ASSET' && row.financialAccountRequirement === 'REQUIRED' && row.partyRequirement !== 'REQUIRED').map(row => <option key={row.id} value={row.id}>{row.code} · {row.titlePersian}</option>)}</ErpSearchableSelect></ErpField>}
        <ErpField label="شماره چک" required><ErpInput required value={part.serial} onChange={event => set(part.key, { serial: event.target.value })} /></ErpField>
        <ErpField label="بانک چک" required><ErpInput required value={part.bank} onChange={event => set(part.key, { bank: event.target.value })} /></ErpField>
        <ErpField label="شناسه صیادی"><ErpInput value={part.sayad} onChange={event => set(part.key, { sayad: event.target.value })} /></ErpField>
        <ErpPersianDateField label="سررسید چک" value={part.due} onChange={due => set(part.key, { due })} valueFormat="iso-date" required />
      </> : !resolution && <CustomerFeeFields inTomans context={context} fee={part.fee} feeLedgerId={part.feeLedgerId}
        label={`معین هزینه جزء ${index + 1}`} onFee={fee => set(part.key, { fee })} onLedger={feeLedgerId => set(part.key, { feeLedgerId })} />}
    </div>
  </ErpCard>)}
  {!resolution && !amounts.includes(null) && <p>جمع دریافت · {tomanMoney(amounts.reduce<bigint>((sum, value) => sum + (value ?? BigInt(0)), BigInt(0)))}</p>}
  <ErpButton label="افزودن ابزار دریافت" tone="neutral" onClick={() => onChange([...parts, newReceiptPart(crypto.randomUUID())])} /></div>;
}

export function CustomerFeeFields({ inTomans, context, fee, feeLedgerId, label, onFee, onLedger }: {
  inTomans?: boolean; context: CustomerFinanceContext; fee: string; feeLedgerId: string; label: string;
  onFee: (fee: string) => void; onLedger: (id: string) => void;
}) {
  return <>
        <ErpField label={inTomans ? 'کارمزد شرکت (تومان)' : 'کارمزد شرکت (ریال)'} hint="دریافت مشتری به مبلغ ناخالص ثبت می‌شود؛ کارمزد هزینه جداست."><FormattedNumberInput decimalScale={null} value={fee} onTextChange={next => onFee(next)} /></ErpField>
        {fee.trim() && <ErpField label="معین هزینه کارمزد" required><ErpSearchableSelect required aria-label={label} value={feeLedgerId} onChange={event => onLedger(event.target.value)}>
          <option value="">انتخاب معین</option>{context.accounts.filter(row => row.statementRole === 'EXPENSE' && row.partyRequirement !== 'REQUIRED' && row.financialAccountRequirement !== 'REQUIRED').map(row => <option key={row.id} value={row.id}>{row.code} · {row.titlePersian}</option>)}
        </ErpSearchableSelect></ErpField>}
  </>;
}
