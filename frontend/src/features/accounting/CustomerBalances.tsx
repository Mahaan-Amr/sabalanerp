'use client';

import React, { useEffect, useState } from 'react';
import { ErpBadge, ErpButton, ErpCard, ErpDisclosure, ErpField, ErpInlineState, ErpInput,
  ErpPressable, ErpLoading, ErpMetricGrid, ErpPersianDateField, ErpSegmentedControl, ErpSummaryGrid } from '@/components/erp';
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
  original: string; remaining: string; allocated?: string; discount?: string;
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
  const cell = (part: Part) => <td className="p-2">
    <ErpPressable size="compact" variant={selected === part ? 'solid' : 'soft'}
      tone={part.endsWith('Paid') ? 'success' : 'danger'}
      className="w-full px-3 py-2 font-semibold" aria-expanded={selected === part}
      aria-label={parts[part] + '، ' + accountMoney(row[part])}
      onClick={() => select(selected === part ? undefined : part)}>
      {accountMoney(row[part])}
    </ErpPressable>
  </td>;
  return <div className="overflow-x-auto">
    <table className="w-full whitespace-nowrap text-center text-sm" aria-label="تفکیک تسویه قرارداد">
      <thead className="sds-text-secondary"><tr>
        {['وضعیت','مبلغ کل','تسویه‌شده','تسویه‌نشده'].map(label=><th key={label} scope="col" className="p-2">{label}</th>)}
      </tr></thead>
      <tbody>
        <tr><th scope="row">فاکتور شده</th><td>{sum('invoicedPaid','invoicedOpen')}</td>
          {cell('invoicedPaid')}{cell('invoicedOpen')}</tr>
        <tr><th scope="row">ارسال نشده</th><td>{sum('uninvoicedPaid','uninvoicedOpen')}</td>
          {cell('uninvoicedPaid')}{cell('uninvoicedOpen')}</tr>
      </tbody>
      <tfoot className="border-t border-[var(--sds-border-subtle)] font-bold"><tr>
        <th scope="row" className="p-3">جمع</th>
        <td>{accountMoney(String(BigInt(contractOpen(row)) + BigInt(row.invoicedPaid ?? '0') + BigInt(row.uninvoicedPaid ?? '0')))}</td>
        <td>{sum('invoicedPaid','uninvoicedPaid')}</td><td>{accountMoney(contractOpen(row))}</td>
      </tr></tfoot>
    </table>
  </div>;
}

function BalanceItem({ row, customerId, onNavigate, onEvidence, canEdit, canManage, canRefund, asOf }: Props & {
  row: BalanceRow; asOf: string;
}) {
  const [selected, select] = useState<Part>();
  const contract = row.kind === 'contract';
  const details = contract ? row.details.filter(detail => selected && detail.part === selected) : row.details;
  const navigate = asOf || !customerId || row.customerId !== customerId ? undefined : onNavigate;
  const debt = row.kind === 'invoice';
  const shared = row.kind === 'invoice' && new Set(row.details.map(detail => detail.invoiceId).filter(Boolean)).size > 1;
  const openShares = new Map(row.details.filter(detail => detail.openShare && detail.invoiceId)
    .map(detail => [detail.invoiceId, detail] as const));
  const debtActions = (target: BalanceRow) => navigate && debt && <>
    {canEdit && <ErpButton label="ثبت دریافت" onClick={() => navigate(target, 'receive')} />}
    {canEdit && <ErpButton label="تخصیص به فاکتور" onClick={() => navigate(target, 'allocate')} />}
    {canManage && row.kind === 'invoice' && target.invoiceId && <ErpButton label="ثبت تخفیف" onClick={() => navigate(target, 'discount')} />}
  </>;
  return <ErpDisclosure density="compact" title={
    <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {!customerId && <strong>{row.customerName}</strong>}
      <span className="min-w-0 break-words">{contract ? persianNumber(row.label) : row.label}
        {row.description && <span className="block text-xs sds-text-secondary">{row.description}</span>}
      </span>
      {!shared && row.kind !== 'contract' && row.contractNumber && <span>قرارداد {row.contractNumber}</span>}
      {row.at && <span className="text-xs sds-text-secondary">{dateFa(row.at)}</span>}
      {row.status && <ErpBadge tone="info">{row.status}</ErpBadge>}
      {contract ? <span className="ms-auto flex flex-wrap gap-x-5 gap-y-1">
        {[['مبلغ قرارداد',row.original],['مانده کل قرارداد',contractOpen(row)],['مانده ارسال‌نشده',row.remaining]].map(([label,value]) =>
          <span key={label} className="grid gap-1"><span className="text-xs sds-text-secondary">{label}</span>
            <strong>{accountMoney(value)}</strong></span>)}
      </span> : <strong className="ms-auto">{accountMoney(row.remaining)}</strong>}
    </span>
  }>
    <div className="space-y-3">
      {row.sourceKind === 'DISCOUNT' && !row.description?.includes('فقط برای فاکتور') && <p>فقط برای فاکتور فروش همین مشتری</p>}
      {contract ? <ContractBreakdown row={row} selected={selected} select={select} /> : <ErpSummaryGrid items={amounts(row)} columns={3} />}
      {contract && selected && <div role="status" className="flex items-center flex-wrap gap-3 text-sm">
        <strong>{selected === 'uninvoicedOpen' ? 'اقلام در انتظار ارسال' : selected === 'uninvoicedPaid' ? 'پیش‌دریافت‌های مصرف‌نشده' : parts[selected]}</strong>
        {!details.length && <span className="sds-text-secondary">{BigInt(row[selected] ?? '0') === BigInt(0) ? 'موردی وجود ندارد.' : 'جزئیات این مبلغ در دسترس نیست.'}</span>}
        {selected === 'uninvoicedOpen' && canEdit && navigate && <ErpButton label="تخصیص به قرارداد" size="compact" onClick={()=>navigate(row,'allocate')} />}
      </div>}
      {details.map((detail, index) => <div key={index} className="flex flex-wrap items-center gap-3 text-sm">
        <span>{contract ? persianNumber(detail.label) : detail.label}</span>
        {detail.at && <span>{dateFa(detail.at)}</span>}
        {detail.contractNumber && <span>قرارداد {persianNumber(detail.contractNumber)}</span>}
        {detail.amount != null && <strong>{accountMoney(detail.amount)}</strong>}
        {!asOf && customerId && onEvidence && detail.voucherId && <ErpButton label="مشاهده سند" tone="neutral"
          onClick={() => onEvidence(detail.voucherId!)} />}
        {selected === 'invoicedOpen' && detail.invoiceId && canEdit && navigate &&
          <ErpButton size="compact" label="تخصیص به فاکتور" onClick={()=>navigate({...row,kind:'invoice',invoiceId:detail.invoiceId},'allocate')} />}
        {detail.invoiceId && shared && openShares.get(detail.invoiceId) === detail && debtActions({ ...row, invoiceId: detail.invoiceId,
          contractId: detail.contractId, contractNumber: detail.contractNumber })}
      </div>)}
      <div className="flex flex-wrap gap-2">
        {!customerId && !asOf && <ErpButton label="حساب مشتری"
          href={`/dashboard/accounting/customer-accounts/${encodeURIComponent(row.customerId)}?view=balances&kind=${row.kind}`} />}
        {navigate && <>
          {canEdit && row.kind === 'contract' && <ErpButton label="ثبت دریافت" onClick={() => navigate(row, 'receive')} />}
          {!shared && debtActions(row)}
          {canEdit && row.kind === 'receipt' && <ErpButton label={row.sourceKind === 'RECEIPT' ? 'تخصیص وجه' : 'تخصیص اعتبار'} onClick={() => navigate(row, 'allocate')} />}
          {!shared && row.contractId &&
            <ErpButton label="مشاهده قرارداد" onClick={() => navigate(row, 'contract')} />}
          {canRefund && row.kind === 'receipt' && BigInt(refundable(row) ?? '0') > BigInt(0) &&
            <ErpButton label="استرداد" onClick={() => navigate(row, 'refund')} />}
        </>}
      </div>
    </div>
  </ErpDisclosure>;
}

export function BalanceResults({ report, kind, asOf, ...props }: Props & {
  report: Report; kind: Kind; asOf: string;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [query,setQuery]=useState('');
  const [offset,setOffset]=useState(0);
  const limit=25;
  const normalize=(text:string)=>text.replace(/[۰-۹٠-٩]/g,n=>String(n.charCodeAt(0)%16)).replace(/ي/g,'ی').replace(/ك/g,'ک').trim();
  const term=normalize(query);
  const rows = report.rows.filter(row => row.kind === kind && (!term || normalize([
    row.label,row.description,row.contractNumber,row.status,...row.details.flatMap(d=>[d.label,d.contractNumber]),
  ].join(' ')).includes(term)));
  const total = rows.reduce((sum, row) => sum + BigInt(row.remaining), BigInt(0));
  const receipts = rows.reduce((sum, row) => row.sourceKind === 'RECEIPT' ? sum + BigInt(row.remaining) : sum, BigInt(0));
  const combined = props.customerId && !term && !report.issues.length ? report.rows.reduce((sum, row) =>
    row.customerId === props.customerId && (row.kind === 'invoice' || row.kind === 'contract')
      ? sum + BigInt(row.remaining) : sum, BigInt(0)) : undefined;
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
    {needsAllocation && <ErpInlineState kind="stale"
      title="ماندهٔ گردش حساب صفر است، اما فاکتور باز و مبلغ تخصیص‌نیافته دارید."
      guidance="برای تسویهٔ فاکتور، مبلغ آزاد را دستی تخصیص دهید."
      action={props.canEdit && props.onReviewAllocation ? { label: 'بررسی تخصیص', onClick: props.onReviewAllocation } : undefined} />}
    <ErpField label="جستجو در شرح، شماره یا وضعیت">
      <ErpInput type="search" value={query} onChange={event=>{setQuery(event.target.value); setOffset(0);}} />
    </ErpField>
    {kind!=='contract' && report.issues.filter(issue=>issue.startsWith('برخی حساب‌های داخلی')).map(issue=>
      <ErpInlineState key={issue} kind="stale" title={issue} guidance={false} />)}
    {kind==='contract' && report.issues.length>0 && <ErpDisclosure density="compact"
      title={report.issues.length.toLocaleString('fa-IR')+' مورد نیازمند بررسی · مبالغ نامشخص در جمع نیامده‌اند'}>
      {report.issues.map(issue => <p key={issue}>{issue}</p>)}
    </ErpDisclosure>}
    {(rows.length > 0 || combined !== undefined) && <ErpMetricGrid label={title} items={[
        { label: kind === 'contract' ? 'جمع مانده ارسال‌نشده' : 'جمع مانده', value: accountMoney(total.toString()), tone: 'primary' },
        ...(combined !== undefined ? [{ label: 'جمع ماندهٔ فاکتورها و قراردادها', value: accountMoney(combined.toString()) }] : []),
        ...(kind === 'receipt' ? [{ label: 'جمع دریافت‌های آزاد', value: accountMoney(receipts.toString()) }] : []),
        { label: 'تعداد اقلام', value: rows.length.toLocaleString('fa-IR') },
        ...(!props.customerId ? [{ label: 'تعداد مشتریان', value: new Set(rows.map(row => row.customerId)).size.toLocaleString('fa-IR') }] : []),
      ]} />}
    {rows.length ? <>
      {report.canExport && props.canExport !== false && <div className="flex flex-wrap gap-2">
        <ErpButton label="خروجی پی‌دی‌اف" disabled={busy} onClick={() => void download('pdf')} />
        <ErpButton label="خروجی اکسل" disabled={busy} onClick={() => void download('xlsx')} />
      </div>}
      {failed && <ErpInlineState kind="error" title="ساخت خروجی انجام نشد" guidance="دوباره تلاش کنید." />}
      {rows.length>limit && <div className="flex items-center gap-3">
        <ErpButton label="قبلی" disabled={!offset} onClick={()=>setOffset(offset-limit)} />
        <span>{(offset+1).toLocaleString('fa-IR')} تا {Math.min(offset+limit,rows.length).toLocaleString('fa-IR')} از {rows.length.toLocaleString('fa-IR')}</span>
        <ErpButton label="بعدی" disabled={offset+limit>=rows.length} onClick={()=>setOffset(offset+limit)} />
      </div>}
      {rows.slice(offset,offset+limit).map(row => <BalanceItem key={JSON.stringify([row.customerId, row.kind, row.id])} row={row} asOf={asOf} {...props} />)}
    </> : <ErpInlineState kind="empty" title="در این گروه مانده بازی وجود ندارد" guidance={false} />}
  </div>;
}

function BalanceQuery({ search, asOf, kind, ...props }: Props & { search: string; asOf: string; kind: Kind }) {
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState('');
  const { customerId } = props;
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
        if (!signal.aborted) setReport(result);
      } catch (reason) {
        if (!signal.aborted) setError(accountingFailureMessage(reason, 'بارگیری گزارش کامل نشد.'));
      }
    }, search ? 300 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [customerId, asOf, search]);

  if (error) return <ErpInlineState kind="error" title={error} guidance="گزارش را به‌روزرسانی کنید." />;
  if (!report) return <ErpLoading />;
  return <BalanceResults key={kind} {...props} asOf={asOf} kind={kind} report={report} />;
}

export function CustomerBalances(props: Props) {
  const [search, setSearch] = useState('');
  const [asOf, setAsOf] = useState('');
  const [kind, setKind] = useState<Kind>(() => props.initialKind && Object.prototype.hasOwnProperty.call(categories, props.initialKind) ? props.initialKind as Kind : 'invoice');
  const [refresh, setRefresh] = useState(0);
  const query = props.customerId ? '' : search.trim();
  return <div dir="rtl" className="min-w-0 space-y-3">
    <div className="overflow-x-auto">
      <ErpSegmentedControl appearance="toolbar" mobileDensity="compact" value={kind} onChange={setKind}
        options={(Object.keys(categories) as Kind[]).map(value=>({value,label:categories[value]}))} />
    </div>
    <ErpCard className={'grid items-end gap-3 p-3 sm:grid-cols-2 '+(props.customerId?'':'xl:grid-cols-3')}>
      {!props.customerId && <ErpField label="جستجوی مشتری">
        <ErpInput type="search" value={search} onChange={event => setSearch(event.target.value)} />
      </ErpField>}
      <ErpPersianDateField valueFormat="iso-date" value={asOf} onChange={setAsOf}
        label="تا پایان روز تهران" placeholder="مانده فعلی" disableFutureDates />
      <div className="flex flex-wrap gap-2">
        {asOf && <ErpButton label="مانده فعلی" onClick={() => setAsOf('')} />}
        <ErpButton label="به‌روزرسانی" tone="neutral" onClick={() => setRefresh(previous => previous + 1)} />
      </div>
    </ErpCard>
    <BalanceQuery key={JSON.stringify([props.customerId, query, asOf, refresh, props.statementVersion])}
      {...props} search={query} asOf={asOf} kind={kind} />
  </div>;
}
