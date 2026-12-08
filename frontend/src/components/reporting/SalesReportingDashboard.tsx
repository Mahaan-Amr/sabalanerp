'use client';
import { ErpAdaptiveSelect, ErpButton, ErpCard, ErpDisclosure, ErpField, ErpGlassDropdowns, ErpPage, ErpSection, type ErpTone, ErpEmptyState, ErpInlineState, ErpInput, ErpLoading, ErpPagination, ErpPressable, ErpSearchableSelect, ErpSegmentedControl, ErpSheet, ErpStatus, ErpTextarea } from '@/components/erp';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import moment from 'moment-jalaali';
import { isAxiosError } from 'axios';
import {
  FaBoxes, FaChartLine, FaDownload, FaFileContract, FaFileInvoiceDollar, FaFilePdf, FaFilter,
  FaMoneyBillWave, FaPrint, FaSave, FaSync, FaTruck, FaUsers
} from 'react-icons/fa';
import PersianCalendarPicker from '@/components/PersianCalendar';
import { PersianCalendar } from '@/lib/persian-calendar';
import { createBiAPI, createDepartmentsAPI, createSalesReportsAPI } from '@/lib/api';
import { isPrivateClientScopeFailure } from '@/lib/privateClientScope';
import { useActorScopedHttp } from '@/hooks/useActorScopedHttp';
import { useAuth } from '@/contexts/AuthContext';
import { useWorkspace, WORKSPACES } from '@/contexts/WorkspaceContext';
import { formatMoneyNumber, formatPrice } from '@/lib/numberFormat';
import { resolveChartLabel, RtlHorizontalBarChart, SalesTrendChart } from './RtlCharts';
import { getSalesOperationalErrorMessage } from '@/features/sales/salesOperationalError';

type Mode = 'sales' | 'bi';
type Report = any;
type ReportFilters = Record<string, string>;
type DrilldownSelection = { kind: string; key?: string; commercialFlowVersion?: number; page?: number };
type ReportPage = { rows: any[]; page: number; pageSize: number; totalPages: number; total: number };
type DrilldownRequest = { title: string; description?: string; selection: DrilldownSelection; accounting?: boolean };
const pageSize = 25;

function PagedReportRows({ salesReportsAPI, filters, selection, children }: {
  salesReportsAPI: ReturnType<typeof createSalesReportsAPI>;
  filters: ReportFilters;
  selection: DrilldownSelection;
  children: (rows: any[]) => React.ReactNode;
}) {
  const [page, setPage] = useState(1);
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ page: number; data?: ReportPage; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    salesReportsAPI.getDetails({ ...filters, ...selection, page, pageSize }, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setResult({ page, data: response.data.data });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ page, error: getSalesOperationalErrorMessage(error, {
          failedAction: 'دریافت جزئیات گزارش فروش',
          nextStep: 'دوباره تلاش کنید.',
        }) });
      });
    return () => controller.abort();
  }, [attempt, filters, page, salesReportsAPI, selection]);
  const current = result?.page === page ? result : undefined;
  if (current?.error) return <ErpInlineState kind="error" title={current.error} action={{ label: 'تلاش دوباره',
    onClick: () => { setResult(undefined); retry((value) => value + 1); } }} />;
  if (!current?.data) return <div role="status" aria-label="در حال دریافت جزئیات گزارش"><ErpLoading /></div>;
  const data = current.data;
  return <>
    {children(data.rows)}
    {data.total > data.pageSize && <ErpPagination currentPage={data.page} totalPages={data.totalPages} totalItems={data.total}
      itemsPerPage={data.pageSize} onPageChange={setPage} itemLabel="قرارداد" />}
  </>;
}
const allContracts = { kind: 'contracts' };
type ExportConfig = {
  title: string; subtitle: string; note: string; orientation: 'portrait' | 'landscape'; pageSize: 'A4' | 'A3'; sections: string[];
  includeCharts: boolean; includeTables: boolean; contractColumns: string[];
};

const rangeOptions = [
  ['today', 'امروز'], ['yesterday', 'دیروز'], ['week', '۷ روز اخیر'], ['month', 'ماه جاری تا امروز'], ['previousMonth', 'ماه قبل، کامل'],
  ['quarter', 'فصل جاری'], ['year', 'سال جاری'], ['last12', '۱۲ ماه اخیر'], ['all', 'از ابتدا تا امروز'], ['custom', 'بازه سفارشی']
] as const;

const sectionOptions = [
  ['overview', 'نمای کلی'], ['contracts', 'قراردادها'], ['customers', 'مشتریان و پروژه‌ها'],
  ['products', 'محصولات و خدمات'], ['finance', 'پرداخت و وصول'], ['delivery', 'تحویل و بارگیری'], ['sellers', 'عملکرد فروشندگان'], ['accountingRegistered', 'ثبت حسابداری فروشندگان']
] as const;

const contractColumnOptions = [
  ['contractNumber', 'شماره قرارداد'], ['customer', 'مشتری'], ['project', 'پروژه'], ['status', 'وضعیت'],
  ['statusDescription', 'معنی وضعیت'], ['amount', 'مبلغ'], ['responsibleSeller', 'مسئول فروش'], ['realizedSeller', 'اعتبار فروش قطعی']
] as const;

const tabs = [
  ['overview', 'نمای کلی', FaChartLine], ['accounting-registered', 'ثبت حسابداری فروشندگان', FaFileInvoiceDollar], ['contracts', 'قراردادها', FaFileContract], ['customers', 'مشتریان و پروژه‌ها', FaUsers],
  ['products', 'محصولات و خدمات', FaBoxes], ['finance', 'پرداخت و وصول', FaMoneyBillWave], ['delivery', 'تحویل و بارگیری', FaTruck],
  ['sellers', 'عملکرد فروشندگان', FaUsers], ['export', 'خروجی گزارش', FaFilePdf]
] as const;

type ReportAmountRow = { id: string; name: string; value: number };
type ReportSellerRow = { id: string; name: string; netRealized: number };
type ReportStatusRow = {
  status: string;
  description: string;
  commercialFlowVersion?: number;
  bucket: string;
  count: number;
  value: number;
};

const statusBarTone: Record<string, 'danger' | 'warning' | 'text-muted'> = { lost: 'danger', pipeline: 'warning', unfinished: 'text-muted' };

const money = (value: unknown) => formatPrice(Number(value || 0));
const rial = (value: unknown) => `${formatMoneyNumber(Number(value || 0))} ریال`;
const rialNumber = (value: unknown) => formatMoneyNumber(Number(value || 0));
const count = (value: unknown) => Number(value || 0).toLocaleString('fa-IR');
const dateFa = (value?: string | null) => value ? PersianCalendar.formatForDisplay(value) : 'ثبت نشده';
const trendKeyForDate = (value: string, monthly: boolean) => {
  const date = new Date(value);
  return monthly
    ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
    : date.toISOString().slice(0, 10);
};

const contractsForTrendPoint = (contracts: any[], row: any) => {
  const monthly = /^\d{4}-\d{2}$/.test(row.key);
  return contracts.filter((contract) => [contract.createdAt, ...(contract.reportingEventDates || [])]
    .filter(Boolean)
    .some((value) => trendKeyForDate(value, monthly) === row.key));
};

const resolveRange = (range: string, customFrom: string, customTo: string) => {
  if (range === 'all') return { period: range };
  if (range === 'month' || range === 'previousMonth') {
    const resolved = PersianCalendar.getMonthRange(range === 'previousMonth' ? -1 : 0, range === 'month');
    return { from: resolved.start.toISOString(), to: resolved.end.toISOString(), period: range };
  }
  const now = moment();
  let from = moment().startOf('jMonth');
  let to = moment().endOf('day');
  if (range === 'today') from = moment().startOf('day');
  if (range === 'yesterday') { from = moment().subtract(1, 'day').startOf('day'); to = moment().subtract(1, 'day').endOf('day'); }
  if (range === 'week') from = moment().subtract(6, 'day').startOf('day');
  if (range === 'quarter') from = moment().jMonth(Math.floor(now.jMonth() / 3) * 3).startOf('jMonth');
  if (range === 'year') from = moment().startOf('jYear');
  if (range === 'last12') from = moment().subtract(11, 'jMonth').startOf('jMonth');
  if (range === 'custom' && customFrom && customTo) { from = moment(customFrom, 'jYYYY/jMM/jDD').startOf('day'); to = moment(customTo, 'jYYYY/jMM/jDD').endOf('day'); }
  return { from: from.toDate().toISOString(), to: to.toDate().toISOString(), period: range };
};

const downloadBlob = (blob: Blob, filename: string, open = false) => {
  const url = URL.createObjectURL(blob);
  if (open) window.open(url, '_blank', 'noopener,noreferrer');
  else {
    const link = document.createElement('a'); link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

function Panel({ title, description, children, action }: { title: string; description?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return <ErpSection title={title} description={description}>
    {action && <div className="mb-3 flex justify-end">{action}</div>}
    {children}
  </ErpSection>;
}

const reportMetricTones: Record<string, ErpTone> = {
  teal: 'neutral', amber: 'warning', red: 'danger', blue: 'info', purple: 'purple',
};

function Metric({ label, value, hint, tone = 'teal', compactValue = false }: {
  label: string; value: React.ReactNode; hint?: string; tone?: string; compactValue?: boolean;
}) {
  return <ErpCard tone={reportMetricTones[tone]} className="min-w-0 p-4">
    <p className="sds-text-secondary text-xs font-semibold">{label}</p>
    <p className={`sds-text-primary mt-2 break-words font-bold tabular-nums ${compactValue ? 'text-base' : 'text-lg'}`}>{value}</p>
    {hint && <p className="sds-text-secondary mt-2 text-xs leading-5">{hint}</p>}
  </ErpCard>;
}

function Table({ columns, rows, onRow }: { columns: Array<{ key: string; label: string; render?: (row: any) => React.ReactNode }>; rows: any[]; onRow?: (row: any) => void }) {
  return <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-right text-sm"><thead><tr className="border-b border-[var(--sds-border-default)] text-xs text-[var(--sds-text-secondary)] dark:border-[var(--sds-border-strong)] dark:text-[var(--sds-text-muted)]">{columns.map((column) => <th key={column.key} className="px-3 py-3 font-bold">{column.label}</th>)}</tr></thead><tbody>
    {rows.length ? rows.map((row, index) => <tr key={row.id || index} className="border-b border-[var(--sds-border-default)] dark:border-[var(--sds-border-strong)]">{columns.map((column, columnIndex) => <td key={column.key} className="px-3 py-3 align-top text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">{onRow && columnIndex === 0 ? <ErpButton variant="ghost" tone="primary" label={String(row[column.key])} onClick={() => onRow(row)} /> : column.render ? column.render(row) : row[column.key]}</td>)}</tr>) : <tr><td colSpan={columns.length} className="px-4 py-10 text-center text-[var(--sds-text-secondary)]">داده‌ای برای این فیلترها وجود ندارد.</td></tr>}
  </tbody></table></div>;
}

function ContractDrilldownRows({ rows, showTrendEvents = false }: { rows: any[]; showTrendEvents?: boolean }) {
  return <Table rows={rows} columns={[
    { key: 'contractNumber', label: 'قرارداد', render: (row) => row.canOpenSource ? <Link className="font-bold text-[var(--sds-accent)] underline" href={`/dashboard/sales/contracts/${row.id}`}>{row.contractNumber}</Link> : row.contractNumber },
    { key: 'customer', label: 'مشتری' }, { key: 'statusLabel', label: 'وضعیت' }, { key: 'amount', label: 'مبلغ', render: (row) => money(row.amount) },
    { key: 'responsibleSeller', label: 'مسئول فروش' },
    showTrendEvents ? { key: 'trendEvents', label: 'رویدادهای مؤثر در بازه', render: (row) => row.trendEvents?.length
      ? <ul>{row.trendEvents.map((event: { eventType: string; effectiveAt: string; amount: number }, index: number) =>
        <li key={index}>{event.eventType === 'REALIZED' ? 'تحقق' : 'تعدیل'} · {dateFa(event.effectiveAt)} · {money(event.amount)}</li>)}</ul>
      : '—' } : { key: 'realizedAt', label: 'تاریخ تحقق', render: (row) => dateFa(row.realizedAt) },
  ]} />;
}

function AccountingDrilldownRows({ rows }: { rows: any[] }) {
  return <Table rows={rows} columns={[
    { key: 'contractNumber', label: 'شماره قرارداد', render: (row) => row.canOpenSource ? <Link className="font-bold text-[var(--sds-accent)] underline" href={`/dashboard/sales/contracts/${row.id}`}>{row.contractNumber}</Link> : row.contractNumber },
    { key: 'customer', label: 'مشتری' },
    { key: 'financiallyApprovedAt', label: 'تاریخ تأیید مالی', render: (row) => dateFa(row.financiallyApprovedAt) },
    { key: 'amount', label: 'مبلغ رکورد مالی (ریال)', render: (row) => rialNumber(row.amount) },
    { key: 'hasConflict', label: 'وضعیت', render: (row) => row.hasConflict ? <ErpStatus label="تعارض رکورد مالی" tone="warning" /> : <ErpStatus label="معتبر" tone="success" /> },
  ]} />;
}

export default function SalesReportingDashboard({ mode = 'sales' }: { mode?: Mode }) {
  const { user } = useAuth();
  const { getWorkspacePermission, permissionsReady } = useWorkspace();
  if (!user) return null;
  if (!permissionsReady) return <ErpLoading />;
  const permission = getWorkspacePermission(mode === 'bi' ? WORKSPACES.BI : WORKSPACES.SALES);
  return <ScopedSalesReportingDashboard key={JSON.stringify([user.id, user.role, permission, mode])} actorId={user.id} mode={mode} />;
}

function ScopedSalesReportingDashboard({ mode, actorId }: { mode: Mode; actorId: string }) {
  const api = useActorScopedHttp(actorId);
  const salesReportsAPI = useMemo(() => createSalesReportsAPI(api), [api]);
  const biAPI = useMemo(() => createBiAPI(api), [api]);
  const departmentsAPI = useMemo(() => createDepartmentsAPI(api), [api]);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const requestedRange = searchParams.get('period');
  const requestedView = searchParams.get('view');
  const storageKey = `sabalan-report-filters-${mode}:${actorId}`;
  const [received, setReceived] = useState<{ key: string; report: Report } | null>(null);
  const [filtersReady, setFiltersReady] = useState(false);
  const latestReportRequest = useRef<AbortController | null>(null);
  const latestPresetSave = useRef(0);
  const [presetError, setPresetError] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [range, setRange] = useState(rangeOptions.some(([id]) => id === requestedRange) ? requestedRange! : 'month');
  const [customFrom, setCustomFrom] = useState(PersianCalendar.now('jYYYY/jMM/jDD'));
  const [customTo, setCustomTo] = useState(PersianCalendar.now('jYYYY/jMM/jDD'));
  const [departmentId, setDepartmentId] = useState('');
  const [sellerId, setSellerId] = useState('');
  const [activeTab, setActiveTab] = useState(tabs.some(([id]) => id === requestedView) ? requestedView! : 'overview');
  const [departments, setDepartments] = useState<any[]>([]);
  const [reportSellers, setReportSellers] = useState<any[]>([]);
  const [drilldown, setDrilldown] = useState<(DrilldownRequest & { requestKey: string; rows?: any[] }) | null>(null);
  const [presets, setPresets] = useState<any[]>([]);
  const [presetRevision, setPresetRevision] = useState(0);
  const [presetName, setPresetName] = useState('');
  const [presetVisibility, setPresetVisibility] = useState('PERSONAL');
  const [exporting, setExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<{ kind: 'success' | 'error'; title: string } | null>(null);
  const [config, setConfig] = useState<ExportConfig>({
    title: 'گزارش جامع فروش', subtitle: '', note: '', orientation: 'landscape', pageSize: 'A4',
    sections: sectionOptions.map(([id]) => id), includeCharts: true, includeTables: true,
    contractColumns: contractColumnOptions.map(([id]) => id)
  });

  useEffect(() => {
    try {
      const stored = localStorage.getItem(storageKey);
      const saved = JSON.parse(stored || localStorage.getItem(`sabalan-report-filters-${mode}`) || '{}');
      if (!requestedRange && rangeOptions.some(([id]) => id === saved.range)) setRange(saved.range);
      if (saved.customFrom) setCustomFrom(saved.customFrom);
      if (saved.customTo) setCustomTo(saved.customTo);
      if (stored && saved.departmentId) setDepartmentId(saved.departmentId);
      if (stored && saved.sellerId) setSellerId(saved.sellerId);
    } catch {}
    setFiltersReady(true);
    // Read saved filters once. URL replacements initiated by controls must not replay old filters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  const filters = useMemo<ReportFilters>(() => ({
    ...resolveRange(range, customFrom, customTo),
    ...(departmentId ? { departmentId } : {}),
    ...(sellerId ? { sellerId } : {}),
  } as ReportFilters), [range, customFrom, customTo, departmentId, sellerId]);
  const section = activeTab === 'accounting-registered' ? 'accountingRegistered'
    : ['contracts', 'export'].includes(activeTab) ? 'metadata' : activeTab;
  const requestKey = JSON.stringify([mode, filters, mode === 'sales' ? section : null]);
  const report = received?.key === requestKey ? received.report : null;
  const permissions = received?.report.permissions;
  const load = useCallback(async () => {
    if (!filtersReady) return;
    latestReportRequest.current?.abort();
    const request = new AbortController();
    latestReportRequest.current = request;
    setLoading(true);
    setError('');
    try {
      const response = mode === 'bi' ? await biAPI.getSalesOverview(filters)
        : await salesReportsAPI.getSummary({ ...filters, section }, request.signal);
      if (request.signal.aborted) return;
      setReceived({ key: requestKey, report: response.data.data });
      try { localStorage.setItem(storageKey, JSON.stringify({ range, customFrom, customTo, departmentId, sellerId })); } catch {}
    } catch (reason: any) {
      if (request.signal.aborted) return;
      if (isPrivateClientScopeFailure(reason)) {
        setReceived(null);
        setDrilldown(null);
        setPresets([]);
      }
      setError(mode === 'sales'
        ? getSalesOperationalErrorMessage(reason, {
          failedAction: 'دریافت گزارش فروش',
          nextStep: 'بازه و فیلترها را بررسی کنید و دوباره تلاش کنید.'
        })
        : reason?.response?.data?.error || 'خطا در دریافت گزارش');
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [biAPI, salesReportsAPI, mode, filters, filtersReady, requestKey, section, storageKey, range, customFrom, customTo, departmentId, sellerId]);

  useLayoutEffect(() => () => latestReportRequest.current?.abort(), [load]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!permissions?.canCompany) { setDepartments([]); return; }
    let current = true;
    departmentsAPI.getDepartments()
      .then((response) => { if (current) setDepartments(response.data.data || response.data || []); })
      .catch(() => undefined);
    return () => { current = false; };
  }, [departmentsAPI, permissions?.canCompany]);
  useEffect(() => {
    if (mode !== 'sales' || activeTab !== 'export' || !report) return;
    const controller = new AbortController();
    setPresets([]);
    salesReportsAPI.getPresets(controller.signal).then((response) => {
      if (!controller.signal.aborted) setPresets(response.data.data || []);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [mode, activeTab, presetRevision, report, salesReportsAPI]);
  useEffect(() => {
    setReportSellers([]);
    if (mode !== 'sales' || !permissions?.canSelectSeller) return;
    const controller = new AbortController();
    salesReportsAPI.getSellers(departmentId ? { departmentId } : undefined, controller.signal)
      .then((response) => { if (!controller.signal.aborted) setReportSellers(response.data.data || []); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [departmentId, mode, permissions?.canSelectSeller, salesReportsAPI]);

  const updateReportUrl = useCallback((updates: { period?: string; view?: string }) => {
    const params = new URLSearchParams(searchParams.toString());
    Object.entries(updates).forEach(([key, value]) => value ? params.set(key, value) : params.delete(key));
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }, [pathname, router, searchParams]);
  const changeRange = (nextRange: string) => { setRange(nextRange); updateReportUrl({ period: nextRange }); };
  const changeTab = (nextTab: string) => { setDrilldown(null); setActiveTab(nextTab); updateReportUrl({ view: nextTab }); };

  useEffect(() => {
    if (activeTab === 'accounting-registered' && report && !report.permissions.canViewSellerComparisons) changeTab('overview');
  // changeTab intentionally follows the current URL state only after permissions resolve.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, report]);

  const visibleTabs = tabs
    .filter(([id]) => !['sellers', 'accounting-registered'].includes(id) || permissions?.canViewSellerComparisons)
    .filter(([id]) => mode === 'sales' || !['export', 'accounting-registered'].includes(id));
  const sellerOptions = reportSellers.map((seller) => ({
    ...seller,
    name: `${seller.firstName || ''} ${seller.lastName || ''}`.trim() || seller.username,
  }));
  const openRows = (title: string, description: string, selection: DrilldownSelection, legacyRows: () => any[]) =>
    setDrilldown({ title, description, selection, requestKey, ...(mode === 'bi' ? { rows: legacyRows() } : {}) });
  const runExport = async (kind: 'pdf' | 'xlsx' | 'print') => {
    if (mode === 'bi') return;
    setExporting(true);
    setExportFeedback(null);
    try {
      const response = kind === 'xlsx' ? await salesReportsAPI.downloadExcel(filters, config) : await salesReportsAPI.downloadPdf(filters, config);
      downloadBlob(response.data, kind === 'xlsx' ? 'sales-report.xlsx' : 'sales-report.pdf', kind === 'print');
      if (kind !== 'print') setExportFeedback({ kind: 'success', title: 'دانلود فایل شروع شد.' });
    } catch (error) {
      const status = isAxiosError(error) ? error.response?.status : undefined;
      let title = 'آماده‌سازی خروجی ناموفق بود. دوباره تلاش کنید.';
      if (status === 429) title = 'خروجی دیگری در حال آماده‌سازی است. کمی بعد دوباره تلاش کنید.';
      if (status === 401 || status === 403) title = 'نشست یا دسترسی شما به این خروجی معتبر نیست.';
      setExportFeedback({ kind: 'error', title });
    } finally { setExporting(false); }
  };
  const savePreset = async () => {
    const submittedName = presetName;
    if (!submittedName.trim()) return;
    const save = ++latestPresetSave.current;
    setPresetError('');
    try {
      await salesReportsAPI.createPreset({ name: submittedName.trim(), visibility: presetVisibility, configuration: config });
      setPresetRevision(revision => revision + 1);
      if (save === latestPresetSave.current) setPresetName((current) => current === submittedName ? '' : current);
    } catch (reason) {
      if (save === latestPresetSave.current) setPresetError(getSalesOperationalErrorMessage(reason, {
        failedAction: 'ذخیره پیش‌تنظیم گزارش فروش', nextStep: 'دوباره تلاش کنید.',
      }));
    }
  };
  const moveSection = (id: string, delta: number) => setConfig((current) => {
    const sections = [...current.sections]; const index = sections.indexOf(id); const next = index + delta;
    if (index < 0 || next < 0 || next >= sections.length) return current;
    [sections[index], sections[next]] = [sections[next], sections[index]]; return { ...current, sections };
  });

  const applyPreset = (configuration: Partial<ExportConfig>) => setConfig((current) => ({
    ...current,
    ...configuration,
    includeCharts: configuration.includeCharts ?? true,
    includeTables: configuration.includeTables ?? true,
    contractColumns: configuration.contractColumns?.length ? configuration.contractColumns : current.contractColumns
  }));

  const accountingReport = report?.accountingRegistered;
  const accountingSummaryRows = accountingReport?.available ? [
    ...accountingReport.rows.map((row: any) => ({ ...row, kind: 'seller' })),
    ...(accountingReport.unassigned ? [{ ...accountingReport.unassigned, kind: 'unassigned' }] : []),
    { id: 'grand-total', name: 'جمع کل', contractCount: accountingReport.contractCount, totalAmount: accountingReport.totalAmount, kind: 'total' },
  ] : [];
  const openAccountingRows = (row: any) => {
    if (row.kind === 'total') return;
    const selection = row.kind === 'unassigned' ? { kind: 'accountingUnassigned' } : { kind: 'accountingSeller', key: row.id };
    setDrilldown({ title: row.name, selection, accounting: true, requestKey });
  };
  const activeDrilldown = drilldown?.requestKey === requestKey && report ? drilldown : null;
  useEffect(() => { setDrilldown(null); }, [requestKey]);
  const contractTable = (rows: any[]) => <Table rows={rows} onRow={(row) => setDrilldown({
    title: `قرارداد ${row.contractNumber}`, description: row.statusDescription, selection: allContracts, requestKey, rows: [row],
  })} columns={[
    { key: 'contractNumber', label: 'شماره قرارداد' }, { key: 'customer', label: 'مشتری' }, { key: 'project', label: 'پروژه' },
    { key: 'statusLabel', label: 'وضعیت', render: (row) => <div><strong>{row.statusLabel}</strong><p className="mt-1 max-w-xs text-xs leading-5 text-[var(--sds-text-secondary)]">{row.statusDescription}</p></div> },
    { key: 'amount', label: 'مبلغ', render: (row) => money(row.amount) }, { key: 'responsibleSeller', label: 'مسئول فروش' }, { key: 'realizedSeller', label: 'اعتبار فروش قطعی' }
  ]} />;

  const salesView = mode === 'sales';
  const DropdownMaterial = salesView ? ErpGlassDropdowns : Fragment;
  const reportSections = visibleTabs.map(([value, label, icon]) => ({ value, label, icon }));
  const startsFromZero = report?.period?.previousLabel
    && report.cards?.previousNetRealized != null && Number(report.cards.previousNetRealized) === 0;

  return <DropdownMaterial>
    <ErpPage appearance={salesView ? 'glass' : undefined}
      title={salesView ? 'گزارش جامع فروش' : 'هوش تجاری فروش'}
      description={report ? `${report.scope?.label || ''} · آخرین به‌روزرسانی ${report.generatedAtLabel || '—'}` : undefined}
      actions={[{ label: 'به‌روزرسانی', icon: FaSync, onClick: load, disabled: loading, variant: 'outline' }]}
      backHref={salesView ? '/dashboard/sales' : undefined}>
      <ErpSection>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))]">
          <ErpField label="بازه" className="col-span-2 lg:col-span-1">
            <ErpAdaptiveSelect label="بازه" value={range} onValueChange={changeRange}>
              {rangeOptions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </ErpAdaptiveSelect>
          </ErpField>
          {range === 'custom' && <>
            <ErpField label="از"><PersianCalendarPicker value={customFrom} onChange={setCustomFrom} /></ErpField>
            <ErpField label="تا"><PersianCalendarPicker value={customTo} onChange={setCustomTo} /></ErpField>
          </>}
          {permissions?.canCompany && <ErpField label="دپارتمان" className={permissions.canSelectSeller ? 'min-w-0' : 'col-span-2 lg:col-span-1'}>
            <ErpAdaptiveSelect label="دپارتمان" value={departmentId} onValueChange={value => { setDepartmentId(value); setSellerId(''); }}>
              <option value="">کل شرکت</option>
              {departments.map(department => <option key={department.id} value={department.id}>{department.namePersian || department.name}</option>)}
            </ErpAdaptiveSelect>
          </ErpField>}
          {permissions?.canSelectSeller && <ErpField label="فروشنده" className={permissions.canCompany ? 'min-w-0' : 'col-span-2 lg:col-span-1'}>
            <ErpAdaptiveSelect label="فروشنده" value={sellerId} onValueChange={setSellerId}>
              <option value="">همه فروشندگان مجاز</option>
              {sellerOptions.filter(seller => seller.id !== 'legacy-unassigned').map(seller => <option key={seller.id} value={seller.id}>{seller.name}</option>)}
            </ErpAdaptiveSelect>
          </ErpField>}
        </div>
      </ErpSection>

      <nav aria-label="بخش‌های گزارش">
        <ErpField label="بخش گزارش" className="xl:hidden">
          <ErpAdaptiveSelect label="بخش گزارش" value={activeTab} onValueChange={changeTab}>
            {reportSections.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </ErpAdaptiveSelect>
        </ErpField>
        <div className="hidden xl:block">
          <ErpSegmentedControl appearance="toolbar" value={activeTab} onChange={changeTab} options={reportSections} />
        </div>
      </nav>

      {error && <ErpInlineState kind={report ? 'stale' : 'error'} title={report ? `به‌روزرسانی ناموفق بود؛ آخرین نتیجهٔ موفق ${report.generatedAtLabel} حفظ شده است.` : error} action={{ label: 'تلاش دوباره', onClick: load }} />}
      {loading && !report ? <ErpLoading /> : report && <>
        {activeTab === 'overview' && <div className="space-y-5">
          <ErpSection title="خلاصه عملکرد فروش" description={report.period?.label}>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Metric compactValue label="فروش قطعی خالص" value={money(report.cards.netRealized)} tone="blue" />
              {report.period?.previousLabel && <Metric compactValue label="فروش قطعی بازهٔ قبل"
                value={report.cards.previousNetRealized == null ? '—' : money(report.cards.previousNetRealized)}
                hint={report.period.previousLabel} />}
              {startsFromZero ? <Metric compactValue label="اختلاف مبلغ با بازهٔ قبل" value={money(report.cards.netRealized)}
                tone={report.cards.netRealized < 0 ? 'red' : 'teal'} />
                : report.cards.growthPercent != null && <Metric compactValue label="تغییر نسبت به بازهٔ قبل"
                  value={`${count(report.cards.growthPercent)}٪`} tone={report.cards.growthPercent < 0 ? 'red' : 'teal'} />}
            </div>
          </ErpSection>
          <Panel title="روند فروش" description="برای دیدن قراردادها، یک بازه از نمودار انتخاب کنید."><SalesTrendChart formatValue={money} data={report.trend} onSelect={(row) => openRows(`جزئیات ${row.label}`, `فیلتر نمودار: ${row.label} در دامنه ${report.scope.label}`, { kind: 'trend', key: row.key }, () => contractsForTrendPoint(report.contracts, row))} /></Panel>
          <ErpDisclosure title="شاخص‌های تکمیلی فروش" density="compact">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Metric label="فروش قطعی ناخالص" value={money(report.cards.grossRealized)} hint="رویدادهای تحقق‌یافته در بازه" />
          <Metric label="تعدیلات فروش قطعی" value={money(report.cards.adjustments)} hint="اصلاح یا لغو مؤثر در همین بازه" tone="purple" />
          <Metric label="پایپ‌لاین" value={money(report.cards.pipelineValue)} hint={`${count(report.cards.pipelineCount)} قرارداد باز`} tone="amber" />
          <Metric label="از دست رفته" value={money(report.cards.lostValue)} hint={`${count(report.cards.lostCount)} قرارداد لغو یا منقضی`} tone="red" />
          <Metric label="قرارداد قطعی" value={count(report.cards.realizedCount)} hint="امضا یا چاپ تجاری" />
          <Metric label="مشتری قطعی" value={count(report.cards.customerCount)} hint="مشتریان یکتا در فروش قطعی" tone="blue" />
          <Metric label="نرخ موفقیت قراردادهای تعیین‌تکلیف‌شده" value={report.cards.successRate == null ? 'نامشخص' : `${count(report.cards.successRate)}٪`} hint="پیش‌نویس و پایپ‌لاین باز حذف شده‌اند" tone="amber" />
            </div>
          </ErpDisclosure>
          <Panel title="وضعیت واقعی قراردادها" description="هر وضعیت همراه با معنای عملیاتی خودش نمایش داده می‌شود."><RtlHorizontalBarChart label="مبلغ قراردادها بر اساس وضعیت" formatValue={money}
            getTone={(row) => statusBarTone[row.bucket] ?? 'accent'}
            data={(report.statusDistribution as ReportStatusRow[]).map((row) => ({ ...row, label: `${resolveChartLabel(row)} · ${count(row.count)}` }))} onSelect={(row) => openRows(resolveChartLabel(row), row.description, { kind: 'status', key: row.status, commercialFlowVersion: row.commercialFlowVersion }, () => report.contracts.filter((contract: any) => contract.status === row.status && (row.commercialFlowVersion === undefined || (contract.commercialFlowVersion ?? 0) === row.commercialFlowVersion)))} /></Panel>
        </div>}

        {activeTab === 'accounting-registered' && report.permissions.canViewSellerComparisons && <div className="space-y-5">
          <Panel title="ثبت حسابداری فروشندگان" description="هر قرارداد فقط یک‌بار و بر اساس آخرین رکورد مالی معتبر در تاریخ تأیید مالی نمایش داده می‌شود.">
            <div className="mb-5">
              <ErpSegmentedControl
                value={range}
                onChange={changeRange}
                options={[
                  { value: 'month', label: 'ماه جاری تا امروز' },
                  { value: 'previousMonth', label: 'ماه قبل، کامل' },
                ]}
              />
            </div>
            {!accountingReport?.available ? <ErpInlineState kind="error" title="دادهٔ حسابداری در دسترس نیست؛ مبلغ صفر گزارش نشده است." action={{ label: 'تلاش دوباره', onClick: load }} /> : <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <Metric label="تعداد قرارداد" value={count(accountingReport.contractCount)} hint="هر قرارداد حداکثر یک‌بار" />
                <Metric label="جمع مبلغ رکورد مالی" value={rial(accountingReport.totalAmount)} hint="آخرین رکورد معتبر هر قرارداد" tone="blue" />
                <Metric label="تعارض رکورد مالی" value={count(accountingReport.conflictCount)} hint="آخرین رکورد استفاده شده و تعارض پنهان نشده است" tone={accountingReport.conflictCount ? 'amber' : 'teal'} />
              </div>
              {accountingReport.unassigned && <ErpInlineState kind="stale" title={`${count(accountingReport.unassigned.contractCount)} قرارداد به مبلغ ${rial(accountingReport.unassigned.totalAmount)} فروشندهٔ قطعی تخصیص‌یافته ندارند.`} action={{ label: 'مشاهده قراردادها', onClick: () => openAccountingRows({ ...accountingReport.unassigned, kind: 'unassigned' }) }} />}
              {accountingReport.conflictCount > 0 && <ErpInlineState kind="stale" title={`${count(accountingReport.conflictCount)} قرارداد دارای تعارض رکورد مالی است.`} action={{ label: 'مشاهده تعارض‌ها', onClick: () => setDrilldown({ title: 'تعارض‌های رکورد مالی', accounting: true, selection: { kind: 'accountingConflict' }, requestKey }) }} />}
              {accountingReport.contractCount === 0 ? <ErpEmptyState icon={FaFileInvoiceDollar} title="در این بازه قرارداد دارای رکورد مالی ثبت نشده است" description="جمع کل این بازه صفر ریال است." /> : <Table rows={accountingSummaryRows} columns={[
                { key: 'name', label: 'فروشندهٔ قطعی', render: (row) => row.kind === 'total' ? <strong>{row.name}</strong> : <ErpButton label={row.name} onClick={() => openAccountingRows(row)} variant="ghost" tone={row.kind === 'unassigned' ? 'warning' : 'primary'} className="justify-start" /> },
                { key: 'contractCount', label: 'تعداد قرارداد', render: (row) => <strong className={row.kind === 'total' ? 'text-[var(--sds-text-primary)]' : ''}>{count(row.contractCount)}</strong> },
                { key: 'totalAmount', label: 'جمع مبلغ (ریال)', render: (row) => <strong className={row.kind === 'total' ? 'text-[var(--sds-accent)]' : ''}>{rialNumber(row.totalAmount)}</strong> },
              ]} />}
            </div>}
          </Panel>
        </div>}

        {activeTab === 'contracts' && <Panel title="قراردادها">{mode === 'sales'
          ? <PagedReportRows salesReportsAPI={salesReportsAPI} key={requestKey} filters={filters} selection={allContracts}>{contractTable}</PagedReportRows>
          : contractTable(report.contracts)}</Panel>}

        {activeTab === 'customers' && <div className="grid gap-5 xl:grid-cols-[.9fr_1.1fr]"><Panel title="مشتریان بر اساس فروش قطعی">
          <RtlHorizontalBarChart label="فروش قطعی بر اساس مشتری" formatValue={money}
            data={(report.customers as ReportAmountRow[]).slice(0, 15).map((row) => ({ ...row, label: row.name }))} onSelect={(row) => openRows(`مشتری: ${row.name}`, `قراردادهای مجاز مرتبط با مشتری ${row.name}`, { kind: 'customer', key: row.id }, () => report.contracts.filter((contract: any) => contract.customerId === row.id))} /></Panel><Panel title="جزئیات مشتریان"><Table rows={report.customers} onRow={(row) => openRows(`مشتری: ${row.name}`, 'جزئیات قراردادهای مجاز این مشتری', { kind: 'customer', key: row.id }, () => report.contracts.filter((contract: any) => contract.customerId === row.id))} columns={[{ key: 'name', label: 'مشتری' }, { key: 'value', label: 'فروش قطعی', render: (row) => money(row.value) }, { key: 'contracts', label: 'قرارداد', render: (row) => count(row.contracts) }]} /></Panel></div>}

        {activeTab === 'products' && <div className="grid gap-5 xl:grid-cols-[.9fr_1.1fr]"><Panel title="محصولات و خدمات برتر">
          <RtlHorizontalBarChart label="ارزش محصولات و خدمات" formatValue={money}
            data={(report.products as ReportAmountRow[]).slice(0, 15).map((row) => ({ ...row, label: row.name }))} onSelect={(row) => openRows(`محصول: ${row.name}`, 'قراردادهای مجاز دارای این محصول', { kind: 'product', key: row.id }, () => report.contracts.filter((contract: any) => contract.productIds?.includes(row.id)))} /></Panel><Panel title="ترکیب محصول"><Table rows={report.products} onRow={(row) => openRows(`محصول: ${row.name}`, 'قراردادهای مجاز دارای این محصول', { kind: 'product', key: row.id }, () => report.contracts.filter((contract: any) => contract.productIds?.includes(row.id)))} columns={[{ key: 'name', label: 'محصول' }, { key: 'code', label: 'کد' }, { key: 'value', label: 'ارزش', render: (row) => money(row.value) }, { key: 'quantity', label: 'مقدار', render: (row) => count(row.quantity) }, { key: 'contracts', label: 'قرارداد', render: (row) => count(row.contracts) }]} /></Panel></div>}

        {activeTab === 'finance' && <div className="space-y-5"><div className="grid gap-3 sm:grid-cols-3"><Metric label="برنامه پرداخت" value={money(report.finance.plannedPaymentAmount)} hint="منبع: فروش؛ به معنی دریافت واقعی نیست" tone="amber" /><Metric label="دریافت واقعی" value={money(report.finance.receivedAmount)} hint="منبع: حسابداری" /><Metric label="مانده دریافتنی" value={money(report.finance.receivableAmount)} hint="منبع: حسابداری" tone="red" /></div><Panel title="کامل‌بودن داده حسابداری" description="داده ناقص به‌عنوان صفر نمایش داده نمی‌شود."><p className="rounded-lg border border-[var(--sds-warning-border)] bg-[var(--sds-warning-surface)] p-4 text-sm text-[var(--sds-warning)]">{count(report.finance.coverage.coveredContracts)} قرارداد از {count(report.finance.coverage.totalContracts)} قرارداد دارای اطلاعات حسابداری هستند.</p></Panel></div>}

        {activeTab === 'delivery' && <div className="space-y-5"><div className="grid gap-3 sm:grid-cols-3"><Metric label="تحویل وعده‌داده‌شده" value={count(report.delivery.promisedDeliveries)} hint="منبع: فروش" tone="amber" /><Metric label="بارگیری نهایی" value={count(report.delivery.finalizedLoadings)} hint="منبع: لجستیک" /><Metric label="خروج ثبت‌شده" value={count(report.delivery.exitedLoadings)} hint="منبع: گارد" tone="blue" /></div><Panel title="کامل‌بودن داده تحویل"><p className="rounded-lg border border-[var(--sds-info-border)] bg-[var(--sds-info-surface)] p-4 text-sm text-[var(--sds-info)]">{count(report.delivery.coverage.coveredContracts)} قرارداد از {count(report.delivery.coverage.totalContracts)} قرارداد دارای رکورد بارگیری هستند.</p></Panel></div>}

        {activeTab === 'sellers' && report.permissions.canViewSellerComparisons && <div className="space-y-5">{report.legacyUnassigned.count > 0 && <div className="rounded-xl border border-[var(--sds-warning-border)] bg-[var(--sds-warning-surface)] p-4 text-sm text-[var(--sds-warning)]"><strong>فروش قطعی تخصیص‌نیافته قدیمی:</strong> {count(report.legacyUnassigned.count)} قرارداد به ارزش {money(report.legacyUnassigned.value)}. این مقدار در کل فروش هست اما در رتبه فروشنده وارد نشده است.</div>}<Panel title="مقایسه فروشندگان" description="رتبه‌بندی فقط در دامنه مدیریتی مجاز نمایش داده می‌شود.">
          <RtlHorizontalBarChart label="فروش خالص بر اساس فروشنده" formatValue={money}
            data={(report.sellers as ReportSellerRow[]).map((row) => ({ ...row, label: row.name, value: row.netRealized }))} onSelect={(row) => openRows(`فروشنده: ${row.name}`, 'قراردادهای مجاز مرتبط با این فروشنده', { kind: 'seller', key: row.id }, () => report.contracts.filter((contract: any) => contract.responsibleSellerId === row.id || contract.realizedSellerId === row.id))} /></Panel><Panel title="شاخص‌های شفاف فروشنده"><Table rows={report.sellers} onRow={(row) => openRows(`فروشنده: ${row.name}`, 'جزئیات عملکرد قابل مشاهده', { kind: 'seller', key: row.id }, () => report.contracts.filter((contract: any) => contract.responsibleSellerId === row.id || contract.realizedSellerId === row.id))} columns={[{ key: 'name', label: 'فروشنده' }, { key: 'createdCount', label: 'قرارداد ایجادشده', render: (row) => count(row.createdCount) }, { key: 'pipelineValue', label: 'پایپ‌لاین', render: (row) => money(row.pipelineValue) }, { key: 'realizedValue', label: 'فروش قطعی', render: (row) => money(row.realizedValue) }, { key: 'adjustments', label: 'تعدیل', render: (row) => money(row.adjustments) }, { key: 'netRealized', label: 'خالص', render: (row) => money(row.netRealized) }, { key: 'lostCount', label: 'از دست رفته', render: (row) => count(row.lostCount) }]} /></Panel></div>}

        {activeTab === 'export' && mode === 'sales' && <div className="grid gap-5 xl:grid-cols-[1.1fr_.9fr]"><Panel title="سازنده خروجی" description="تنها نحوه نمایش را تغییر می‌دهد؛ ارقام و دسترسی‌ها قابل ویرایش نیستند."><div className="grid gap-4 sm:grid-cols-2"><label className="text-sm font-bold">عنوان<ErpInput value={config.title} onChange={(event) => setConfig({ ...config, title: event.target.value })} className="mt-1 w-full rounded-lg border p-2.5" /></label><label className="text-sm font-bold">زیرعنوان<ErpInput value={config.subtitle} onChange={(event) => setConfig({ ...config, subtitle: event.target.value })} className="mt-1 w-full rounded-lg border p-2.5" /></label><ErpField label="جهت">
            <ErpAdaptiveSelect label="جهت" value={config.orientation}
              onValueChange={(orientation) => setConfig({ ...config, orientation: orientation as ExportConfig['orientation'] })}>
              <option value="landscape">افقی</option>
              <option value="portrait">عمودی</option>
            </ErpAdaptiveSelect>
          </ErpField>
          <ErpField label="اندازه">
            <ErpAdaptiveSelect label="اندازه" value={config.pageSize}
              onValueChange={(pageSize) => setConfig({ ...config, pageSize: pageSize as ExportConfig['pageSize'] })}>
              <option value="A4">A4</option>
              <option value="A3">A3</option>
            </ErpAdaptiveSelect>
          </ErpField><label className="sm:col-span-2 text-sm font-bold">یادداشت اختیاری<ErpTextarea value={config.note} onChange={(event) => setConfig({ ...config, note: event.target.value })} className="mt-1 min-h-24 w-full rounded-lg border p-2.5" /></label></div><div className="mt-5 grid gap-2 sm:grid-cols-2"><label className="flex items-center gap-2 rounded-lg border p-3 text-sm font-bold"><ErpInput type="checkbox" checked={config.includeCharts} onChange={(event) => setConfig({ ...config, includeCharts: event.target.checked })} />نمودارها</label><label className="flex items-center gap-2 rounded-lg border p-3 text-sm font-bold"><ErpInput type="checkbox" checked={config.includeTables} onChange={(event) => setConfig({ ...config, includeTables: event.target.checked })} />جدول‌ها</label></div><h3 className="mt-5 font-bold">ستون‌های جدول قراردادها</h3><div className="mt-2 grid gap-2 sm:grid-cols-2">{contractColumnOptions.map(([id, label]) => <label key={id} className="flex items-center gap-2 rounded-lg border p-2 text-sm"><ErpInput type="checkbox" checked={config.contractColumns.includes(id)} onChange={() => setConfig((current) => ({ ...current, contractColumns: current.contractColumns.includes(id) ? current.contractColumns.filter((column) => column !== id) : [...current.contractColumns, id] }))} />{label}</label>)}</div><h3 className="mt-5 font-bold">بخش‌ها و ترتیب</h3><div className="mt-2 space-y-2">{sectionOptions.filter(([id]) => !['sellers', 'accountingRegistered'].includes(id) || report.permissions.canViewSellerComparisons).map(([id, label]) => { const selected = config.sections.includes(id); return <div key={id} className="flex items-center gap-2 rounded-lg border p-2"><ErpInput type="checkbox" checked={selected} onChange={() => setConfig((current) => ({ ...current, sections: selected ? current.sections.filter((section) => section !== id) : [...current.sections, id] }))} /><span className="flex-1 text-sm font-bold">{label}</span>{selected && <><ErpPressable type="submit" onClick={() => moveSection(id, -1)} className="rounded border px-2">↑</ErpPressable><ErpPressable type="submit" onClick={() => moveSection(id, 1)} className="rounded border px-2">↓</ErpPressable></>}</div>; })}</div><div className="mt-5 flex flex-wrap gap-2"><ErpPressable type="submit" disabled={exporting} onClick={() => runExport('pdf')} className="inline-flex items-center gap-2 rounded-lg bg-[var(--sds-danger)] px-4 py-2 font-bold text-[var(--sds-text-inverse)]"><FaFilePdf />PDF</ErpPressable><ErpPressable type="submit" disabled={exporting} onClick={() => runExport('xlsx')} className="inline-flex items-center gap-2 rounded-lg bg-[var(--sds-success)] px-4 py-2 font-bold text-[var(--sds-text-inverse)]"><FaDownload />Excel</ErpPressable><ErpPressable type="submit" disabled={exporting} onClick={() => runExport('print')} className="inline-flex items-center gap-2 rounded-lg bg-[var(--sds-surface-raised)] px-4 py-2 font-bold text-[var(--sds-text-primary)]"><FaPrint />چاپ</ErpPressable></div>{exporting && <ErpInlineState className="mt-3" kind="empty" title="در حال آماده‌سازی خروجی…" />}{exportFeedback && <ErpInlineState className="mt-3" {...exportFeedback} />}</Panel><Panel title="پیش‌تنظیم‌ها" description="هنگام استفاده، دسترسی فعلی دوباره اعمال می‌شود."><ErpSearchableSelect aria-label="انتخاب پیش‌تنظیم" onChange={(event) => {
            const preset = presets.find((row) => row.id === event.target.value);
            if (preset?.configuration) applyPreset(preset.configuration);
          }}>
            <option value="">انتخاب پیش‌تنظیم</option>
            {presets.map((preset) => <option key={preset.id} value={preset.id}>
              {preset.name} · {preset.visibility === 'PERSONAL' ? 'شخصی' : preset.visibility === 'DEPARTMENT' ? 'دپارتمان' : 'شرکت'}
            </option>)}
          </ErpSearchableSelect>
          <div className="mt-4 space-y-3">
            <ErpInput value={presetName} onChange={(event) => setPresetName(event.target.value)} placeholder="نام پیش‌تنظیم" className="mt-1 w-full" />
            <ErpAdaptiveSelect label="دسترسی پیش‌تنظیم" value={presetVisibility} onValueChange={setPresetVisibility}>
              <option value="PERSONAL">شخصی</option>
              {report.permissions.canManage && <option value="DEPARTMENT">دپارتمان</option>}
              {report.permissions.canCompany && <option value="COMPANY">کل شرکت</option>}
            </ErpAdaptiveSelect><ErpPressable type="submit" onClick={savePreset} className="inline-flex items-center gap-2 rounded-lg bg-[var(--sds-accent)] px-4 py-2 font-bold text-[var(--sds-text-inverse)]"><FaSave />ذخیره پیش‌تنظیم</ErpPressable>{presetError && <ErpInlineState kind="error" title={presetError} />}</div></Panel></div>}
      </>}
    {activeDrilldown && <ErpSheet open={true} onClose={() => setDrilldown(null)}
      title={activeDrilldown.title} presentation="modal" size="wide">
      {activeDrilldown.description && <p className="mb-3 text-sm text-[var(--sds-text-secondary)]">{activeDrilldown.description}</p>}
      {activeDrilldown.rows ? <ContractDrilldownRows rows={activeDrilldown.rows} /> :
        <PagedReportRows salesReportsAPI={salesReportsAPI} key={JSON.stringify(activeDrilldown.selection)} filters={filters} selection={activeDrilldown.selection}>
          {(rows) => activeDrilldown.accounting ? <AccountingDrilldownRows rows={rows} />
            : <ContractDrilldownRows rows={rows} showTrendEvents={activeDrilldown.selection.kind === 'trend'} />}
        </PagedReportRows>}
    </ErpSheet>}
    </ErpPage>
  </DropdownMaterial>;
}
