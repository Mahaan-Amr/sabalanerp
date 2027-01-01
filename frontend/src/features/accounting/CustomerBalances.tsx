'use client';

import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { FaSearch, FaFilter, FaFilePdf, FaFileExcel, FaMoneyBillWave, FaUniversity, FaCreditCard, FaMoneyCheckAlt,
  FaReceipt, FaPercent, FaTags, FaExchangeAlt, FaUndo, FaFileSignature, FaBookOpen, FaBalanceScale, FaTruckLoading,
  FaPlusCircle, FaTimes, FaSync, FaChevronDown, FaFileContract, FaFileInvoiceDollar, FaWallet } from 'react-icons/fa';
import React, { useEffect, useState } from 'react';
import { ErpBadge, ErpButton, ErpCard, ErpDisclosure, ErpField, ErpInlineState, ErpInput, ErpIconButton,
  ErpPressable, ErpLoading, ErpMetricGrid, ErpPersianDateField, ErpSegmentedControl } from '@/components/erp';
import { accountMoney } from './customerAccountModel';
import { accountingFailureMessage, dateFa } from './accountingUi';

const persianNumber = (text:string) => text.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
const parts = {
  invoicedPaid: 'فاکتورشده و تسویه‌شده', invoicedOpen: 'فاکتورشده و تسویه‌نشده',
  uninvoicedPaid: 'فاکتورنشده و تسویه‌شده', uninvoicedOpen: 'فاکتورنشده و تسویه‌نشده',
};
type Part = keyof typeof parts;
export type BalanceRow = {
  kind: 'invoice' | 'contract' | 'receipt';
  sourceKind?: 'RECEIPT' | 'PROJECT_RETURN' | 'DISCOUNT' | 'DISPATCH_CORRECTION' | 'TRANSFER' | 'CREDIT';
  description?: string;
  id: string; customerId: string; customerName: string; label: string;
  at?: string; contractId?: string; contractNumber?: string; invoiceId?: string;
  original: string; initialReceiptRials?: string; remaining: string; allocated?: string; discount?: string;
  credit?: string;
  totalOpen?: string; invoicedPaid?: string; invoicedOpen?: string; uninvoicedPaid?: string; uninvoicedOpen?: string;
  designated?: string; reserved?: string; refundable?: string; status?: string;
  details: { part?: Part; label: string; amount?: string; at?: string; contractId?: string;
    contractNumber?: string; voucherId?: string; invoiceId?: string; openShare?: boolean }[];
};

type Report = { rows: BalanceRow[]; issues: string[]; canExport: boolean };
type ReportPage = Report & { page: number; totalPages: number };

export async function readBalances(read: (page: number) => Promise<ReportPage>): Promise<Report> {
  const rows: BalanceRow[] = [];
  const issues = new Set<string>();
  let totalPages = 1;
  let canExport = true;
  for (let page = 1; page <= totalPages; page++) {
    const data = await read(page);
    if (data.page !== page || !Number.isSafeInteger(data.totalPages) || data.totalPages < 0 ||
        (page > 1 && data.totalPages !== totalPages)) throw new Error('صفحه‌بندی گزارش تغییر کرد.');
    totalPages = data.totalPages;
    rows.push(...data.rows);
    data.issues.forEach(issue => issues.add(issue));
    canExport = canExport && data.canExport === true;
  }
  return { rows, issues: Array.from(issues), canExport };
}

type Kind = BalanceRow['kind'];
const categories: Record<Kind, string> = {
  invoice: 'فاکتورهای تسویه‌نشده',
  contract: 'قراردادهای تسویه‌نشده',
  receipt: 'مبالغ باز تخصیص‌نیافته',
};
type Props = {
  customerId?: string;
  statementVersion?: number;
  refreshAccount?: () => void;
  netBalanceRials?: string;
  onReviewAllocation?: () => void;
  initialKind?: string | null;
  onEvidence?: (voucherId: string) => void;
  canEdit?: boolean;
  canManage?: boolean;
  canRefund?: boolean;
  canExport?: boolean;
  onNavigate?: (row: BalanceRow, action: 'allocate' | 'receive' | 'discount' | 'contract' | 'refund') => void;
};

export function balanceSourceKey(row: BalanceRow) {
  if (row.kind !== 'receipt' || !row.sourceKind) return undefined;
  return (row.sourceKind === 'RECEIPT' ? 'receipt:' : 'credit:') + row.id;
}

function refundable(row: BalanceRow) {
  return row.sourceKind === 'RECEIPT' || row.sourceKind === 'PROJECT_RETURN' ? row.refundable : undefined;
}

function amounts(row: BalanceRow) {
  const values: [string, string | undefined][] = [
    [row.sourceKind === 'RECEIPT' ? 'مبلغ مؤثر' : 'مبلغ اولیه', row.original],
    ['تخصیص از دریافت', row.allocated], ['سایر اعتبارها', row.credit],
    ['تخفیف', row.discount],
    ['اختصاص‌یافته مصرف‌نشده', row.designated], ['رزروشده', row.reserved],
    ['قابل استرداد', refundable(row)],
  ];
  return values.flatMap(([label, amount]) => amount == null ? [] : [{ label, value: accountMoney(amount) }]);
}

function contractOpen(row: BalanceRow) {
  return row.totalOpen ?? String(BigInt(row.remaining) + BigInt(row.invoicedOpen ?? '0'));
}

function ContractBreakdown({row, selected, select}: {
  row: BalanceRow; selected?: Part; select: (part?: Part) => void;
}) {
  const sum = (a: Part, b: Part) => accountMoney(String(BigInt(row[a] ?? '0') + BigInt(row[b] ?? '0')));
  const cell = (part: Part) => <td className="px-2 py-1">
    <ErpPressable size="compact" variant={selected === part ? 'solid' : 'ghost'}
      tone={part.endsWith('Paid') ? 'success' : 'danger'}
      className="inline-flex w-full items-center justify-center gap-2 px-2 py-1 font-semibold" aria-expanded={selected === part}
      aria-label={parts[part] + '، ' + accountMoney(row[part])}
      onClick={() => select(selected === part ? undefined : part)}>
      {accountMoney(row[part])}
      <FaChevronDown aria-hidden="true" className={'text-[10px] motion-safe:transition-transform ' + (selected === part ? 'rotate-180' : '')} />
    </ErpPressable>
  </td>;
  return <div className="overflow-x-auto">
    <table className="w-full whitespace-nowrap border-y border-[var(--sds-border-subtle)] text-center text-sm tabular-nums
      [&_tr>*+*]:border-s [&_tr>*+*]:border-[var(--sds-border-subtle)] [&_tr>*]:px-2" aria-label="تفکیک تسویه قرارداد">
      <thead className="sds-text-secondary text-xs"><tr>
        {['وضعیت','مبلغ کل','تسویه‌شده','تسویه‌نشده'].map(label=><th key={label} scope="col" className="p-2">{label}</th>)}
      </tr></thead>
      <tbody>
        <tr><th scope="row">فاکتور شده</th><td>{sum('invoicedPaid','invoicedOpen')}</td>
          {cell('invoicedPaid')}{cell('invoicedOpen')}</tr>
        <tr className="border-t border-[var(--sds-border-subtle)]"><th scope="row">ارسال نشده</th><td>{sum('uninvoicedPaid','uninvoicedOpen')}</td>
          {cell('uninvoicedPaid')}{cell('uninvoicedOpen')}</tr>
      </tbody>
      <tfoot className="border-t border-[var(--sds-border-subtle)] font-bold"><tr>
        <th scope="row" className="p-2">جمع</th>
        <td>{accountMoney(String(BigInt(contractOpen(row)) + BigInt(row.invoicedPaid ?? '0') + BigInt(row.uninvoicedPaid ?? '0')))}</td>
        <td>{sum('invoicedPaid','uninvoicedPaid')}</td><td>{accountMoney(contractOpen(row))}</td>
      </tr></tfoot>
    </table>
  </div>;
}

// Receipt labels can include a cheque number and payer after the source name.
const originStyles = new Map<string, [typeof FaReceipt, 'success' | 'info' | 'purple' | 'warning' | 'primary' | 'neutral']>([
  ['نقدی', [FaMoneyBillWave, 'success']], ['واریز بانکی', [FaUniversity, 'info']],
  ['کارت‌خوان', [FaCreditCard, 'primary']], ['چک', [FaMoneyCheckAlt, 'warning']],
  ['دریافت', [FaReceipt, 'neutral']], ['تخفیف مستقل', [FaPercent, 'purple']],
  ['تخفیف تسویه', [FaTags, 'purple']], ['اعتبار انتقالی', [FaExchangeAlt, 'info']],
  ['برگشت انتقال', [FaUndo, 'warning']], ['اصلاحیهٔ بستانکار', [FaFileSignature, 'info']],
  ['ماندهٔ افتتاحیه', [FaBookOpen, 'neutral']], ['تنظیم مانده', [FaBalanceScale, 'primary']],
  ['برگشت از فروش', [FaTruckLoading, 'warning']], ['ثبت بستانکاری', [FaPlusCircle, 'success']],
]);

function AmountOrigin({ label }: { label: string }) {
  const [source, ...details] = label.split(' · ');
  const [Icon, tone] = originStyles.get(source) ?? [FaReceipt, 'neutral'] as const;
  return <span className="inline-flex flex-wrap items-center gap-2">
    <ErpBadge tone={tone}><span className="inline-flex items-center gap-1.5"><Icon aria-hidden="true" />{source}</span></ErpBadge>
    {details.length > 0 && <span>{persianNumber(details.join(' · '))}</span>}
  </span>;
}

function BalanceItem({ row, customerId, onNavigate, onEvidence, canEdit, canManage, canRefund, asOf }: Props & {
  row: BalanceRow; asOf: string;
}) {
  const [selected, select] = useState<Part>();
  const contract = row.kind === 'contract';
  const navigate = asOf || !customerId || row.customerId !== customerId ? undefined : onNavigate;
  const debt = row.kind === 'invoice';
  const shared = row.kind === 'invoice' && new Set(row.details.map(detail => detail.invoiceId).filter(Boolean)).size > 1;
  // The heading already displays the single invoice balance. Keep all shared postings and evidence.
  const details = row.details.filter(detail => {
    if (contract) return selected && detail.part === selected;
    return !(debt && !shared && detail.openShare && !detail.voucherId &&
      detail.invoiceId === row.invoiceId && detail.contractId === row.contractId &&
      detail.amount === row.remaining && detail.at === row.at);
  });
  const DocumentIcon = contract ? FaFileContract : FaFileInvoiceDollar;
  const openShares = new Map(row.details.filter(detail => detail.openShare && detail.invoiceId)
    .map(detail => [detail.invoiceId, detail] as const));
  const debtActions = (target: BalanceRow) => navigate && debt && <>
    {canEdit && <ErpButton size="compact" label="ثبت دریافت" onClick={() => navigate(target, 'receive')} />}
    {canEdit && <ErpButton size="compact" label="تخصیص به فاکتور" onClick={() => navigate(target, 'allocate')} />}
    {canManage && row.kind === 'invoice' && target.invoiceId && <ErpButton size="compact" label="ثبت تخفیف" onClick={() => navigate(target, 'discount')} />}
  </>;
  return <ErpDisclosure density="compact" hoverEffect="shadow" title={
    <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {!customerId && <strong>{row.customerName}</strong>}
      <span className="min-w-0 break-words">{row.kind === 'receipt' ? <AmountOrigin label={row.label} /> :
          <ErpBadge tone={contract ? 'warning' : 'danger'}>
            <span className="inline-flex items-center gap-1.5"><DocumentIcon aria-hidden="true" />{persianNumber(row.label)}</span>
          </ErpBadge>}
        {row.description && <span className="block text-xs sds-text-secondary">{row.description}</span>}
      </span>
      {!shared && row.kind !== 'contract' && row.contractNumber && <span>قرارداد {persianNumber(row.contractNumber)}</span>}
      {row.at && <span className="text-xs sds-text-secondary">{dateFa(row.at)}</span>}
      {row.status && <ErpBadge tone="info">{row.status}</ErpBadge>}
      {contract ? <span className="ms-auto flex flex-wrap gap-x-5 gap-y-1">
        {[['مبلغ قرارداد',row.original],['مانده کل قرارداد',contractOpen(row)],['مانده ارسال‌نشده',row.remaining]].map(([label,value]) =>
          <span key={label} className="grid gap-1 border-s border-[var(--sds-border-default)] ps-3"><span className="text-xs sds-text-secondary">{label}</span>
            <strong>{accountMoney(value)}</strong></span>)}
      </span> : <span className="ms-auto flex flex-wrap items-center gap-2">
        {row.sourceKind === 'RECEIPT' && row.initialReceiptRials != null && <>
          <span className="text-xs sds-text-secondary">مبلغ اولیه دریافت</span>
          <strong className="me-2 border-e border-[var(--sds-border-default)] pe-3">{accountMoney(row.initialReceiptRials)}</strong>
        </>}
        <span className="text-xs sds-text-secondary">{row.kind === 'invoice' ? 'مانده فاکتور' : 'مانده تخصیص‌نیافته'}</span>
        <strong>{accountMoney(row.remaining)}</strong>
      </span>}
    </span>
  }>
    <div className="space-y-3">
      {row.sourceKind === 'DISCOUNT' && !row.description?.includes('فقط برای فاکتور') && <p>فقط برای فاکتور فروش همین مشتری</p>}
      {contract ? <ContractBreakdown row={row} selected={selected} select={select} /> :
        <dl className={'grid grid-cols-2 gap-y-3 border-y border-[var(--sds-border-subtle)] py-3 tabular-nums ' +
          (debt ? 'md:grid-cols-4' : 'sm:grid-cols-3 xl:grid-cols-5')}>
          {amounts(row).map(item => <div key={item.label} className="min-w-0 border-s-2 border-[var(--sds-border-default)] ps-3">
            <dt className="text-xs sds-text-secondary">{item.label}</dt>
            <dd className="mt-1 break-words text-sm font-bold">{item.value}</dd>
          </div>)}
        </dl>}
      {contract && selected && <div role="status" className="flex items-center flex-wrap gap-3 text-sm">
        <strong>{selected === 'uninvoicedOpen' ? 'اقلام در انتظار ارسال' : selected === 'uninvoicedPaid' ? 'پیش‌دریافت‌های مصرف‌نشده' : parts[selected]}</strong>
        {!details.length && <span className="sds-text-secondary">{BigInt(row[selected] ?? '0') === BigInt(0) ? 'موردی وجود ندارد.' : 'جزئیات این مبلغ در دسترس نیست.'}</span>}
        {selected === 'uninvoicedOpen' && canEdit && navigate && <ErpButton label="تخصیص به قرارداد" size="compact" onClick={()=>navigate(row,'allocate')} />}
      </div>}
      <div className="flex flex-wrap items-center justify-between gap-2">
      {details.map((detail, index) => <div key={index} className={'flex flex-wrap items-center gap-2 text-sm ' + (details.length > 1 ? 'w-full border-b border-[var(--sds-border-subtle)] pb-2' : '')}>
        <span>{persianNumber(detail.label)}</span>
        {detail.at && (!debt || shared || detail.at !== row.at) && <span className="text-xs sds-text-secondary">{dateFa(detail.at)}</span>}
        {detail.contractNumber && (shared || detail.contractNumber !== row.contractNumber) &&
          <span className="text-xs sds-text-secondary">قرارداد {persianNumber(detail.contractNumber)}</span>}
        {detail.amount != null && <strong>{accountMoney(detail.amount)}</strong>}
        {!asOf && customerId && onEvidence && detail.voucherId && <ErpButton size="compact" label="مشاهده سند" tone="neutral"
          onClick={() => onEvidence(detail.voucherId!)} />}
        {selected === 'invoicedOpen' && detail.invoiceId && canEdit && navigate &&
          <ErpButton size="compact" label="تخصیص به فاکتور" onClick={()=>navigate({...row,kind:'invoice',invoiceId:detail.invoiceId},'allocate')} />}
        {detail.invoiceId && shared && openShares.get(detail.invoiceId) === detail && debtActions({ ...row, invoiceId: detail.invoiceId,
          contractId: detail.contractId, contractNumber: detail.contractNumber })}
      </div>)}
      <div className="ms-auto flex flex-wrap items-center gap-2 empty:hidden">
        {!customerId && !asOf && <ErpButton size="compact" tone="neutral" label="حساب مشتری"
          href={`/dashboard/accounting/customer-accounts/${encodeURIComponent(row.customerId)}?view=balances&kind=${row.kind}`} />}
        {navigate && <>
          {canEdit && row.kind === 'contract' && <ErpButton size="compact" label="ثبت دریافت" onClick={() => navigate(row, 'receive')} />}
          {!shared && debtActions(row)}
          {canEdit && row.kind === 'receipt' && <ErpButton size="compact" label={row.sourceKind === 'RECEIPT' ? 'تخصیص وجه' : 'تخصیص اعتبار'} onClick={() => navigate(row, 'allocate')} />}
          {!shared && row.contractId &&
            <ErpButton size="compact" tone="neutral" label="مشاهده قرارداد" onClick={() => navigate(row, 'contract')} />}
          {canRefund && row.kind === 'receipt' && BigInt(refundable(row) ?? '0') > BigInt(0) &&
            <ErpButton size="compact" tone="neutral" label="استرداد" onClick={() => navigate(row, 'refund')} />}
        </>}
      </div>
      </div>
    </div>
  </ErpDisclosure>;
}

const overview = [
  { kind: 'invoice', tone: 'danger', Icon: FaFileInvoiceDollar },
  { kind: 'contract', tone: 'warning', Icon: FaFileContract },
  { kind: 'receipt', tone: 'success', Icon: FaWallet },
] as const;

export function CurrentBalances({ report, customerId, active, onSelect, panelId }: {
  report: Report; customerId: string; active: Kind | null; onSelect: (kind: Kind) => void; panelId: string;
}) {
  const totals = overview.map(card => {
    const rows = report.rows.filter(row => row.customerId === customerId && row.kind === card.kind);
    return { ...card, count: rows.length, amount: rows.reduce((sum, row) => sum + BigInt(row.remaining), BigInt(0)) };
  });
  return <section aria-label="مانده‌های فعلی" className="space-y-2">
    <h3 className="text-sm font-bold">مانده‌های فعلی</h3>
    <div className="grid gap-4 pt-2 md:grid-cols-3">
      {totals.map(({ kind, tone, Icon, amount, count }) =>
        <div key={kind} className="relative min-w-0">
          <ErpPressable tone={tone} variant={active === kind ? 'soft' : 'outline'}
            aria-expanded={active === kind} aria-controls={panelId}
            aria-label={categories[kind] + '، ' + accountMoney(amount.toString()) + '، تعداد ' + count.toLocaleString('fa-IR')}
            onClick={() => onSelect(kind)}
            style={{ borderRadius: 'var(--sds-radius-card)', boxShadow: active === kind ? 'inset 0 -3px currentColor' : undefined }}
            className="flex h-full w-full flex-col items-stretch justify-between gap-2 p-3 text-start">
            <span className="flex items-center gap-2 pe-5 text-xs font-medium">
              <span className="sds-tone-surface rounded-lg p-1.5"><Icon aria-hidden="true" /></span>
              {categories[kind]}
            </span>
            <span className="flex items-center justify-between gap-2">
              <strong className="min-w-0 break-words text-sm">{accountMoney(amount.toString())}</strong>
              <FaChevronDown aria-hidden="true" className={'shrink-0 text-xs motion-safe:transition-transform ' + (active === kind ? 'rotate-180' : '')} />
            </span>
          </ErpPressable>
          <span aria-hidden="true" className="pointer-events-none absolute -top-3 end-3">
            <ErpBadge tone={tone} variant="solid"><span className="sr-only">تعداد </span>{count.toLocaleString('fa-IR')}</ErpBadge>
          </span>
        </div>)}
    </div>
    {report.issues.length ? <ErpInlineState kind="stale" title="مانده‌های فعلی کامل نیستند"
      guidance="مبالغ نامشخص در کارت‌ها لحاظ نشده‌اند. موارد نیازمند بررسی را در گزارش قراردادهای فعلی ببینید." />
      : <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1 text-sm">
        <span>جمع ماندهٔ فاکتورها و قراردادها</span>
        <strong>{accountMoney((totals[0].amount + totals[1].amount).toString())}</strong>
      </div>}
  </section>;
}

const normalizeSearch = (text: string) => text.replace(/[۰-۹٠-٩]/g, n => String(n.charCodeAt(0) % 16))
  .replace(/ي/g, 'ی').replace(/ك/g, 'ک').trim();

export function matchesBalance(row: BalanceRow, query: string) {
  const term = normalizeSearch(query);
  if (!term) return true;
  const amount = term.replace(/[٬,،\s]/g, '').replace(/ریال$/, '');
  if (/^\d+$/.test(amount) && [row.initialReceiptRials, row.original, row.remaining]
    .some(value => value?.includes(amount))) return true;
  return normalizeSearch([row.label, row.description, row.contractNumber, row.status,
    ...row.details.flatMap(detail => [detail.label, detail.contractNumber])].join(' ')).includes(term);
}

export function BalanceResults({ report, kind, asOf, dateControls, onRefresh, ...props }: Props & {
  report: Report; kind: Kind; asOf: string; dateControls?: React.ReactNode; onRefresh?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showDate, setShowDate] = useState(false);
  const [query,setQuery]=useState('');
  const [offset,setOffset]=useState(0);
  const reduceMotion = useReducedMotion();
  const limit=25;
  const term = normalizeSearch(query);
  const rows = report.rows.filter(row => row.kind === kind && matchesBalance(row, term));
  const total = rows.reduce((sum, row) => sum + BigInt(row.remaining), BigInt(0));
  const receipts = rows.reduce((sum, row) => row.sourceKind === 'RECEIPT' ? sum + BigInt(row.remaining) : sum, BigInt(0));
  const title = categories[kind];
  const hasOpen = (group: Kind) => report.rows.some(row =>
    row.customerId === props.customerId && row.kind === group && BigInt(row.remaining) > BigInt(0));
  const needsAllocation = !asOf && props.customerId && props.netBalanceRials === '0' &&
    hasOpen('invoice') && hasOpen('receipt');
  async function download(format: 'xlsx' | 'pdf') {
    setBusy(true);
    setFailed(false);
    try {
      const { exportBalances } = await import('./customerBalanceExport');
      await exportBalances(format, title, asOf, rows);
    } catch {
      setFailed(true);
    } finally { setBusy(false); }
  }
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--sds-border-subtle)] pb-1">
      <div className="grid gap-1">
        <strong className="text-sm">{title}</strong>
        {props.customerId && <div className="flex flex-wrap gap-3 text-xs sds-text-secondary">
      {(term || asOf) && <span>{term ? 'نتایج جستجو' : 'گزارش تاریخی'}{asOf && ' تا ' + dateFa(asOf)} · {rows.length.toLocaleString('fa-IR')} مورد · جمع مانده {accountMoney(total.toString())}</span>}
      {kind === 'receipt' && rows.length > 0 && <span>جمع دریافت‌های آزاد · {accountMoney(receipts.toString())}</span>}
    </div>}
      </div>
      <div role="group" aria-label="ابزار گزارش" data-balance-tools="" className="flex flex-wrap items-center">
        {props.customerId && <ErpIconButton icon={FaSearch} label={showSearch ? 'بستن جستجو' : 'جستجوی گزارش'}
          tone={showSearch || term ? 'primary' : 'neutral'} onClick={() => setShowSearch(!showSearch)} />}
        {dateControls && <ErpIconButton icon={FaFilter} label={showDate ? 'بستن فیلتر تاریخ' : 'فیلتر تاریخ'}
          tone={showDate || asOf ? 'primary' : 'neutral'} onClick={() => setShowDate(!showDate)} />}
        {onRefresh && <ErpIconButton icon={FaSync} label="به‌روزرسانی" onClick={onRefresh} />}
        {report.canExport && props.canExport !== false && <>
          <ErpIconButton label="خروجی پی‌دی‌اف" icon={FaFilePdf} tone="danger" disabled={busy || !rows.length} onClick={() => void download('pdf')} />
          <ErpIconButton label="خروجی اکسل" icon={FaFileExcel} tone="success" disabled={busy || !rows.length} onClick={() => void download('xlsx')} />
        </>}
      </div>
    </div>
    {(showSearch || !props.customerId) && <ErpField label="جستجو در شرح، شماره، مبلغ یا وضعیت">
      <ErpInput autoFocus={showSearch} type="search" value={query} onChange={event=>{setQuery(event.target.value); setOffset(0);}} />
    </ErpField>}
    {!showSearch && term && props.customerId && <ErpButton icon={FaTimes} size="compact" label={'حذف جستجو · ' + query}
      onClick={() => {setQuery(''); setOffset(0);}} />}
    {showDate && dateControls}
    {needsAllocation && <ErpInlineState kind="stale"
      title="ماندهٔ گردش حساب صفر است، اما فاکتور باز و مبلغ تخصیص‌نیافته دارید."
      guidance="برای تسویهٔ فاکتور، مبلغ آزاد را دستی تخصیص دهید."
      action={props.canEdit && props.onReviewAllocation ? { label: 'بررسی تخصیص', onClick: props.onReviewAllocation } : undefined} />}
    {kind!=='contract' && report.issues.filter(issue=>issue.startsWith('برخی حساب‌های داخلی')).map(issue=>
      <ErpInlineState key={issue} kind="stale" title={issue} guidance={false} />)}
    {kind==='contract' && report.issues.length>0 && <ErpDisclosure density="compact"
      title={report.issues.length.toLocaleString('fa-IR')+' مورد نیازمند بررسی · مبالغ نامشخص در جمع نیامده‌اند'}>
      {report.issues.map(issue => <p key={issue}>{issue}</p>)}
    </ErpDisclosure>}
    {!props.customerId && rows.length > 0 && <ErpMetricGrid label={title} items={[
        { label: kind === 'contract' ? 'جمع مانده ارسال‌نشده' : 'جمع مانده', value: accountMoney(total.toString()), tone: 'primary' },
        ...(kind === 'receipt' ? [{ label: 'جمع دریافت‌های آزاد', value: accountMoney(receipts.toString()) }] : []),
        { label: 'تعداد اقلام', value: rows.length.toLocaleString('fa-IR') },
        { label: 'تعداد مشتریان', value: new Set(rows.map(row => row.customerId)).size.toLocaleString('fa-IR') },
      ]} />}
    {rows.length ? <>
      {failed && <ErpInlineState kind="error" title="ساخت خروجی انجام نشد" guidance="دوباره تلاش کنید." />}
      {rows.length>limit && <div className="flex items-center gap-3">
        <ErpButton label="قبلی" disabled={!offset} onClick={()=>setOffset(offset-limit)} />
        <span>{(offset+1).toLocaleString('fa-IR')} تا {Math.min(offset+limit,rows.length).toLocaleString('fa-IR')} از {rows.length.toLocaleString('fa-IR')}</span>
        <ErpButton label="بعدی" disabled={offset+limit>=rows.length} onClick={()=>setOffset(offset+limit)} />
      </div>}
      {rows.slice(offset,offset+limit).map((row, index) => <motion.div
        key={JSON.stringify([row.customerId, row.kind, row.id])}
        initial={reduceMotion || !props.customerId ? false : { opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18, delay: Math.min(index, 6) * 0.035 }}>
        <BalanceItem row={row} asOf={asOf} {...props} />
      </motion.div>)}
    </> : <ErpInlineState kind="empty" title="در این گروه مانده بازی وجود ندارد" guidance={false} />}
  </div>;
}

function BalanceQuery({ search, asOf, customerId, version, children }: {
  version?: number;
  search: string; asOf: string; customerId?: string;
  children: (report: Report | undefined, status: React.ReactNode, failed: boolean) => React.ReactNode;
}) {
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const { default: api } = await import('@/lib/api');
        const result = await readBalances(async page => {
          const response = await api.get('/accounting/ledger/customer-balances', {
            params: { all:true, customerId, asOf: asOf || undefined, page, pageSize: 50, search: search || undefined },
            signal,
          });
          return response.data.data;
        });
        if (!signal.aborted) { setReport(result); setError(''); }
      } catch (reason) {
        if (!signal.aborted) { setReport(undefined); setError(accountingFailureMessage(reason, 'بارگیری گزارش کامل نشد.')); }
      }
    }, search ? 300 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [customerId, asOf, search, version]);

  return <>{children(report, error
    ? <ErpInlineState kind="error" title={error} guidance="گزارش را به‌روزرسانی کنید." />
    : !report ? <ErpLoading /> : null, Boolean(error))}</>;
}

export function CustomerBalances(props: Props) {
  const [search, setSearch] = useState('');
  const [asOf, setAsOf] = useState('');
  const [kind, setKind] = useState<Kind>(() => props.initialKind && Object.prototype.hasOwnProperty.call(categories, props.initialKind) ? props.initialKind as Kind : 'invoice');
  const [refresh, setRefresh] = useState(0);
  const [expanded, setExpanded] = useState(true);
  const panelId = React.useId();
  const reduceMotion = useReducedMotion();
  function selectReport(next: Kind) {
    setExpanded(next !== kind || !expanded);
    setKind(next);
  }
  const query = props.customerId ? '' : search.trim();
  const tabs = (
    <div className="overflow-x-auto">
      <ErpSegmentedControl appearance="toolbar" mobileDensity="compact" value={kind} onChange={next => { setKind(next); setExpanded(true); }}
        options={(Object.keys(categories) as Kind[]).map(value=>({value,label:categories[value]}))} />
    </div>
  );
  const refreshReport = props.refreshAccount ?? (() => setRefresh(previous => previous + 1));
  const controls = (includeRefresh: boolean) => (
    <ErpCard className={'grid items-end gap-3 p-3 sm:grid-cols-2 '+(props.customerId?'':'xl:grid-cols-3')}>
      {!props.customerId && <ErpField label="جستجوی مشتری">
        <ErpInput type="search" value={search} onChange={event => setSearch(event.target.value)} />
      </ErpField>}
      <ErpPersianDateField valueFormat="iso-date" value={asOf} onChange={setAsOf}
        label="تا پایان روز تهران" placeholder="مانده فعلی" disableFutureDates />
      <div className="flex flex-wrap gap-2">
        {asOf && <ErpButton label="مانده فعلی" onClick={() => setAsOf('')} />}
        {includeRefresh && <ErpButton label="به‌روزرسانی" tone="neutral" onClick={refreshReport} />}
      </div>
    </ErpCard>
  );
  const results = (report: Report | undefined, status: React.ReactNode, failed = false) => report
    ? <BalanceResults key={kind} {...props} asOf={asOf} kind={kind} report={report}
        dateControls={props.customerId ? controls(false) : undefined}
        onRefresh={props.customerId ? refreshReport : undefined} />
    : <>{status}{props.customerId && failed && controls(true)}</>;
  const key = JSON.stringify([props.customerId, query, refresh]);
  const filtered = <BalanceQuery version={props.statementVersion} key={key + asOf} customerId={props.customerId} search={query} asOf={asOf}>
    {results}
  </BalanceQuery>;
  const customerId = props.customerId;
  return <div dir="rtl" className="min-w-0 space-y-3">
    {customerId ? <BalanceQuery version={props.statementVersion} key={key} customerId={customerId} search="" asOf="">
      {(current, status, failed) => <>
        {current ? <CurrentBalances customerId={customerId} report={current} active={expanded ? kind : null}
          onSelect={selectReport} panelId={panelId} /> : <>{status}{failed && tabs}</>}
        <div id={panelId} aria-hidden={current && !expanded ? true : undefined}>
          <AnimatePresence initial={false}>
            {(!current || expanded) && <motion.div key="report" className="space-y-3"
              initial={{ height: 0, opacity: 0, overflow: 'hidden' }}
              animate={{ height: 'auto', opacity: 1, transitionEnd: { overflow: 'visible' } }}
              exit={{ height: 0, opacity: 0, overflow: 'hidden', pointerEvents: 'none' }}
              transition={{ duration: reduceMotion ? 0 : 0.22, ease: 'easeOut' }}>
              <motion.div key={kind} initial={reduceMotion ? false : { opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }}>
                {asOf ? filtered : current ? results(current, null) : failed && controls(true)}
              </motion.div>
            </motion.div>}
          </AnimatePresence>
        </div>
      </>}
    </BalanceQuery> : <>{tabs}{controls(true)}{filtered}</>}
  </div>;
}
