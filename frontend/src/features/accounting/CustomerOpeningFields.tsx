'use client';
import { accountText } from './customerDisplay';
import { ErpButton, ErpCard, ErpDisclosure, ErpCheckbox, ErpField, ErpInput, ErpSearchableSelect } from '@/components/erp';
import { dateFa } from './accountingUi';
import { accountMoney, accountStatusLabels, type CustomerAccount } from './customerAccountModel';
import { newOpeningLine, type OpeningLineDraft } from './customerFinanceDraft';
export default function CustomerOpeningFields({ lines, onChange, account }: { lines: OpeningLineDraft[]; onChange: (lines: OpeningLineDraft[]) => void; account: CustomerAccount }) {
  const set = (key: string, patch: Partial<OpeningLineDraft>) => onChange(lines.map(line => line.key === key ? { ...line, ...patch } : line));
  return <div className="space-y-3">
    {account.openingChequeHistory?.map(check => <ErpDisclosure key={check.id}
      title={`چک ${check.serialNumber.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)])} · ${accountMoney(check.amountRials)} · در تاریخ مبنا ${accountStatusLabels[check.basis.status] ?? 'نیازمند بررسی'}`}>
      {check.events.map(event => <p key={event.sequence}>{dateFa(event.occurredAt)} · {accountStatusLabels[event.eventType] ?? 'رویداد چک'}
        {event.ledgerVoucherId && ` · دارای سند`}</p>)}
    </ErpDisclosure>)}
    {lines.map((line, index) => <ErpCard key={line.key} className="space-y-3 p-4">
    <div className="flex flex-wrap justify-between gap-3"><strong>قلم افتتاحیه {(index + 1).toLocaleString('fa-IR')}</strong>{lines.length > 1 && <ErpButton label="حذف قلم" tone="neutral" onClick={() => onChange(lines.filter(row => row.key !== line.key))} />}</div>
    <div className="grid gap-3 md:grid-cols-2">
      <ErpField label="جهت مانده" required><ErpSearchableSelect aria-label={`جهت قلم ${index + 1}`} value={line.kind} onChange={event => set(line.key, { kind: event.target.value as OpeningLineDraft['kind'], existingSourceIds: [], designate: false, usageConfirmed: false })}><option value="RECEIVABLE">بدهکار</option><option value="CREDIT">بستانکار</option></ErpSearchableSelect></ErpField>
      <ErpField label="مانده باز تأییدشده قلم (تومان)" required hint="مبلغ پرداخت‌شده قبلی را دوباره منظور نکنید."><ErpInput numberFormat="persian-money" required value={line.amount} onChange={event => { const next = event.target.value; set(line.key, { amount: next, usageConfirmed: false, designate: false }); }} /></ErpField>
      <ErpField label="فاکتور تطبیق‌شده"><ErpSearchableSelect aria-label={`فاکتور قلم ${index + 1}`} value={line.financialRecordId} onChange={event => { const record = account.financialRecords.find(row => row.id === event.target.value); set(line.key, { financialRecordId: event.target.value, designate: false, contractId: record?.contractId ?? '' }); }}>
        <option value="">فاقد انتساب / مدرک مستقل</option>{account.financialRecords.map(row => <option key={row.id} value={row.id}>{row.systemInvoiceNumber || 'رکورد بدون شماره فاکتور'} · {accountMoney(row.amount, row.currency)}</option>)}
      </ErpSearchableSelect></ErpField>
      <ErpField label="قرارداد مرتبط"><ErpSearchableSelect aria-label={`قرارداد قلم ${index + 1}`} value={line.contractId} onChange={event => set(line.key, { designate: false, contractId: event.target.value, financialRecordId: '' })}>
        <option value="">مستقل / نامنطبق</option>{account.contracts.map(row => <option key={row.id} value={row.id}>{accountText(row.contractNumber)} · {row.titlePersian}</option>)}
      </ErpSearchableSelect></ErpField>
      <ErpField label="مدرک تطبیق و شمول این قلم" required><ErpInput required value={line.reference} onChange={event => set(line.key, { reference: event.target.value })} /></ErpField>
    </div>
    {(account.openingSources ?? []).filter(row => row.kind === line.kind).map(row => <ErpCheckbox key={row.id} checked={line.existingSourceIds.includes(row.id)}
      label={`${row.description || 'قلم قطعی موجود'} · ${accountMoney(row.amountRials)} · تسویه قبلی ${accountMoney(row.priorSettlementRials ?? '0')} · در مبلغ این قلم منظور شده`}
      onChange={event => set(line.key, { usageConfirmed: false, designate: false, existingSourceIds: event.target.checked ? [...line.existingSourceIds, row.id] : line.existingSourceIds.filter(id => id !== row.id) })} />)}
    {line.kind === 'CREDIT' && <>
      <ErpCheckbox label="تسویه‌های قبلی و مانده مصرف‌نشده را با مدرک تطبیق دادم" checked={!!line.usageConfirmed}
        onChange={event => set(line.key, { usageConfirmed: event.target.checked, designate: false })} />
      {!line.usageConfirmed && <p className="text-sm sds-text-secondary">تا تأیید مصرف در بخش انتساب افتتاحیه، این مانده قابل تخصیص یا استرداد نیست.</p>}
      {line.usageConfirmed && line.contractId && <ErpCheckbox label="مانده این قلم را به قرارداد قطعی انتخاب‌شده اختصاص بده" checked={!!line.designate}
        onChange={event => set(line.key, { designate: event.target.checked })} />}
    </>}
  </ErpCard>)}<ErpButton label="افزودن قلم افتتاحیه" tone="neutral" onClick={() => onChange([...lines, newOpeningLine(crypto.randomUUID())])} /></div>;
}
