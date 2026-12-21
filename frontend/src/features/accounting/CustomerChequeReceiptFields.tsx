'use client';

import { ErpField, ErpInput, ErpPersianDateField, ErpSearchableSelect, ErpSegmentedControl, ErpSummaryGrid } from '@/components/erp';
import { dateFa } from './accountingUi';
import { accountMoney, type CustomerAccount } from './customerAccountModel';
import { type ChequeReceiptDraft, emptyChequeReceipt, type chequeReceiptAccountOptions } from './customerFinanceDraft';

export default function CustomerChequeReceiptFields({ draft, onChange, candidates, financialId, onFinancialChange, options }: {
  draft: ChequeReceiptDraft;
  onChange: (draft: ChequeReceiptDraft) => void;
  candidates: NonNullable<CustomerAccount['chequeReceiptCandidates']>;
  financialId: string;
  onFinancialChange: (id: string) => void;
  options: ReturnType<typeof chequeReceiptAccountOptions>;
}) {
  const set = (patch: Partial<ChequeReceiptDraft>) => onChange({ ...draft, ...patch });
  const selected = candidates.find(row => row.id === draft.checkId);

  return <div className="space-y-4">
    <ErpSegmentedControl appearance="toolbar" mobileDensity="compact" value={draft.mode} options={[{ value: 'NEW', label: 'چک جدید' }, { value: 'EXISTING', label: 'چک موجود خزانه' }]}
      onChange={mode => onChange({ ...emptyChequeReceipt, mode, assetLedgerId: draft.assetLedgerId })} />
    {draft.mode === 'EXISTING' && <>
      <ErpField label="چک دریافت‌شده در خزانه" required>
        <ErpSearchableSelect required aria-label="چک دریافت‌شده در خزانه" value={draft.checkId} onChange={event => set({ checkId: event.target.value })}>
          <option value="">{candidates.length ? 'انتخاب چک' : 'چک قابل اتصال وجود ندارد'}</option>
          {candidates.map(row => <option key={row.id} value={row.id}>{row.serialNumber} · {row.bankName} · {accountMoney(row.amountRials)}</option>)}
        </ErpSearchableSelect>
      </ErpField>
      {selected && <ErpSummaryGrid columns={3} items={[
        { label: 'مبلغ چک', value: accountMoney(selected.amountRials) },
        { label: 'تاریخ تحویل', value: dateFa(selected.receivedAt) },
        { label: 'سررسید چک', value: dateFa(selected.dueAt) },
      ]} />}
    </>}
    <div className="grid gap-4 md:grid-cols-2">
      {draft.mode === 'NEW' && <>
        <ErpField label="شماره چک" required><ErpInput required value={draft.serialNumber} onChange={event => set({ serialNumber: event.target.value })} /></ErpField>
        <ErpField label="بانک چک" required><ErpInput required value={draft.bankName} onChange={event => set({ bankName: event.target.value })} /></ErpField>
        <ErpField label="شناسه صیادی"><ErpInput inputMode="numeric" value={draft.sayadId} onChange={event => set({ sayadId: event.target.value })} /></ErpField>
        <ErpPersianDateField persianDigits label="سررسید چک" value={draft.dueAt} onChange={dueAt => set({ dueAt })} valueFormat="iso-date" required />
      </>}
      <ErpField label="حساب مالی نگهداری چک" required>
        <ErpSearchableSelect required aria-label="حساب مالی نگهداری چک" value={financialId} onChange={event => onFinancialChange(event.target.value)}>
          <option value="">انتخاب حساب</option>{options.financialAccounts.map(row => <option key={row.id} value={row.id}>{row.titlePersian}</option>)}
        </ErpSearchableSelect>
      </ErpField>
      <ErpField label="معین اسناد دریافتنی نزد صندوق" required>
        <ErpSearchableSelect required aria-label="معین اسناد دریافتنی نزد صندوق" value={draft.assetLedgerId} onChange={event => set({ assetLedgerId: event.target.value })}>
          <option value="">انتخاب معین</option>{options.ledgerAccounts.map(row => <option key={row.id} value={row.id}>{row.code} · {row.titlePersian}</option>)}
        </ErpSearchableSelect>
      </ErpField>
    </div>
  </div>;
}
