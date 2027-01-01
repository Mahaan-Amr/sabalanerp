'use client';

import moment from 'moment-jalaali';
import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useParams, useSearchParams } from 'next/navigation';
import { FaCalendarAlt, FaArrowUp, FaArrowDown, FaTruck, FaClock, FaChevronLeft, FaFileContract, FaFileInvoiceDollar, FaWallet, FaEye, FaFileExcel, FaFilePdf, FaMoneyBillWave, FaSync } from 'react-icons/fa';
import { accountText, evidenceText, movementCaption } from '@/features/accounting/customerDisplay';
import { CustomerReferences } from '@/features/accounting/CustomerReferences';
import scope from '@/features/accounting/customerFinanceScope.module.css';
import { customerAccountHistory } from '@/features/accounting/customerAccountHistory';
import { customerOverview, rialText, type OverviewCard } from '@/features/accounting/customerOverview';
import { contractBalances, type ContractBalanceRow } from '@/features/accounting/customerAssigned';
import { balanceSourceKey, CustomerBalances } from '@/features/accounting/CustomerBalances';
import { Discounts, PendingDepartures, SaleActions, SaleDocuments } from '@/features/accounting/CustomerStatementTrips';
import type { InvoiceRelease } from '@/features/accounting/customerAssigned';
import { ErpCheckbox, ErpIconButton, ErpSelect, ErpPressable, ErpBadge, ErpButton, ErpCard, ErpDisclosure, ErpEmptyState, ErpField, ErpInlineState, ErpInput, ErpPersianDateField, ErpSection, ErpSegmentedControl, ErpSheet, ErpSummaryGrid, ErpPage, type ErpAction } from '@/components/erp';
import { accountingAPI } from '@/lib/api';
import { accountingFailureMessage, dateFa, StatusBadge } from '@/features/accounting/accountingUi';
import { contractLifecycleLabel } from '@/features/sales/contractLifecyclePresentation';
import { customerFinanceChanged, accountBalanceLabel, accountMoney, accountOperationLabels, accountStatusLabels, allocatableChequeReceipts, scopedChequeOperation, freeReceiptRials, refundableReceiptRials, type AccountOperationKind, type CustomerAccount } from '@/features/accounting/customerAccountModel';
import { cancellationBlocker, operationBlocker, relatedReceiptDocuments } from '@/features/accounting/customerReceiptCancellation';
import CustomerContractTerms from '@/features/accounting/CustomerContractTerms';
import CustomerPostedItems from '@/features/accounting/CustomerPostedItems';
import { recordForPostedItem } from '@/features/accounting/customerPostedLinks';
import { balanceFilters, customerBalanceEntries, type BalanceFilter } from '@/features/accounting/customerBalanceEntries';
import CustomerDiscountFlow from '@/features/accounting/CustomerDiscountFlow';
import CustomerAccountOperationFlow from '@/features/accounting/CustomerAccountOperationFlow';
import AccountingLedgerEvidence from '@/features/accounting/AccountingLedgerEvidence';
import { CommercialReconciliation } from '@/features/accounting/CustomerReconciliation';
import CustomerAccountAnalytics, { AccountMeasures } from '@/features/accounting/CustomerAccountAnalytics';
import CustomerReceiptTrace from '@/features/accounting/CustomerReceiptTrace';
import CustomerCollections, { collectionDay, collectionReminder } from '@/features/accounting/CustomerCollections';
import CustomerAllocationWorkspace from '@/features/accounting/CustomerAllocationWorkspace';

type Tab = 'balances' | 'collections' | 'overview' | 'allocation' | 'items' | 'contracts' | 'records' | 'receipts' | 'statement' | 'analytics';
function ContractBalance({row,review}:{row:ContractBalanceRow|undefined;review:boolean}) {
  if (!row) return review ? <ErpBadge tone="warning">مانده مالی نیازمند بررسی است</ErpBadge> : null;
  return <div className="mt-4 space-y-2">
    <ErpSummaryGrid columns={4} items={[
      {label:'ارزش در انتظار خروج',value:accountMoney(String(row.goods))},
      {label:'مانده فاکتورهای باز',value:accountMoney(String(row.invoices))},
      {label:'پیش‌دریافت مصرف‌نشده',value:accountMoney(String(row.designated))},
      {label:'مانده مالی قرارداد',value:accountMoney(String(row.balance)),
        hint:row.surplus>BigInt(0) ? 'مازاد پیش‌دریافت '+accountMoney(String(row.surplus)) : undefined},
    ]}/>
    {row.pending && <ErpBadge tone="warning">مبلغ خروج در انتظار ثبت در این مانده لحاظ نشده است</ErpBadge>}
  </div>;
}

function AccountCards<T>({ items, render, empty }: { items: T[]; render: (item: T, index: number) => ReactNode; empty: string }) {
  const [page, setPage] = useState(1);
  if (!items.length) return <ErpEmptyState title={empty} />;
  const current = Math.min(page, Math.ceil(items.length / 15));
  return <div className="space-y-3">{items.slice((current - 1) * 15, current * 15).map(render)}
    {items.length > 15 && <div className="flex flex-wrap items-center justify-between gap-3"><span className="text-sm sds-text-secondary">صفحه {current.toLocaleString('fa-IR')} از {Math.ceil(items.length / 15).toLocaleString('fa-IR')}</span><div className="flex gap-2">
      <ErpButton label="قبلی" tone="neutral" disabled={current === 1} onClick={() => { setPage(current - 1); window.scrollTo({ top: 0, behavior: "smooth" }); }} /><ErpButton label="بعدی" tone="neutral" disabled={current * 15 >= items.length} onClick={() => { setPage(current + 1); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
    </div></div>}</div>;
}
const overviewStyle = {
  finalized: { tone: 'info', Icon: FaFileContract },
  netReceipts: { tone: 'success', Icon: FaMoneyBillWave },
  exited: { tone: 'purple', Icon: FaFileInvoiceDollar },
  unpaid: { tone: 'danger', Icon: FaClock },
  unassigned: { tone: 'primary', Icon: FaWallet },
} as const;

function AccountHistory({ account, open, busy }: { account: CustomerAccount; open: (id:string) => void; busy:boolean }) {
  const [all, setAll] = useState(false);
  const rows = customerAccountHistory(account);
  return <ErpSection title="تاریخچه" actions={rows.length > 5 ? [{
    label: all ? 'نمایش پنج مورد اخیر' : 'مشاهده همه', onClick: () => setAll(!all),
  }] : []}>
    <div role="region" aria-label="تاریخچه حساب">
      <AccountCards key={String(all)} items={all ? rows : rows.slice(0,5)} empty="هنوز رویدادی ثبت نشده است" render={row =>
        <div key={row.id} role="article" className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
          <div className="min-w-0 flex-1 break-words">
            <strong>{accountText(row.title)}</strong>
            <p className="mt-1 text-xs sds-text-secondary">{dateFa(row.at)} · {new Date(row.at).toLocaleTimeString('fa-IR', { timeZone:'Asia/Tehran', hour:'2-digit', minute:'2-digit' })}</p>
            {row.detail && <p className="mt-1 text-xs sds-text-secondary">{accountText(row.detail)}</p>}
          </div>
          {row.amount && <strong className="tabular-nums">{row.amount}</strong>}
          {row.voucher && account.capabilities.canViewEvidence &&
            <ErpButton label="مشاهده سند" tone="neutral" disabled={busy} onClick={() => open(row.voucher!)} />}
        </div>} />
    </div>
  </ErpSection>;
}

export default function CustomerAccountDetailPage() {
  const { user } = useAuth();
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const accountId = decodeURIComponent(params.id);
  const [data, setData] = useState<CustomerAccount>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string>();
  const [tab, setTab] = useState<Tab>('overview');
  const tabRail = useRef<HTMLElement>(null);
  useEffect(() => {
    const rail = tabRail.current;
    const active = rail?.querySelector<HTMLElement>('button[aria-pressed="true"]');
    if (!rail || !active) return;
    const reveal = () => {
      const bounds = rail.getBoundingClientRect();
      const item = active.getBoundingClientRect();
      if (item.left < bounds.left || item.right > bounds.right) {
        rail.scrollLeft += (item.left + item.right - bounds.left - bounds.right) / 2;
      }
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(rail);
    observer.observe(active);
    return () => observer.disconnect();
  }, [tab, !!data]);
  const [detailKey, setDetailKey] = useState<string>();
  const detailAnchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!detailKey) return;
    detailAnchor.current?.focus({ preventScroll:true });
    detailAnchor.current?.scrollIntoView({ block:'start' });
  }, [detailKey]);
  useEffect(() => { setDetailKey(undefined); }, [accountId]);
  const [search, setSearch] = useState('');
  const [operation, setOperation] = useState<{ kind: Exclude<AccountOperationKind, 'ALLOCATION'>; allocationId?: string; initialReceiptId?: string; initialRefundSource?: string; targets?:string[]; invoiceRelease?:InvoiceRelease }>();
  const [statementVersion,bumpStatement] = useState(0);
  const [allocationSource, setAllocationSource] = useState<{ keys: string[]; targets?:string[]; exclusive?: boolean; revision: number }>();
  const [exporting, setExporting] = useState(false);
  const [evidence, setEvidence] = useState<{ id: string; details: unknown }>();
  const evidenceRequest = useRef(0);
  const [evidencePending, setEvidenceLoading] = useState(false);
  const evidenceLoading = evidencePending || !data?.capabilities.canViewEvidence;
  const [settlementPending,setSettlementPending]=useState(false);
  const [settlementId,setSettlementId]=useState<string>();
  const [discountOpen, setDiscountOpen] = useState(false);
  const [operationsOpen, setOperationsOpen] = useState(false);
  const [itemId, setItemId] = useState<string>();
  const [itemSearch, setItemSearch] = useState('');
  const [itemFilter, setItemFilter] = useState<BalanceFilter>('all');
  const sequence = useRef(0);
  const intakeOpened = useRef(false);
  const load = useCallback(async (afterSave = false) => {
    const request = ++sequence.current;
    setLoading(true); setError(null);
    try { const response = await accountingAPI.getCustomerWorkspace(accountId); if (request === sequence.current) {
        const fresh: CustomerAccount = response.data.data;
        setData(fresh);
        bumpStatement(value => value + 1);
        if (!afterSave && !intakeOpened.current && searchParams.get('receipt') === 'new') {
          intakeOpened.current = true;
          if (fresh.capabilities.canManageTreasury) setOperation({ kind: 'RECEIPT' });
          else setError('مجوز ثبت دریافت مشتری ندارید.');
        }
        return fresh;
      } }
    catch (reason) { if (request === sequence.current) setError(afterSave ? 'بازخوانی مانده‌ها پس از ثبت انجام نشد.' : accountingFailureMessage(reason, 'پرونده مالی مشتری بارگیری نشد.')); }
    finally { if (request === sequence.current) setLoading(false); }
  }, [accountId, searchParams]);
  useEffect(() => { intakeOpened.current = false; setData(undefined); setSettlementId(undefined); setTab(searchParams.get('view')==='balances' ? 'balances' : searchParams.get('tab') === 'allocation' || searchParams.get('variant') === 'A' ? 'allocation' : 'overview'); setAllocationSource(undefined); setSuccess(undefined); setOperation(undefined); setItemId(undefined); setDiscountOpen(false); setOperationsOpen(false); evidenceRequest.current++; setEvidenceLoading(false); setEvidence(undefined); setSearch(''); setItemSearch(''); setItemFilter('all'); void load(); return () => { sequence.current++; }; }, [load, searchParams]);
  // A guard may confirm a trip on another workstation. Re-read only visible
  // accounts and never let this background response supersede a user command.
  useEffect(() => {
    if (!data || loading || operation || evidence || discountOpen || operationsOpen || itemId) return;
    let active=true, busy=false;
    const sync = async () => {
      if (busy || document.visibilityState !== 'visible') return;
      const version=sequence.current;
      busy=true;
      try {
        const response=await accountingAPI.getCustomerWorkspace(accountId);
        if (!active || sequence.current!==version) return;
        const fresh:CustomerAccount=response.data.data;
        if (customerFinanceChanged(data, fresh)) {
          setData(fresh);
          bumpStatement(value=>value+1);
        }
      } catch {
        if (active && sequence.current===version) setError('بازخوانی اطلاعات مالی انجام نشد. حساب را به‌روز کنید.');
      } finally { busy=false; }
    };
    const timer=window.setInterval(sync, tab === 'balances' || tab === 'statement' ? 10000 : 30000);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus',sync);
    return ()=>{active=false;document.removeEventListener('visibilitychange',sync);window.clearInterval(timer);window.removeEventListener('focus',sync);};
  },[accountId,tab,data,loading,operation,evidence,discountOpen,operationsOpen,itemId]);
  const download = async (format: 'pdf' | 'xlsx' | 'print', range?: StatementRange) => {
    if (!data?.profile || exporting) return;
    setExporting(true); setError(null);
    try {
      const response = await accountingAPI.exportCustomerStatement(data.profile.id, format === 'print' ? 'pdf' : format, range?.asOf ?? new Date().toISOString(), range);
      const url = window.URL.createObjectURL(response.data); const anchor = document.createElement('a');
      if(format==='print'){
        const frame=document.createElement('iframe');
        frame.title='چاپ گردش حساب'; frame.hidden=true; frame.src=url;
        frame.onload=()=>frame.contentWindow?.print();
        document.body.append(frame);
        setTimeout(()=>{frame.remove();window.URL.revokeObjectURL(url);},120000);
        return;
      }
      anchor.href = url; anchor.download = `${range?.detailed?"ریزگردش":"گردش حساب"}-${data.displayName}.${format}`; anchor.click(); window.URL.revokeObjectURL(url);
    } catch (reason) { setError(accountingFailureMessage(reason, 'خروجی صورتحساب ساخته نشد.')); }
    finally { setExporting(false); }
  };
  const openOperation = (kind: AccountOperationKind, allocationId?: string) => {
    setOperationsOpen(false); setSuccess(undefined);
    if (kind === 'ALLOCATION') { setTab('allocation'); return; }
    setOperation({ kind, allocationId });
  };
  const refreshAllocation = async () => {
    const request = ++sequence.current;
    const response = await accountingAPI.getCustomerWorkspace(accountId);
    if (request !== sequence.current) throw new Error('بازخوانی تازه‌تری برای این پرونده در جریان است.');
    setData(response.data.data); bumpStatement(v=>v+1); setError(null);
  };
  const openEvidence = async (voucherId: string) => {
    if (!data?.capabilities.canViewEvidence) return;
    const request = ++evidenceRequest.current;
    setEvidenceLoading(true); setError(null);
    try { const response = await accountingAPI.getLedgerVoucherEvidence(voucherId, 'بررسی سند و مستندات از پرونده مالی مشتری'); if (request === evidenceRequest.current) setEvidence({ id: voucherId, details: response.data.data }); }
    catch (reason) { if (request === evidenceRequest.current) setError(accountingFailureMessage(reason, 'سند و مستندات بارگیری نشد.')); }
    finally { if (request === evidenceRequest.current) setEvidenceLoading(false); }
  };
  const operationAction = (kind: AccountOperationKind) => {
    let reason = data && !scopedChequeOperation(kind, data.chequeLifecycleWrites, data.receipts) ? operationBlocker(kind, data) : undefined;
    if (data && !reason && kind === 'CANCEL_RECEIPT') {
      const blockers = data.receipts.map(row => cancellationBlocker(row, data.treasuryChecks));
      if (!blockers.length) reason = 'دریافت قطعی برای لغو وجود ندارد.';
      else if (blockers.every(Boolean)) reason = Array.from(new Set(blockers)).join(' ');
    }
    if (data && kind === 'OPENING' && (data.openingReview || data.activityItems.some(row => row.sourceKind === 'OPENING')))
      reason = 'افتتاحیه این مشتری قبلاً ثبت شده است.';
    return { label: accountOperationLabels[kind], onClick: () => openOperation(kind), disabled: !!reason, title: reason };
  };
  const operations: ErpAction[] = data ? [
    ...(data.sourceKind !== 'PARTNER' && data.capabilities.canReviewDispatch ? [{ label:'تخفیف مشتری',
      onClick:()=>{setOperationsOpen(false);setDiscountOpen(true);} }] : []),
    ...(data.sourceKind!=='PARTNER' && data.capabilities.canRefund && data.capabilities.canReverseSettlement ? [operationAction('TRANSFER'), ...(data.activityItems.some(row => row.sourceKind === 'TRANSFER_OUT' && !row.transferReversed) ? [operationAction('REVERSE_TRANSFER')] : [])] : []),
    ...(data.capabilities.canRefund ? [{ label: accountOperationLabels.REFUND, onClick: () => openOperation('REFUND') }, operationAction('REVERSE_REFUND')] : []),
    ...(data.capabilities.canManageTreasury ? (['ALLOCATION', 'CORRECT_RECEIPT', ...(data.capabilities.canReverseSettlement ? ['CANCEL_RECEIPT'] : []), 'RESOLVE_RECEIPT', 'CHECK_DEPOSIT', 'CHECK_REPLACE', 'CHECK_SETTLE', 'CHECK_ENDORSE', 'CHECK_RECIPIENT_RETURN'] as AccountOperationKind[]).map(operationAction) : []),
    ...(data.capabilities.canManageAccount ? (['DEBIT', 'CREDIT', ...(data.sourceKind==='PARTNER'?[]:['OPENING']), 'SET_BALANCE', ...(data.openingReview ? ['ATTRIBUTION' as const] : [])] as AccountOperationKind[]).map(operationAction) : []),
  ] : [];
  const contractName = (id: string | null) => data?.contracts.find(row => row.id === id)?.contractNumber || (id ? 'قرارداد تاریخی' : 'مستقل از قرارداد');
  const contractLink = (id: string | null): ErpAction[] => id ? [{ label: 'رسیدگی مالی قرارداد', icon: FaEye, href: `/dashboard/accounting/contracts/${id}` }] : [];
  const cards = data ? customerOverview(data) : [];
  const selectedCard = cards.find(card => card.key === detailKey && card.tab === tab);
  const openCard = (card: OverviewCard) => {
    setSearch(''); setItemSearch(''); setItemFilter(card.key === 'unpaid' ? 'open' : card.key === 'unassigned' ? 'free' : 'all');
    setTab(card.tab); setDetailKey(card.key);
  };
  const balanceList = data && tab === 'items' && <AccountCards key={itemFilter + itemSearch} items={customerBalanceEntries(data, itemFilter, itemSearch)}
          empty="قلمی پیدا نشد" render={({ key, item, title, label, amount, at, detail, overdue, voucher }) =>
          <ErpCard key={key} className="space-y-3 p-4" tone={overdue ? 'danger' : 'neutral'}>
            <div className="flex flex-wrap justify-between gap-3">
              <div className="min-w-0"><strong className="break-words">{accountText(title)}</strong>
                <p className="mt-1 text-sm sds-text-secondary">{accountText(label)} · {dateFa(at)}</p>
              </div>
              <strong>{item && 'مانده '}{accountMoney(amount)}</strong>
            </div>
            {detail && <p className="break-words text-sm sds-text-secondary">{accountText(detail)}</p>}
            {item && <div className="flex flex-wrap items-center justify-between gap-2">
              <span>مبلغ اولیه {accountMoney(item.originalRials)}</span>
              <ErpButton label="جزئیات بدهی / اعتبار" tone="neutral" onClick={() => setItemId(item.id)} />
            </div>}
            {voucher && data.capabilities.canViewEvidence && <ErpButton label="مشاهده سند" tone="neutral" disabled={evidenceLoading} onClick={() => void openEvidence(voucher)} />}
          </ErpCard>} />;
  const chequeReceipts = data ? allocatableChequeReceipts(data) : [];
  const today = collectionDay();
  const balances = data && tab === 'contracts' ? contractBalances(data) : undefined;
  const settlement = settlementId && data?.dispatchTrips?.flatMap(trip=>trip.postings).find(row=>row.id===settlementId);
  const reminder = data && collectionReminder(data, today);
  return <ErpPage appearance="glass" title={data?.displayName || 'پرونده مالی مشتری'} backHref="/dashboard/accounting/customer-accounts"
    headerDetails={data && <div className="flex flex-wrap items-center gap-2"><ErpBadge tone={data.customer?.trustCategory === 'SPECIAL' ? 'purple' : 'neutral'}>{data.sourceKind==='PARTNER' ? 'حساب داخلی همکار' : data.customer?.trustCategory === 'SPECIAL' ? 'مشتری خاص' : data.customer ? 'مشتری عادی' : 'هویت تاریخی'}</ErpBadge>
      {data.customer?.cardDeletedAt && <ErpBadge tone="neutral">پرونده تاریخی</ErpBadge>}<span>{data.customer?.workNumber || data.customer?.homeNumber}</span></div>}
    >
    {loading && <ErpInlineState kind="empty" title="در حال بارگیری پرونده مالی…" />}
    {error && <ErpInlineState kind="error" title={error} action={{ label: 'تلاش دوباره', onClick: () => void load() }} />}
    {data && !data.capabilities.canViewEvidence && ['receipts', 'statement', 'items', 'contracts', 'records'].includes(tab) &&
      <ErpInlineState kind="permission" title="مشاهدهٔ سند و مستندات به دسترسی مدیریت حسابداری نیاز دارد." />}
    {success && <ErpInlineState kind="success" title={success} />}
    {/* Refresh keeps mounted drafts and their unresolved command identities. */}
    {data && <>
      <div className="flex flex-wrap gap-2">
        {tab !== 'statement' && data.capabilities.canManageTreasury && <><ErpButton label="ثبت دریافت" icon={FaMoneyBillWave} tone="success" variant="solid" onClick={() => openOperation('RECEIPT')} /><ErpButton label="تخصیص به بدهی" onClick={() => openOperation('ALLOCATION')} /></>}
        {tab !== 'statement' && (operations.length > 0 || data.capabilities.canExport) && <ErpButton label="سایر عملیات" tone="neutral" onClick={() => setOperationsOpen(true)} />}
        <ErpButton label="به‌روزرسانی" icon={FaSync} tone="neutral" onClick={() => void load()} />
      </div>
      {reminder && tab !== 'statement' && tab !== 'collections' && <ErpInlineState kind="stale" title={reminder}
        action={{ label: 'پیگیری وصول', onClick: () => setTab('collections') }} />}
      <nav className={scope.tabs} aria-label="بخش‌های حساب مشتری" ref={tabRail}>
      <ErpSegmentedControl appearance="toolbar" mobileDensity="compact" value={tab} onChange={next => { if (detailKey) setItemFilter("all"); setDetailKey(undefined); setTab(next); }} options={[
        {value:'overview',label:'خلاصه'}, {value:'allocation',label:'تخصیص'}, {value:'items',label:'بدهی و اعتبار'}, {value:'receipts',label:'دریافت‌ها و چک‌ها'},
        {value:'contracts',label:'قراردادها',count:data.contracts.length,countTone:'neutral'}, {value:'records',label:'رکوردها و دریافتنی‌ها',count:data.financialRecords.length,countTone:'neutral'},
        {value:'statement',label:'گردش حساب'}, {value:'balances',label:'مانده‌ها'}, {value:'analytics',label:'تحلیل'}, {value:'collections',label:'پیگیری وصول'},
      ]} />
      </nav>
      {selectedCard && <div ref={detailAnchor} tabIndex={-1} className="scroll-mt-24">
        <ErpSection title={selectedCard.label} actions={[{ label:'بازگشت به خلاصه', onClick:() => { setItemFilter('all'); setDetailKey(undefined); setTab('overview'); } }]}>
          <div className="mb-3 flex flex-wrap gap-3"><strong>{selectedCard.value}</strong></div>
          {<AccountCards key={selectedCard.key} items={selectedCard.rows} empty="ردیفی برای این شاخص ثبت نشده است" render={row =>
            <ErpCard key={row.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="min-w-0"><strong className="break-words">{accountText(row.label)}</strong>
                <p className="text-sm sds-text-secondary">{dateFa(row.at)}{row.contractId && selectedCard.key !== 'finalized' && ' · ' + contractName(row.contractId)}</p>
              </div>
              <strong>{rialText(row.amountRials)}</strong>
              {row.voucherId && data.capabilities.canViewEvidence && <ErpButton label="مشاهده سند" tone="neutral" disabled={evidenceLoading} onClick={() => void openEvidence(row.voucherId!)} />}
              {row.contractId && selectedCard.key === 'finalized' && <ErpButton label="مشاهده قرارداد" href={`/dashboard/accounting/contracts/${row.contractId}`} tone="neutral" />}
            </ErpCard>} />}
        </ErpSection>
      </div>}
      <div hidden={tab !== 'allocation' && tab !== 'overview'}>
        {tab === 'allocation' && data.capabilities.canManageTreasury && chequeReceipts.length > 0 && <div className="mb-4">
          <ErpButton label="تخصیص دریافت چکی" onClick={() => openOperation('ALLOCATE_CHEQUE')} />
        </div>}
        <CustomerAllocationWorkspace key={JSON.stringify([accountId, user?.id, data.capabilities.canManageTreasury])} accountId={accountId} account={data} onRefresh={refreshAllocation}
          onReviewAllocation={tab === 'overview' ? () => setTab('allocation') : undefined}
          onReviewExits={id=>{setDetailKey('exit:'+(id || 'all'));setTab('records');}} sourceSelection={allocationSource} /></div>
      {tab === 'collections' && <CustomerCollections key={accountId} account={data} today={today} save={async plan => {
        const profileId = data.profile!.id;
        const response = await accountingAPI.recordCustomerCollection(profileId, plan);
        setData(current => current?.profile?.id === profileId ? { ...current, collections: response.data.data } : current);
      }} />}
      {(tab === 'overview' || tab === 'records' || (tab === 'statement' && !data.profile)) &&
        <CommercialReconciliation rows={data.reconciliation?.commercial} />}
      {tab === 'balances' && <CustomerBalances key={accountId} refreshAccount={() => void load()} statementVersion={statementVersion}
        netBalanceRials={data.netBalanceRials} onReviewAllocation={() => setTab('allocation')}
        customerId={data.profile?.id ?? accountId} initialKind={searchParams.get('kind')} onEvidence={data.capabilities.canViewEvidence ? openEvidence : undefined} canEdit={data.capabilities.canManageTreasury} canManage={!!data.capabilities.canReviewDispatch}
        canRefund={data.capabilities.canRefund} canExport={data.capabilities.canExport}
        onNavigate={(row,action)=>{
          setError(null);
          if(action==='contract'){
            setSearch(data.contracts.find(c=>c.id===row.contractId)?.contractNumber || '');
            setTab('contracts'); return;
          }
          const sourceKey = balanceSourceKey(row);
          if(action==='refund' && data.capabilities.canRefund && sourceKey){
            setOperation({kind:'REFUND',initialRefundSource:sourceKey}); return;
          }
          if(action==='discount' && data.capabilities.canReviewDispatch){
            if(row.invoiceId && data.dispatchTrips?.some(t=>t.postings.some(p=>p.id===row.invoiceId))) setSettlementId(row.invoiceId);
            else setError('فاکتور در پرونده پیدا نشد. پرونده را به‌روز کنید.');
            return;
          }
          if(!data.capabilities.canManageTreasury) return;
          const targets=row.kind==='receipt'?undefined:row.kind==='contract'?['advance:'+row.contractId]:
            data.openItems.filter(i=>i.kind==='RECEIVABLE' && BigInt(i.remainingRials)>BigInt(0) &&
              (row.invoiceId ? i.invoiceId===row.invoiceId || i.correctionInvoiceId===row.invoiceId : i.id===row.id)).map(i=>i.id);
          if(targets && !targets.length){setError('ماندهٔ باز در پرونده پیدا نشد. پرونده را به‌روز کنید.');return;}
          if(action==='receive') setOperation({kind:'RECEIPT',targets});
          if(action==='allocate'){
            setAllocationSource(prev=>({keys:sourceKey ? [sourceKey] : [],targets,exclusive:true,revision:(prev?.revision??0)+1}));
            setTab('allocation');
          }
        }}/>}
      {settlement && data.capabilities.canReviewDispatch && <ErpSheet open presentation="modal" appearance="form"
        pending={settlementPending} title={'تخفیف تسویه · قرارداد '+accountText(contractName(settlement.contractId))} onClose={()=>setSettlementId(undefined)}>
        <Discounts pending={settlementPending} onPendingChange={setSettlementPending} posting={settlement} manage remaining={data.openItems.reduce((sum,i)=>
          (i.invoiceId===settlement.id || i.correctionInvoiceId===settlement.id) && i.kind==='RECEIVABLE'?sum+BigInt(i.remainingRials):sum,BigInt(0))}
          refresh={async()=>{await refreshAllocation();setSettlementId(undefined);}}/>
      </ErpSheet>}
      {tab === 'analytics' && <CustomerAccountAnalytics account={data} openEvidence={openEvidence} evidenceLoading={evidenceLoading} />}
      {tab === 'items' && <>
        <ErpField label="جستجوی بدهی و اعتبار"><ErpInput type="search" value={itemSearch} onChange={event => setItemSearch(event.target.value)} placeholder="فاکتور یا قرارداد" /></ErpField>
        <ErpSegmentedControl appearance="toolbar" mobileDensity="compact" value={itemFilter} onChange={setItemFilter} options={[...balanceFilters]} />
        <ErpSummaryGrid columns={3} items={(data.measures ?? []).filter(metric => ['free','designated','reserved'].includes(metric.key))
          .map(metric => ({ label: metric.label, value: metric.amountRials === null ? 'نامشخص' : accountMoney(metric.amountRials) }))} />
        {balanceList}
      </>}
      {tab === 'overview' && <>
        <ErpSection title="اطلاعات حساب">
          <div role="group" aria-label="شاخص‌های حساب" className="grid grid-cols-2 gap-2 xl:grid-cols-5">
            {cards.map(card => {
              const { tone, Icon } = overviewStyle[card.key];
              return <ErpPressable key={card.key} tone={tone} variant="outline" aria-label={card.label}
                style={{ borderRadius: 'var(--sds-radius-card)' }}
                className="flex min-w-0 flex-col items-stretch justify-between gap-2 p-3 text-start last:col-span-2 xl:last:col-span-1" onClick={() => openCard(card)}>
                <span className="flex items-center gap-2 text-xs font-medium">
                  <span className="sds-tone-surface rounded-lg p-1.5"><Icon aria-hidden="true" /></span>
                  {card.label}
                  <FaChevronLeft aria-hidden="true" className="ms-auto shrink-0 text-[10px]" />
                </span>
                <strong className="sds-text-primary break-words text-sm tabular-nums">{card.value}</strong>
              </ErpPressable>;
            })}
          </div>
        </ErpSection>
        <CustomerContractTerms contracts={data.contracts} />
        <AccountHistory key={accountId} account={data} busy={evidenceLoading} open={openEvidence} />
        {data.openingReview && <ErpDisclosure title="افتتاحیه بررسی‌شده"><ErpSummaryGrid items={[
          { label: 'تاریخ مبنا', value: dateFa(data.openingReview.basisAt) }, { label: 'مانده کل تأییدشده', value: accountMoney(data.openingReview.totalRials) },
          { label: 'خالص انتقال', value: accountMoney(data.openingReview.transferRials) }, { label: 'زمان ثبت بررسی', value: dateFa(data.openingReview.createdAt) },
        ]} />{data.openingReview.evidence.review.lines.map(line => <p key={line.key} className="text-sm">{line.reference} · {accountMoney(line.amountRials)}
          {line.designate && ' · اختصاص‌یافته به قرارداد'}{data.pendingOpeningLines?.includes(line.key) && ' · در انتظار بررسی مصرف در انتساب افتتاحیه'}</p>)}
          {(data.openingAttributions?.length ?? 0) > 0 && <ErpDisclosure title="سابقه تطبیق انتساب"><div className="space-y-3">{data.openingAttributions?.map(row => <p key={row.id} className="text-sm">{dateFa(row.createdAt)} · {contractName(row.contractId)} · {row.reason} · {row.reference}</p>)}</div></ErpDisclosure>}</ErpDisclosure>}
        {data.credit && data.customer?.trustCategory === 'SPECIAL' && <ErpSection title="اعتبار مشتری خاص"><ErpSummaryGrid columns={3} items={[
          { label: 'سقف اعتبار', value: data.credit.limitRials === null ? 'نامحدود' : accountMoney(data.credit.limitRials) }, { label: 'اعتبار مصرف‌شده', value: accountMoney(data.credit.usedRials) },
          { label: 'اعتبار قابل استفاده', value: data.credit.availableRials === null ? 'نامحدود' : accountMoney(data.credit.availableRials) },
        ]} /></ErpSection>}
      </>}
      {tab === 'contracts' && <ErpSection title="قراردادهای مشتری"><ErpField label="جستجوی قرارداد"><ErpInput type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="شماره یا عنوان قرارداد" /></ErpField>
        <div className="mt-4"><AccountCards key={search} items={data.contracts.filter(row => `${accountText(row.contractNumber)} ${row.titlePersian}`.includes(search))} empty="قراردادی پیدا نشد" render={row => <ErpCard key={row.id} className="p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><strong>قرارداد {accountText(row.contractNumber)}</strong><p className="mt-1 text-sm sds-text-secondary">{row.titlePersian} · {dateFa(row.createdAt)}</p></div><div className="flex flex-wrap gap-2"><StatusBadge status={row.status} label={contractLifecycleLabel(row)} />{row.isInactive && <ErpBadge tone="neutral">غیرفعال</ErpBadge>}</div></div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><strong>{accountMoney(row.totalAmount, row.currency)}</strong><ErpButton label="مشاهده قرارداد و امور مالی" icon={FaEye} href={`/dashboard/accounting/contracts/${row.id}`} tone="neutral" /></div>
          <ContractBalance row={balances?.rows.get(row.id)} review={!!row.advance?.needsReview || (!!row.currentFinal && !row.advance)} />
          {BigInt(row.customerCreditAmountRials) > BigInt(0) && <p className="mt-3 text-sm sds-text-secondary">بخش اعتباری: {accountMoney(row.customerCreditAmountRials)} · وعده پرداخت {dateFa(row.customerCreditPromisedDate)}</p>}
          <CustomerPostedItems account={data} items={data.activityItems.filter(item => item.contractId === row.id)} title={`اقلام قطعی قرارداد ${accountText(row.contractNumber)}`} onEvidence={id => void openEvidence(id)} evidenceLoading={evidenceLoading} />
        </ErpCard>} /></div></ErpSection>}
      {tab === 'records' && <>
        <PendingDepartures focusExit={detailKey?.startsWith('exit:') ? detailKey.slice(5) : undefined} key={accountId} account={data} refresh={refreshAllocation}/>
        {data.dispatchTrips?.some(trip=>trip.postings.length>0) && <ErpSection title="عملیات فاکتورهای خروج">
          <AccountCards items={data.dispatchTrips.flatMap(trip=>trip.postings)} empty="فاکتور خروج ثبت نشده است"
            render={posting=><SaleActions key={posting.id} account={data} invoiceId={posting.id} refresh={refreshAllocation}
              receive={targets=>setOperation({kind:'RECEIPT',targets})}
              allocate={targets=>{setAllocationSource(current=>({keys:[],exclusive:true,targets,revision:(current?.revision??0)+1}));setTab('allocation');}}
              release={(allocationId,invoiceRelease)=>setOperation({kind:'REVERSE_ALLOCATION',allocationId,invoiceRelease})}/>} />
        </ErpSection>}
        <ErpSection title="رکوردهای مالی قراردادها" description="مبلغ و وضعیت اصلی صورتحساب حفظ می‌شود؛ اقلام دفتر مالی و تخصیص‌های مرتبط زیر همان رکورد نمایش داده می‌شوند."><AccountCards items={data.financialRecords} empty="رکورد مالی ثبت نشده است" render={row => <ErpCard key={row.id} className="p-4"><div className="flex flex-wrap justify-between gap-3"><strong>{accountStatusLabels[row.kind] || 'رکورد مالی'} {accountText(row.systemInvoiceNumber)}</strong><StatusBadge status={row.status} label={accountStatusLabels[row.status] || 'وضعیت نامشخص'} /></div><ErpSummaryGrid columns={3} items={[{ label: 'مبلغ', value: accountMoney(row.amount, row.currency) }, { label: 'قرارداد', value: contractName(row.contractId) }, { label: 'ثبت', value: dateFa(row.createdAt) }]} /><div className="mt-3 flex gap-2">{contractLink(row.contractId).map(action => <ErpButton key={action.label} {...action} tone="neutral" />)}</div><CustomerPostedItems account={data} items={data.activityItems.filter(item => recordForPostedItem(data, item)?.id === row.id)} title={`اقلام قطعی فاکتور ${accountText(row.systemInvoiceNumber, 'بدون شماره')}`} onEvidence={id => void openEvidence(id)} evidenceLoading={evidenceLoading} /></ErpCard>} /></ErpSection>
        <CustomerPostedItems account={data} items={data.activityItems.filter(item => !recordForPostedItem(data, item))} title="اقلام قطعی بدون انتساب دقیق به فاکتور" onEvidence={id => void openEvidence(id)} evidenceLoading={evidenceLoading} />
        <ErpSection title="سوابق دریافتنی عملیاتی" description="این سوابق با اقلام قطعی دفتر مالی بالا جمع نمی‌شوند."><AccountCards items={data.receivables} empty="رکورد عملیاتی جداگانه‌ای ثبت نشده است" render={row => <ErpCard key={row.id} className="p-4"><div className="flex flex-wrap justify-between gap-3"><strong>{contractName(row.contractId)}</strong><StatusBadge status={row.status} label={accountStatusLabels[row.status] || 'وضعیت نامشخص'} /></div><ErpSummaryGrid columns={3} items={[{ label: 'مانده', value: accountMoney(row.remainingAmount, row.currency) }, { label: 'دریافت‌شده', value: accountMoney(row.paidAmount, row.currency) }, { label: 'سررسید', value: dateFa(row.dueDate) }]} /><div className="mt-3"><ErpButton label="رسیدگی دریافتنی" href={`/dashboard/accounting/receivables?recordId=${row.id}`} tone="neutral" /></div></ErpCard>} /></ErpSection>
      </>}
      {tab === 'receipts' && <>
        <CustomerReceiptTrace account={data} onAllocate={receiptId => {
          if (chequeReceipts.some(row => row.id === receiptId)) { setOperation({ kind: 'ALLOCATE_CHEQUE', initialReceiptId: receiptId }); return; }
          setAllocationSource(current => ({ keys: [`receipt:${receiptId}`], revision: (current?.revision || 0) + 1 })); openOperation('ALLOCATION'); }} onItem={setItemId} onEvidence={id => void openEvidence(id)} evidenceLoading={evidenceLoading} />
        {Boolean(data.receiptHistory?.length) && <ErpSection title="سابقه دریافت‌های تطبیق‌شده"><AccountCards items={data.receiptHistory || []} empty="" render={row => <ErpCard key={row.id} className="space-y-3 p-4">
          <strong>دریافت {dateFa(row.occurredAt)} · تطبیق {dateFa(row.resolutionOccurredAt)}</strong><ErpSummaryGrid items={[{ label: 'مبلغ اولیه', value: accountMoney(row.amountRials) }, { label: 'مبلغ مؤثر هنگام تطبیق', value: accountMoney(row.effectiveAmountRials) }]} />
          <ErpButton label="سند دریافت اولیه" tone="neutral" onClick={() => void openEvidence(row.postedVoucherId)} disabled={evidenceLoading} />
          {row.adjustments.map(adjustment => <ErpDisclosure key={adjustment.id} title={`${adjustment.reason} · ${accountMoney(adjustment.deltaRials)}`}><p>{accountText(adjustment.reference)} · {dateFa(adjustment.occurredAt)}</p><ErpButton label="سند اصلاح قبلی" tone="neutral" onClick={() => void openEvidence(adjustment.ledgerVoucherId)} disabled={evidenceLoading} /></ErpDisclosure>)}
        </ErpCard>} /></ErpSection>}
        <ErpSection title="دریافت‌های قطعی"><AccountCards items={data.receipts} empty="دریافت قطعی ثبت نشده است" render={row => <ErpCard key={row.id} className="p-4"><div className="flex flex-wrap justify-between gap-3"><strong>{accountStatusLabels[row.componentKind ?? 'BANK'] || 'دریافت'} {dateFa(row.occurredAt)}</strong><strong>{accountMoney(row.effectiveAmountRials ?? row.amountRials)}</strong></div>{row.payerName && <p>پرداخت‌کننده واقعی · {row.payerName}</p>}<div className="mt-3"><ErpSummaryGrid columns={3} items={[{ label: 'مبلغ اولیه', value: accountMoney(row.amountRials) }, { label: 'مبلغ مؤثر', value: accountMoney(row.effectiveAmountRials ?? row.amountRials) }, { label: 'تخصیص فعال', value: accountMoney(row.allocatedRials) }, { label: 'استرداد', value: accountMoney(row.refundedRials) }, { label: 'اعتبار آزاد', value: accountMoney(freeReceiptRials(row)) }, { label: 'قابل استرداد نقدی', value: accountMoney(refundableReceiptRials(row)) }]} /></div>
          {(row.adjustments?.length ?? 0) > 0 && <ErpDisclosure title="سابقه اصلاح و نتیجه ابزار"><div className="space-y-3">{row.adjustments?.map(adjustment => <div key={adjustment.id}><p className="text-sm">{dateFa(adjustment.occurredAt)} · {accountMoney(adjustment.deltaRials)} · {adjustment.reason} · {accountText(adjustment.reference)}</p>{adjustment.kind === 'CANCEL_RECEIPT' && row.componentKind === 'BANK' && <CustomerReferences values={{'سند لغو':adjustment.ledgerVoucherId}} />}<ErpButton label={adjustment.kind === 'CANCEL_RECEIPT' ? 'سند برگشت دریافت' : 'سند اصلاح'} tone="neutral" onClick={() => void openEvidence(adjustment.ledgerVoucherId)} disabled={evidenceLoading} /></div>)}</div></ErpDisclosure>}
          {row.allocations.length > 0 && <div className="mt-3"><ErpDisclosure title="سابقه تخصیص"><div className="space-y-3">{row.allocations.map(allocation => <div key={allocation.id} className="flex flex-wrap items-center justify-between gap-3"><div><span>{dateFa(allocation.createdAt)} · {accountMoney(allocation.lines.reduce((sum, line) => sum + BigInt(line.amountRials), BigInt(0)).toString())}</span><p className="text-xs sds-text-secondary">{allocation.reversedAt ? `برگشت در ${dateFa(allocation.reversedAt)}` : 'تخصیص فعال'}</p>{allocation.lines.map(line => { const item = data.activityItems.find(item => item.id === line.openItemId); const record = item ? recordForPostedItem(data, item) : undefined; return <p key={line.openItemId} className="mt-2 text-sm">{contractName(item?.contractId || null)} · {record ? `فاکتور ${record.systemInvoiceNumber || 'بدون شماره'}` : accountText(item?.invoiceNumber,'قلم تاریخی')} · سهم {accountMoney(line.amountRials)}</p>; })}</div>{!allocation.reversedAt && !allocation.lines.some(line => data.activityItems.some(item => item.id === line.openItemId && item.sourceKind === 'TRANSFER_OUT')) && data.capabilities.canReverseSettlement && <ErpButton label="برگشت تخصیص" tone="warning" onClick={() => openOperation('REVERSE_ALLOCATION', allocation.id)} />}</div>)}</div></ErpDisclosure></div>}
        </ErpCard>} /></ErpSection>
        <ErpSection title="استردادها"><AccountCards items={data.refunds} empty="استردادی ثبت نشده است" render={row => <ErpCard key={row.id} className="space-y-3 p-4"><strong>{accountMoney(row.amountRials)}</strong><p>{dateFa(row.occurredAt)}</p><ErpButton label="سند استرداد" tone="neutral" onClick={() => void openEvidence(row.postedVoucherId)} disabled={evidenceLoading} />{row.reversalVoucherId && <ErpButton label="سند برگشت استرداد" tone="neutral" onClick={() => void openEvidence(row.reversalVoucherId!)} disabled={evidenceLoading} />}</ErpCard>} /></ErpSection><ErpSection title="تخصیص بستانکاری مستقل"><AccountCards items={data.creditAllocations ?? []} empty="اعتبار مستقلی تخصیص نیافته است" render={row => <ErpCard key={row.id} className="p-4"><div className="flex flex-wrap items-center justify-between gap-3"><p>{dateFa(row.occurredAt)} · {accountMoney(row.lines.reduce((sum, line) => sum + BigInt(line.amountRials), BigInt(0)).toString())} · {row.reversedAt ? 'برگشت‌شده' : 'تخصیص فعال'}</p>{!row.reversedAt && data.capabilities.canReverseSettlement && (row.reversalAvailable
          ? <ErpButton label="برگشت تخصیص اعتبار" tone="warning" onClick={() => openOperation('REVERSE_ALLOCATION', row.id)} />
          : <ErpBadge tone="neutral">برگشت تخصیص در دسترس نیست</ErpBadge>)}</div></ErpCard>} /></ErpSection>
        <ErpSection title="چک‌های خزانه"><AccountCards items={data.treasuryChecks || []} empty="چکی در خزانه برای این مشتری ثبت نشده است" render={row => <ErpCard key={row.id} className="p-4"><div className="flex flex-wrap justify-between gap-3"><strong>{row.bankName} · {accountText(row.serialNumber)}</strong><StatusBadge status={row.status} label={accountStatusLabels[row.status] || 'وضعیت نامشخص'} /></div><ErpSummaryGrid columns={3} items={[{ label: 'مبلغ', value: accountMoney(row.amountRials) }, { label: 'وصول‌شده', value: accountMoney(row.clearedRials ?? '0') }, { label: 'پرداخت‌نشده', value: accountMoney(row.unpaidRials ?? '0') },
          { label: 'جایگزین‌شده', value: accountMoney(row.replacedRials ?? '0') },
          ...(row.status === 'ENDORSED' && BigInt(row.replacedRials ?? '0') > BigInt(0)
            ? [{ label: 'اصل چک', value: 'نزد تأمین‌کننده تا ثبت بازگشت از گیرنده' }] : []), { label: 'سررسید', value: dateFa(row.dueAt) }, { label: 'جهت', value: ['INBOUND', 'RECEIVABLE'].includes(row.direction) ? 'دریافتی' : 'پرداختی' }]} />{data.sourceKind !== 'PARTNER' && <ErpButton label="پیگیری در خزانه" href={`/dashboard/accounting/treasury?checkId=${row.id}`} tone="neutral" />}</ErpCard>} /></ErpSection>
        <ErpSection title="دریافت‌ها و چک‌های قرارداد"><AccountCards items={data.payments} empty="دریافت یا چکی در قراردادها ثبت نشده است" render={row => <ErpCard key={row.id} className="p-4"><div className="flex flex-wrap justify-between gap-3"><strong>{accountStatusLabels[row.method] || 'دریافت'} {accountText(row.checkNumber)}</strong><StatusBadge status={row.checkStatus || 'وضعیت نامشخص'} label={accountStatusLabels[row.checkStatus || row.status] || 'وضعیت نامشخص'} /></div><ErpSummaryGrid columns={3} items={[{ label: 'مبلغ', value: accountMoney(row.amount, row.currency) }, { label: 'قرارداد', value: contractName(row.contractId) }, { label: row.method === 'CHECK' ? 'سررسید چک' : 'تاریخ دریافت', value: dateFa(row.checkDueDate || row.occurredAt) }]} /><div className="mt-3"><ErpButton label="پیگیری دریافت / چک" href={`/dashboard/accounting/payments?recordId=${row.id}`} tone="neutral" /></div></ErpCard>} /></ErpSection>
      </>}
      {tab === 'statement' && (data.profile
        ? <StatementPanel trips={data.dispatchTrips} key={data.profile.id} version={statementVersion}
            renderSale={row=>row.invoiceId && (data.dispatchTrips?.some(t=>t.postings.some(post=>post.id===row.invoiceId)) || data.activityItems.some(i=>i.correctionInvoiceId===row.invoiceId || row.relatedItemIds?.includes(i.id))) && <SaleDocuments account={data} invoiceId={row.invoiceId} relatedItemIds={row.relatedItemIds} open={openEvidence}/>}
            profileId={data.profile.id} canExport={data.capabilities.canExport}
            exporting={exporting} download={download} evidenceLoading={evidenceLoading} openEvidence={openEvidence} />
        : <ErpEmptyState title="گردش مالی قطعی وجود ندارد" />)}
    </>}
    <ErpSheet appearance="form" open={operationsOpen} onClose={() => setOperationsOpen(false)} title="عملیات حساب" presentation="modal" size="wide">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{operations.map(action =>
        <div key={action.label} className="grid gap-1">
          <ErpButton {...action} tone="neutral" />
          {action.disabled && action.title && <p className="text-sm sds-text-secondary">{action.title}</p>}
        </div>)}
        {data?.capabilities.canExport && <><ErpButton label="خروجی پی‌دی‌اف" icon={FaFilePdf} onClick={() => void download('pdf')} disabled={exporting || !data.profile} /><ErpButton label="خروجی اکسل" icon={FaFileExcel} onClick={() => void download('xlsx')} disabled={exporting || !data.profile} /></>}
      </div>
    </ErpSheet>
    <ErpSheet appearance="form" open={Boolean(itemId && data)} onClose={() => setItemId(undefined)} title="جزئیات بدهی / اعتبار" presentation="modal" size="wide">
      {data && itemId && <CustomerPostedItems account={data} items={data.activityItems.filter(item => item.id === itemId)} title="قلم قطعی" onEvidence={id => void openEvidence(id)} evidenceLoading={evidenceLoading} />}
    </ErpSheet>
    {data && discountOpen && <CustomerDiscountFlow accountId={accountId} account={data} onClose={()=>setDiscountOpen(false)}
      onSaved={()=>{setDiscountOpen(false);setSuccess('سند تخفیف مشتری ثبت شد.');void load(true);}} />}
    {data && operation && <CustomerAccountOperationFlow key={`${operation.kind}:${operation.allocationId || ''}`} accountId={accountId} account={data} kind={operation.kind} allocationId={operation.allocationId} initialReceiptId={operation.initialReceiptId} initialRefundSource={operation.initialRefundSource} invoiceRelease={operation.invoiceRelease}
      onClose={() => setOperation(undefined)} onSaved={async ids => {
        setSuccess(`${accountOperationLabels[operation.kind]} با موفقیت ثبت شد.`);
        const refreshed = await load(true);
        if (!ids || !refreshed) return;
        if (!refreshed.capabilities.canManageTreasury || !ids.every(id => refreshed.receipts.some(row => row.id === id))) {
          setError('دریافت ثبت شد. برای تخصیص، دسترسی و فهرست دریافت‌ها را بررسی کنید.');
          return;
        }
        setAllocationSource(current => ({ targets:operation.targets, keys: ids.map(id => 'receipt:' + id), exclusive: true, revision: (current?.revision || 0) + 1 }));
        setTab('allocation');
      }} />}
    <ErpSheet appearance="form" open={Boolean(evidence)} onClose={() => { evidenceRequest.current++; setEvidenceLoading(false); setEvidence(undefined); }} title="سند و مستندات" presentation="modal" size="wide">
      {evidence && <>
        {relatedReceiptDocuments(data?.receipts ?? [], evidence.id).map(link =>
          <ErpButton key={link.id} label={evidenceText(link.label, data?.contracts)} disabled={evidenceLoading} onClick={() => void openEvidence(link.id)} />)}
        <AccountingLedgerEvidence key={evidence.id} evidence={evidence.details} displayText={text => evidenceText(text, data?.contracts)} />
      </>}</ErpSheet>
  </ErpPage>;
}

type StatementRange = { detailed?:boolean; contracts?:string; direction?:string; dispatch?:string; document?:string; project?:string; kind?: string; search?: string; from?: string; through?: string; asOf: string };
type Statement = {
  projects?:string[]; contracts?:{id:string;label:string}[];
  snapshot?: { commercial?: NonNullable<CustomerAccount['reconciliation']>['commercial']; at:string; ledgerClosing:string|null; measures:CustomerAccount["measures"] };
  opening: string; closing: string; debit: string; credit: string;
  rows: Array<CustomerAccount['movements'][number] & {
    component?:string;
    details?: {label:string;note?:string;length?:string;width?:string;area?:string;rateText?:string;rateRials?:string;unit?:string}[];
    invoiceId:string|null; relatedItemIds?:string[]; dispatchNumber:string; unpaidRials:string|null; kind:string;
    receiptVoucherId: string | null; receipt: string; cheque: string; contract: string; project: string; voucher: string;
  }>;
};

function statementBalance(value:string) {
  const sign = BigInt(value);
  return <ErpBadge tone={sign > BigInt(0) ? 'danger' : sign < BigInt(0) ? 'success' : 'neutral'}>
    {accountMoney(value.replace(/^-/, ''))} · {sign===BigInt(0)?'تسویه':accountBalanceLabel(value)}
  </ErpBadge>;
}

function StatementPanel({ trips, renderSale, version, profileId, canExport, exporting, download, evidenceLoading, openEvidence }: {
  version:number;
  trips?:CustomerAccount['dispatchTrips'];
  renderSale: (row: Statement['rows'][number]) => ReactNode;
  profileId: string; canExport: boolean; exporting: boolean; evidenceLoading: boolean;
  download: (format: 'pdf' | 'xlsx' | 'print', range: StatementRange) => void; openEvidence: (id: string) => void;
}) {
  const [expandedRow, setExpandedRow] = useState<string>();
  const panelId = useId();
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const [basis, setBasis] = useState('');
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState('');
  const [report, setReport] = useState<{ data: Statement; range: StatementRange }>();
  const [failure, setFailure] = useState('');
  const [retry, setRetry] = useState(0);
  const [mode,setMode] = useState<'normal'|'detail'>('normal');
  const [selected,setSelected] = useState<string[]>([]);
  const [choices,setChoices]=useState<{contracts:{id:string;label:string}[];projects:string[]}>({contracts:[],projects:[]});
  const [direction,setDirection]=useState('');
  const [project,setProject]=useState('');
  const [dispatch,setDispatch]=useState('');
  const [documentNumber,setDocumentNumber]=useState('');
  const [collapsed,setCollapsed]=useState<string[]>([]);
  const detailed=mode==='detail';
  const filtered=Boolean(selected.length || direction || project || dispatch || documentNumber || kind || search.trim());
  const rangeErrorId = useId();
  const invalid = Boolean((from && through && from > through) || (basis && (through > basis || from > basis)));
  useEffect(() => {
    let active = true;
    setReport(undefined);
    setCollapsed([]);
    setExpandedRow(undefined);
    setFailure('');
    if (invalid) return;
    const now = new Date().toISOString();
    const cutoff = basis && basis + "T23:59:59.999Z";
    const range = { contracts:selected.join(","),direction,project,dispatch,document:documentNumber,kind, search:search.trim(), asOf: cutoff && cutoff < now ? cutoff : now, from: from ? from + 'T00:00:00.000Z' : undefined,
      through: through ? through + 'T23:59:59.999Z' : undefined };
    const timer = setTimeout(() => accountingAPI.getCustomerStatement(profileId, range).then(response => {
      if (active) setChoices({contracts:response.data.data.contracts ?? [],projects:response.data.data.projects ?? []});
      if (active) setReport({ data: response.data.data, range });
    }).catch(reason => {
      if (active) setFailure(accountingFailureMessage(reason, 'صورتحساب بارگیری نشد.'));
    }), search || dispatch || documentNumber ? 250 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [profileId, version, from, through, basis, invalid, retry, kind, search, selected, direction, project, dispatch, documentNumber]);

  return <>
  <ErpSection title="خلاصه گردش" description={filtered ? "جمع‌ها برای ردیف‌های انتخاب‌شده و مانده‌ها برای کل حساب هستند." : undefined}>
    <div className="space-y-4">
      <ErpSegmentedControl appearance="toolbar" mobileDensity="compact" value={mode} onChange={setMode}
        options={[{value:'normal',label:'گردش حساب عادی'},{value:'detail',label:'ریزگردش حساب'}]} />
      <div className="flex flex-wrap gap-2">
        {(['امروز','ماه جاری','سال جاری'] as const).map(label=><ErpButton key={label} label={label} tone="neutral" onClick={()=>{
          const today = new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tehran'});
          const day = moment(today,'YYYY-MM-DD').locale('en');
          setFrom(label==='امروز'?today:day.startOf(label==='ماه جاری'?'jMonth':'jYear').format('YYYY-MM-DD'));
          setThrough(today); setBasis('');
        }} />)}
        <ErpButton label="همه تاریخ‌ها" tone="neutral" disabled={!from && !through && !basis} onClick={() => { setBasis(''); setFrom(''); setThrough(''); }} />
      </div>
      <ErpDisclosure title={filtered?'فیلترهای بیشتر · فیلتر فعال':'فیلترهای بیشتر'} density="compact">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <ErpField label="ماهیت گردش"><ErpSelect value={direction} onChange={e=>setDirection(e.target.value)}>
            <option value="">همه</option><option value="debit">بدهکار</option><option value="credit">بستانکار</option>
          </ErpSelect></ErpField>
          <ErpField label="پروژه"><ErpSelect value={project} onChange={e=>setProject(e.target.value)}>
            <option value="">همه پروژه‌ها</option>
            {choices.projects.map(value=><option key={value} value={value}>{accountText(value)}</option>)}
          </ErpSelect></ErpField>
          <ErpField label="شماره فاکتور خروج"><ErpInput value={dispatch} onChange={e=>setDispatch(e.target.value)}/></ErpField>
          <ErpField label="شماره سند"><ErpInput value={documentNumber} onChange={e=>setDocumentNumber(e.target.value)}/></ErpField>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {choices.contracts.map(({id,label})=><ErpCheckbox key={id} label={'قرارداد '+accountText(label)} checked={selected.includes(id)}
            onChange={()=>setSelected(old=>old.includes(id)?old.filter(key=>key!==id):[...old,id])}/>)}
          <ErpButton label="پاک کردن فیلترها" tone="neutral" onClick={()=>{
            setSelected([]);setProject('');setDirection('');setDispatch('');setDocumentNumber('');setSearch('');setKind('');
          }}/>
        </div>
      </ErpDisclosure>
      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <ErpField label="نوع گردش">
          <ErpSelect value={kind} onChange={event => setKind(event.target.value)}>
            <option value="">همه</option>
            <option value="SALE">فروش</option>
            <option value="RECEIPT">دریافت</option>
            <option value="RETURN">برگشت فروش</option>
            <option value="REFUND">استرداد</option>
            <option value="DISCOUNT">تخفیف</option>
            <option value="CORRECTION">اصلاح</option>
            <option value="TRANSFER">انتقال اعتبار</option>
            <option value="UNPAID">تسویه‌نشده</option>
          </ErpSelect>
        </ErpField>
        <ErpField label="جستجو در شرح و مشخصات">
          <ErpInput type="search" value={search} onChange={event => setSearch(event.target.value)} />
        </ErpField>
        <ErpPersianDateField persianDigits label="تاریخ گزارش و شاخص‌ها" valueFormat="iso-date" value={basis} onChange={setBasis} disableFutureDates />
        <ErpPersianDateField persianDigits label="از تاریخ" valueFormat="iso-date" value={from} onChange={setFrom} disableFutureDates
          aria-invalid={invalid} aria-describedby={invalid ? rangeErrorId : undefined} />
        <ErpPersianDateField persianDigits label="تا تاریخ" valueFormat="iso-date" value={through} onChange={setThrough} disableFutureDates
          aria-invalid={invalid} aria-describedby={invalid ? rangeErrorId : undefined} />
      </div>
      <div className="flex flex-wrap gap-2">
        {canExport && report && !invalid && <>
          <ErpButton label="چاپ" tone="neutral" disabled={exporting} onClick={() => download("print",{...report.range,detailed})} />
          <ErpButton label="پی‌دی‌اف صورتحساب" icon={FaFilePdf} disabled={exporting} onClick={() => download('pdf', {...report.range,detailed})} />
          <ErpButton label="اکسل صورتحساب" icon={FaFileExcel} disabled={exporting} onClick={() => download('xlsx', {...report.range,detailed})} />
        </>}
      </div>
      {invalid ? <ErpInlineState kind="error" title={<span id={rangeErrorId}>شروع و پایان دوره را به ترتیب و تا تاریخ گزارش انتخاب کنید.</span>} />
        : failure ? <ErpInlineState kind="error" title={failure} action={{ label: 'تلاش دوباره', onClick: () => setRetry(value => value + 1) }} />
        : !report ? <ErpInlineState kind="empty" title="در حال بارگیری صورتحساب…" />
        : <>
          <div role="group" aria-label="شاخص‌های گردش حساب" className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {([
              { label: 'مانده اول دوره', value: statementBalance(report.data.opening), tone: 'info', Icon: FaCalendarAlt },
              { label: filtered?'جمع بدهکار انتخابی':'جمع بدهکار', value: accountMoney(report.data.debit), tone: 'danger', Icon: FaArrowUp },
              { label: filtered?'جمع بستانکار انتخابی':'جمع بستانکار', value: accountMoney(report.data.credit), tone: 'success', Icon: FaArrowDown },
              { label: 'مانده پایان دوره', value: statementBalance(report.data.closing), tone: 'purple', Icon: FaWallet },
            ] as const).map(({ label, value, tone, Icon }) => (
              <ErpCard key={label} tone={tone} className="flex min-w-0 flex-col justify-between gap-2 p-3">
                <span className="flex items-center gap-2 text-xs font-medium">
                  <span className="sds-tone-surface rounded-lg p-1.5"><Icon aria-hidden="true" /></span>
                  {label}
                </span>
                <strong className="sds-text-primary break-words text-sm tabular-nums">{value}</strong>
              </ErpCard>
            ))}
          </div>
          {report.data.snapshot && <>
            <p className="text-sm">مانده دفتر پایان دوره · {report.data.snapshot.ledgerClosing === null ? 'نامشخص' : statementBalance(report.data.snapshot.ledgerClosing)} · {report.data.snapshot.ledgerClosing===report.data.closing?'منطبق با صورتحساب':'نیازمند بررسی'}</p>
            <CommercialReconciliation rows={report.data.snapshot.commercial} />
            <ErpDisclosure title={'شاخص‌های حساب در '+dateFa(report.data.snapshot.at)}>
              <AccountMeasures measures={report.data.snapshot.measures} openEvidence={openEvidence} evidenceLoading={evidenceLoading} />
            </ErpDisclosure>
          </>}
        </>}
    </div>
  </ErpSection>
  {report && !invalid && !failure && <ErpSection title={detailed?'ریزگردش حساب':'گردش حساب عادی'} actions={detailed && report.data.rows.some(row=>row.details?.length)?[{
    label:collapsed.length?'باز کردن همه جزئیات':'بستن همه جزئیات',
    onClick:()=>setCollapsed(collapsed.length?[]:report.data.rows.filter(row=>row.details?.length).map(row=>row.id))
  }]:undefined}>
          {!report.data.rows.length && !report.range.from && !BigInt(report.data.opening) ? <ErpEmptyState title="گردشی با این شرایط پیدا نشد" /> :
            <div className="max-w-full overflow-x-auto" role="region" aria-label="جدول ریزگردش" tabIndex={0}>
              <table className={scope.statement + " w-full text-right"}>
                <thead><tr>{['ردیف','تاریخ','سند','شرح','بدهکار','بستانکار','مانده حساب','تسویه‌نشده','مستندات'].map(title =>
                  <th scope="col" key={title} className="whitespace-nowrap p-3">{title}</th>)}</tr></thead>
                <tbody>
                {(report.range.from || BigInt(report.data.opening)!==BigInt(0)) && <tr>
                  <th colSpan={6}>مانده انتقالی از قبل</th><td>{statementBalance(report.data.opening)}</td><td colSpan={2}/>
                </tr>}
                {report.data.rows.map((row,index) => {
                  const trip = row.invoiceId && trips?.find(t => t.postings.some(post => post.id === row.invoiceId));
                  const caption = movementCaption({...row,contract:'',voucher:'',dispatchNumber:'',label:row.component === 'سنگ' ? 'فروش سنگ' : row.component === 'برش' || row.component === 'ابزار' ? 'اجرت '+row.component : row.component || row.label}, trip ? trip.waybill : undefined);
                  const documents = renderSale(row);
                  const expanded = !!documents && expandedRow === row.id;
                  const saleLabel = trip ? accountText('جزئیات بار و فاکتور '+trip.number) : 'اسناد مرتبط';
                  const toggle=()=>setExpandedRow(expanded ? undefined : row.id);
                  const hidden=collapsed.includes(row.id);
                  const number=accountText(row.voucher);
                  const invoice=accountText(row.dispatchNumber);
                  return <Fragment key={row.id}>
                  {detailed && !!row.details?.length && <tr><td colSpan={9} className={scope.statementDetails}>
                    <ErpPressable variant="soft" size="compact" aria-expanded={!hidden}
                      onClick={()=>setCollapsed(old=>hidden?old.filter(id=>id!==row.id):[...old,row.id])}>
                      {hidden?'نمایش':'بستن'} اقلام فاکتور {invoice} · قرارداد {accountText(row.contract,'—')}
                    </ErpPressable>
                    {!hidden && <table className="mt-2 w-full text-xs" aria-label={'اقلام فاکتور '+invoice}>
                      <thead><tr>{['شرح','توضیحات','طول','عرض','مترمربع','فی (ریال)','واحد'].map(title=><th key={title} scope="col">{title}</th>)}</tr></thead>
                      <tbody>{row.details.map((item,i)=><tr key={i}>
                        {[item.label,item.note,item.length,item.width,item.area,item.rateText ?? (item.rateRials?accountMoney(item.rateRials):''),item.unit].map((value,j)=>
                          <td key={j}>{accountText(value,'—')}</td>)}
                      </tr>)}</tbody>
                    </table>}
                  </td></tr>}
                  <tr>
                  <td>{(index+1).toLocaleString('fa-IR')}</td>
                  <td className="whitespace-nowrap p-3">{dateFa(row.at.slice(0,10))}</td>
                  <td>{row.voucherId && number ? <ErpButton label={number} tone="neutral" onClick={()=>openEvidence(row.voucherId!)} disabled={evidenceLoading} /> : number || '—'}</td>
                  <td className="min-w-40 space-y-1 p-3">
                    <strong>{invoice?caption.title.replace(/\s*·?\s*فاکتور خروج [۰-۹]+/,''):caption.title}</strong>
                    <div className="flex flex-wrap gap-1">
                      {invoice && (documents?<ErpButton label={'فاکتور خروج '+invoice} tone="neutral" onClick={toggle}/>:<span>فاکتور خروج {invoice}</span>)}
                      {row.contractId && row.contract ? <ErpButton label={'قرارداد '+accountText(row.contract)} tone="neutral" href={'/dashboard/accounting/contracts/'+encodeURIComponent(row.contractId)}/> : accountText(row.contract)}
                    </div>
                    {caption.detail && <p className="break-words text-xs sds-text-secondary">{caption.detail}</p>}
                  </td>
                  <td className="whitespace-nowrap p-3">{accountMoney(row.debit)}</td>
                  <td className="whitespace-nowrap p-3">{accountMoney(row.credit)}</td>
                  <td className="min-w-40 p-3">{statementBalance(row.balance)}</td>
                  <td className="whitespace-nowrap p-3">{row.unpaidRials == null ? '—' : accountMoney(row.unpaidRials)}</td>
                  <td><div className={scope.actions}>
                    {row.voucherId && !number && <ErpIconButton label="مشاهده سند" icon={FaEye} onClick={()=>openEvidence(row.voucherId!)} disabled={evidenceLoading} />}
                    {row.receiptVoucherId && row.receiptVoucherId !== row.voucherId && <ErpIconButton label="سند دریافت مرتبط" icon={FaMoneyBillWave} onClick={()=>openEvidence(row.receiptVoucherId!)} disabled={evidenceLoading} />}
                    {!!documents && <ErpPressable variant="soft" size="compact" className="inline-flex" title={saleLabel} aria-label={saleLabel} aria-expanded={expanded} aria-controls={expanded ? panelId : undefined} onClick={()=>setExpandedRow(expanded ? undefined : row.id)}><FaTruck aria-hidden="true" /></ErpPressable>}
                  </div></td>
                </tr>
                {expanded && <tr><td id={panelId} colSpan={9}>{documents}</td></tr>}
                </Fragment>;})}</tbody>
              <tfoot><tr className="font-bold">
                <th scope="row" colSpan={4}>{filtered?'جمع انتخابی':'جمع گردش دوره'}</th>
                <td>{accountMoney(report.data.debit)}</td><td>{accountMoney(report.data.credit)}</td>
                <td>{statementBalance(report.data.closing)}</td><td colSpan={2}/>
              </tr></tfoot>
              </table>
            </div>}
  </ErpSection>}
  </>;
}
