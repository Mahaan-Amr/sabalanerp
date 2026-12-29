'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { FaExclamationTriangle, FaReceipt, FaSync } from 'react-icons/fa';
import { ErpCard, ErpEmptyState, ErpInlineState, ErpListPage, ErpPagination, type ErpAction, type ErpColumn } from '@/components/erp';
import { accountingAPI } from '@/lib/api';
import { useAccountingRegister, type AccountingRegisterRequest } from '@/features/accounting/useAccountingRegister';
import { AccountingRegisterFeedback } from '@/features/accounting/AccountingRegisterFeedback';
import { isCurrentAccountingRegisterRow } from '@/features/accounting/accountingRegisterLoader';
import { partnerTrackingCode } from '@sabalanerp/partner-sales-contracts';
import { emptyAccountingPagination, readAccountingListResponse, StatusBadge, dateFa, money, PartnerAccountingIdentity, accountingFailureMessage, receivableStatusLabels } from '@/features/accounting/accountingUi';
import AccountingActionModal from '@/features/accounting/AccountingActionModal';
import PersianCalendar from '@/lib/persian-calendar';
import { accountingEventInstant, partnerAccountingTimeFields } from '@/features/accounting/accountingEventTime';
import { readPartnerDecimalInput } from '@/features/partner-sales/presentation';
import { canonicalizeReceivablesQuery, patchReceivablesQuery, type ReceivablesQueryState } from '@/features/accounting/accountingQueryState';

const statusOptions = [
  { label: 'همه وضعیت‌ها', value: 'ALL' },
  { label: 'باز', value: 'OPEN' },
  { label: 'پرداخت بخشی', value: 'PARTIALLY_PAID' },
  { label: 'تسویه شده', value: 'SETTLED' },
  { label: 'سررسید گذشته', value: 'OVERDUE' },
  { label: 'باطل شده', value: 'VOIDED' },
];

const dueOptions = [
  { label: 'همه سررسیدها', value: '' },
  { label: 'سررسید گذشته', value: 'overdue' },
  { label: 'امروز تا ۷ روز آینده', value: 'next7' },
  { label: '۸ تا ۳۰ روز آینده', value: 'days8to30' },
  { label: 'بیش از ۳۰ روز آینده', value: 'later30' },
];

const periodOptions = () => {
  const [year, month] = PersianCalendar.now().slice(0, 7).replace('/', '-').split('-').map(Number);
  return Array.from({ length: 13 }, (_, index) => {
    const monthIndex = (year * 12) + month - 1 - index;
    const value = `${Math.floor(monthIndex / 12)}-${String((monthIndex % 12) + 1).padStart(2, '0')}`;
    return { label: value.replace('-', '/'), value };
  });
};

export default function AccountingReceivablesPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const canonicalQuery = useMemo(
    () => canonicalizeReceivablesQuery(new URLSearchParams(searchParams.toString())),
    [searchParams],
  );
  const query = canonicalQuery.state;
  const [searchInput, setSearchInput] = useState(query.search);
  const [savedReceiptTarget, setReceiptTarget] = useState<any | null>(null);
  const [savedVoidTarget, setVoidTarget] = useState<any | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const replaceQuery = useCallback((next: ReturnType<typeof canonicalizeReceivablesQuery>) => {
    const serialized = next.params.toString();
    router.replace(serialized ? `${pathname}?${serialized}` : pathname, { scroll: false });
  }, [pathname, router]);

  const updateQuery = useCallback((patch: Partial<ReceivablesQueryState>) => {
    replaceQuery(patchReceivablesQuery(new URLSearchParams(searchParams.toString()), patch));
  }, [replaceQuery, searchParams]);

  useEffect(() => {
    if (canonicalQuery.params.toString() !== searchParams.toString()) replaceQuery(canonicalQuery);
  }, [canonicalQuery, replaceQuery, searchParams]);

  useEffect(() => setSearchInput(query.search), [query.search]);

  useEffect(() => {
    if (searchInput.trim() === query.search) return;
    const timeout = window.setTimeout(() => updateQuery({ search: searchInput }), 350);
    return () => window.clearTimeout(timeout);
  }, [query.search, searchInput, updateQuery]);

  const readRows = useCallback(async (request: AccountingRegisterRequest) => {
    const response = await accountingAPI.getReceivables({
      cutoff: query.cutoff || undefined,
      date: query.date || undefined,
      due: query.due || undefined,
      page: query.page,
      period: query.period || undefined,
      recordId: query.recordId || undefined,
      search: query.search || undefined,
      status: query.status,
      view: query.view || undefined,
      pageSize: emptyAccountingPagination.pageSize,
    }, request);
    if (!response.data.success) throw new Error('Accounting read failed');
    return { ...readAccountingListResponse<any>(response.data.data), focus: response.data.data?.focus || null };
  }, [query.cutoff, query.date, query.due, query.page, query.period, query.recordId, query.search, query.status, query.view]);
  const register = useAccountingRegister(readRows, 'دریافتنی‌ها بارگیری نشد؛ دوباره تلاش کنید.');
  const { state, load: loadRows } = register;
  const rows = state.data?.items ?? [];
  const pagination = state.data ?? emptyAccountingPagination;
  const focus = state.data?.focus;

  const receiptTarget = savedReceiptTarget && isCurrentAccountingRegisterRow(state.data?.items, savedReceiptTarget,
    row => row.id) ? savedReceiptTarget : null;
  const voidTarget = savedVoidTarget && isCurrentAccountingRegisterRow(state.data?.items, savedVoidTarget,
    row => row.id) ? savedVoidTarget : null;
  useEffect(() => {
    if (!receiptTarget) setReceiptTarget(null);
    if (!voidTarget) setVoidTarget(null);
    if (state.data === null) setActionError(null);
  }, [state.data, receiptTarget, voidTarget]);
  const actionsBlocked = state.status !== 'ready';

  const columns: ErpColumn<any>[] = [
    { id: 'receivable', header: 'دریافتنی', priority: 'primary', mobilePlacement: 'header', cell: (row) => row.sourceKind === 'PARTNER_INTERNAL_RECORD'
      ? <PartnerAccountingIdentity context={row.partnerContext} />
      : <div><p className="font-semibold">{row.contract?.contractNumber || 'دریافتنی قرارداد'}</p><p className="mt-1 text-xs text-[var(--sds-text-secondary)]">{row.contract?.customer?.displayName || row.contractId || '—'}</p></div> },
    { id: 'original', header: 'اصل مبلغ', mobileLabel: 'اصل مبلغ', priority: 'secondary', align: 'end', cell: (row) => money(row.originalAmount, row.currency) },
    { id: 'paid', header: 'پرداخت شده', mobileLabel: 'پرداخت شده', priority: 'secondary', align: 'end', cell: (row) => money(row.paidAmount, row.currency) },
    { id: 'remaining', header: 'مانده', mobileLabel: 'مانده', priority: 'secondary', align: 'end', cell: (row) => <span className="font-semibold text-[var(--sds-accent)] dark:text-[var(--sds-accent)]">{money(row.remainingAmount, row.currency)}</span> },
    { id: 'due', header: 'سررسید', mobileLabel: 'سررسید', priority: 'meta', cell: (row) => dateFa(row.dueDate) },
    { id: 'status', mobilePlacement: 'header', header: 'وضعیت', mobileLabel: 'وضعیت', priority: 'meta', cell: (row) => <StatusBadge status={row.status} label={receivableStatusLabels[row.status] || row.status} /> },
  ];

  const registerReceipt = async (values: Record<string, string | number>) => {
    if (!receiptTarget || actionLoading || !register.canAct()) return;
    setActionError(null);
    setActionLoading(receiptTarget.id);
    try {
      await accountingAPI.executeAction({
        kind: 'REGISTER_RECEIPT',
        ...(receiptTarget.contractId ? { contractId: receiptTarget.contractId } : {}),
        receivableId: receiptTarget.id,
        method: values.method,
        amount: receiptTarget.sourceKind === 'PARTNER_INTERNAL_RECORD' ? readPartnerDecimalInput(String(values.amount)) : values.amount,
        receivedAt: receiptTarget.sourceKind === 'PARTNER_INTERNAL_RECORD'
          ? accountingEventInstant({ timing: values.timing, date: values.eventDate, time: values.eventTime })
          : PersianCalendar.toGregorian(String(values.receivedAt)).toISOString(),
        note: String(values.note || ''),
        ...(values.method === 'CHECK' ? {
          check: {
            checkNumber: String(values.checkNumber || '').trim(),
            ownerName: String(values.checkOwnerName || '').trim(),
            dueDate: PersianCalendar.toGregorian(String(values.checkDueDate)).toISOString(),
            handoverDate: PersianCalendar.toGregorian(String(values.checkHandoverDate)).toISOString(),
            nationalCode: String(values.checkNationalCode || '').trim(),
          },
        } : {}),
      }, register.mutationRequest);
      setReceiptTarget(null);
      await loadRows();
    } catch (error) {
      if (!register.isActive() || register.clearOnDenial(error)) return;
      console.error('Register receipt failed:', error);
      setActionError(accountingFailureMessage(error, error instanceof Error && /[\u0600-\u06ff]/.test(error.message)
        ? error.message : 'ثبت دریافت انجام نشد؛ اطلاعات و مجوز خود را بررسی کنید.'));
    } finally {
      setActionLoading(null);
    }
  };

  const voidReceivable = async (values: Record<string, string | number>) => {
    if (!voidTarget || actionLoading || !register.canAct()) return;
    setActionError(null); setActionLoading(voidTarget.id);
    try {
      await accountingAPI.executeAction({
        kind: 'VOID_ACCOUNTING_RECEIVABLE', receivableId: voidTarget.id,
        reason: String(values.reason || '').trim(),
        effectiveAt: PersianCalendar.toGregorian(String(values.effectiveAt)).toISOString(),
      }, register.mutationRequest);
      setVoidTarget(null); await loadRows();
    } catch (error) {
      if (!register.isActive() || register.clearOnDenial(error)) return;
      setActionError(accountingFailureMessage(error, 'ابطال دریافتنی انجام نشد؛ راهنمای مانع را بررسی کنید.'));
    } finally { setActionLoading(null); }
  };

  const rowActions = (row: any): ErpAction[] => [
    ...(query.view === 'outstanding' || (row.sourceKind === 'PARTNER_INTERNAL_RECORD' && !row.partnerActions?.registerReceipt) ? [] : [
    {
      label: 'ثبت دریافت',
      icon: FaReceipt,
      tone: 'success' as const,
      disabled: row.status === 'SETTLED' || row.status === 'VOIDED',
      onClick: () => setReceiptTarget(row),
    },
    ]),
    ...(row.sourceKind === 'PARTNER_INTERNAL_RECORD' || row.status === 'VOIDED' ? [] : row.invoiceRecordId && row.contractId ? [{
      label: 'مشاهده مسیر ابطال', icon: FaExclamationTriangle, tone: 'warning' as const,
      href: `/dashboard/accounting/contracts/${row.contractId}#financial-void-cases`,
    }] : Number(row.paidAmount) === 0 ? [{
      label: 'ابطال دریافتنی', icon: FaExclamationTriangle, tone: 'danger' as const,
      onClick: () => { setActionError(null); setVoidTarget(row); },
    }] : []),
  ];

  return (
    <ErpListPage appearance="glass" density="compact" filterLayout="compact" rowActionMode="menu"
      eyebrow="حسابداری"
      title="دریافتنی‌ها"
      description="مانده، سررسید، وصول بخشی و تسویه دریافتنی‌های ایجاد شده از قراردادها."
      actions={[{ label: 'به‌روزرسانی', icon: FaSync, onClick: () => loadRows(), tone: 'neutral' }]}
      filters={[
        { id: 'search', label: 'جستجو', type: 'search', value: searchInput, onChange: setSearchInput, placeholder: 'شماره قرارداد یا مشتری...' },
        { id: 'status', label: 'وضعیت', type: 'select', value: query.status, onChange: (value) => updateQuery({ status: value }), options: statusOptions },
        { id: 'due', label: 'سررسید', type: 'select', value: query.due, onChange: (value) => updateQuery({ due: value }), options: dueOptions },
        ...(query.view === 'outstanding' ? [{ id: 'period', label: 'دوره مالی', type: 'select' as const, value: query.period, onChange: (value: string) => updateQuery({ period: value }), options: periodOptions() }] : []),
      ]}
      rows={rows}
      rowKey={(row) => row.id}
      preserveFocusedRowPosition
      focusedRowKey={focus?.state === 'focused' && focus.inPage ? query.recordId : undefined}
      columns={columns}
      rowActions={rowActions}
      isLoading={state.status === 'loading'}
      suspendRowActions={actionsBlocked || Boolean(actionLoading)}
      footer={<ErpPagination scrollToTop currentPage={pagination.page} totalPages={Math.max(Math.ceil(pagination.total / pagination.pageSize), 1)} totalItems={pagination.total} itemsPerPage={pagination.pageSize} onPageChange={(page) => updateQuery({ page })} itemLabel="دریافتنی" />}
      emptyState={state.data !== null ? <ErpEmptyState icon={FaReceipt} title="دریافتنی ثبت نشده است" description="برای قراردادهای مجاز، دریافتنی برنامه‌ریزی شده ایجاد کنید." /> : null}
    >
      <AccountingRegisterFeedback state={state} retry={loadRows} />
      {focus?.state === 'missing' && <ErpInlineState kind="stale" title="این دریافتنی دیگر در دسترس نیست؛ فهرست، وضعیت فعلی را نشان می‌دهد." guidance="فهرست را به‌روز کنید و نام مشتری یا شماره قرارداد را بررسی کنید." action={{label:"بازخوانی فهرست",onClick:()=>void loadRows()}} />}
      {focus?.state === 'current-truth' && <ErpInlineState kind="stale" title="وضعیت دریافتنی تغییر کرده است؛ رکورد فعلی بدون تغییر جمعیت فیلترشده بازیابی شد." guidance="مبلغ و وضعیت فعلی رکورد را پیش از ادامه بررسی کنید." destination={focus.record ? {id:"current-accounting-record",label:"مشاهدهٔ رکورد فعلی"} : undefined} />}
      {(focus?.state === 'current-truth' || (focus?.state === 'focused' && !focus.inPage)) && focus.record && (
        <div id="current-accounting-record"><ErpCard className="p-4">
          <p className="font-semibold text-[var(--sds-text-primary)]">{focus.record.contract?.contractNumber || focus.record.id}</p>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-sm text-[var(--sds-text-secondary)]">
            <span>{money(focus.record.remainingAmount, focus.record.currency)}</span>
            <StatusBadge status={focus.record.status} label={receivableStatusLabels[focus.record.status] || focus.record.status} />
          </div>
        </ErpCard></div>
      )}
      {focus?.state === 'focused' && <ErpInlineState kind="success" title="دریافتنی پیوندشده در جمعیت فعلی پیدا شد." />}
      {receiptTarget && <AccountingActionModal
        open
        title="ثبت دریافت"
        description={receiptTarget ? `${receiptTarget.partnerContext?.caseNumber ? partnerTrackingCode(receiptTarget.partnerContext.caseNumber, receiptTarget.partnerContext.trackingNumber) : receiptTarget.contract?.contractNumber || 'قرارداد'} - مانده ${money(receiptTarget.remainingAmount, receiptTarget.currency)}` : undefined}
        fields={[
          { id: 'amount', label: 'مبلغ دریافت', type: receiptTarget?.sourceKind === 'PARTNER_INTERNAL_RECORD' ? 'text' : 'number', required: true, defaultValue: receiptTarget?.remainingAmount || 0 },
          { id: 'method', label: 'روش دریافت', type: 'select', defaultValue: 'CASH', options: [
            { label: 'نقدی', value: 'CASH' },
            { label: 'حواله بانکی', value: 'BANK_TRANSFER' },
            ...(receiptTarget?.sourceKind !== 'PARTNER_INTERNAL_RECORD' ? [{ label: 'کارت', value: 'CARD' }] : []),
            { label: 'چک', value: 'CHECK' },
          ] },
          { id: 'checkNumber', label: 'شماره چک', type: 'text', visibleWhen: { fieldId: 'method', equals: 'CHECK' }, requiredWhen: { fieldId: 'method', equals: 'CHECK' } },
          { id: 'checkOwnerName', label: 'صاحب چک', type: 'text', visibleWhen: { fieldId: 'method', equals: 'CHECK' }, requiredWhen: { fieldId: 'method', equals: 'CHECK' } },
          { id: 'checkDueDate', label: 'تاریخ سررسید چک', type: 'date', visibleWhen: { fieldId: 'method', equals: 'CHECK' }, requiredWhen: { fieldId: 'method', equals: 'CHECK' } },
          { id: 'checkHandoverDate', label: 'تاریخ تحویل چک', type: 'date', visibleWhen: { fieldId: 'method', equals: 'CHECK' }, requiredWhen: { fieldId: 'method', equals: 'CHECK' } },
          { id: 'checkNationalCode', label: 'کد ملی صاحب چک', type: 'text', visibleWhen: { fieldId: 'method', equals: 'CHECK' }, requiredWhen: { fieldId: 'method', equals: 'CHECK' } },
          ...(receiptTarget?.sourceKind === 'PARTNER_INTERNAL_RECORD' ? partnerAccountingTimeFields
            : [{ id: 'receivedAt', label: 'تاریخ دریافت', type: 'date' as const, required: true }]),
          { id: 'note', label: 'یادداشت', type: 'textarea' },
        ]}
        submitLabel="ثبت دریافت"
        busy={Boolean(actionLoading)}
        blocked={actionsBlocked}
        onRetry={state.status === 'error' ? loadRows : undefined}
        error={actionError}
        onClose={() => setReceiptTarget(null)}
        onSubmit={registerReceipt}
      />}
      {voidTarget && <AccountingActionModal
        open
        title="ابطال دریافتنی مستقل"
        description="این دریافتنی به فاکتور متصل نیست و هیچ مبلغ پرداخت‌شده‌ای ندارد. سابقه پس از ابطال باقی می‌ماند."
        fields={[
          { id: 'reason', label: 'دلیل ابطال', type: 'textarea', required: true },
          { id: 'effectiveAt', label: 'تاریخ مؤثر', type: 'date', required: true },
        ]}
        submitLabel="ابطال دریافتنی"
        destructive
        busy={Boolean(actionLoading)}
        blocked={actionsBlocked}
        onRetry={state.status === 'error' ? loadRows : undefined}
        error={actionError}
        onClose={() => setVoidTarget(null)}
        onSubmit={voidReceivable}
      />}
    </ErpListPage>
  );
}
