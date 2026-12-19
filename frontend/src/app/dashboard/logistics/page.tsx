'use client';
import { loadingAllocationRequiredMessage, loadingFinalizationPrerequisite } from '@/features/logistics/loadingFinalization';
import { useEffect, useRef, useState } from 'react';
import { FaBan, FaChartBar, FaCheck, FaClipboardList, FaPlus, FaUndoAlt, FaSync, FaTrash, FaTruck, FaUsers } from 'react-icons/fa';
import { ErpListContent, ErpBadge, ErpButton, ErpEmptyState, ErpInlineState, ErpMetricGrid, ErpLoading, ErpSection, ErpWorkspaceLanding, ErpWorkspaceLandingHeader, ErpWorkspaceLandingGroups, ErpShortcutGroup, type ErpMetric } from '@/components/erp';
import { dashboardAPI, logisticsAPI } from '@/lib/api';
import { hrDutyApi, type DestinationDuty } from '@/features/hr-duties/hrDutyApi';
import { destinationDutyHref } from '@/features/cross-workspace-duties/dutyDestination';
import { userFacingError } from '@/features/dispatch/userFacingError';
import { dispatchCaseReference } from '@/features/dispatch-case/dispatchCasePresentation';
import { StatusBadge, dateFa } from './logistics-ui';
import { logisticsReportsAPI } from '@/features/logistics/logisticsReportsApi';

export default function LogisticsDashboardPage() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [availability, setAvailability] = useState<any>({});
  const [duties, setDuties] = useState<DestinationDuty[]>([]);
  const [dutyError, setDutyError] = useState('');
  const [canViewReports, setCanViewReports] = useState(false);

  const loadVersion = useRef(0);
  const load = () => {
    const version = ++loadVersion.current;
    const current = () => version === loadVersion.current;
    setLoading(true);
    setError('');
    setDutyError('');
    void logisticsAPI.getDashboard().then(response => {
      if (!current()) return;
      if (response.data.success) setData(response.data.data);
      else setError('دریافت داشبورد لجستیک ناموفق بود.');
    }).catch(error => {
      if (current()) setError(userFacingError(error, 'دریافت داشبورد لجستیک ناموفق بود.'));
    }).finally(() => { if (current()) setLoading(false); });
    void dashboardAPI.getActionAvailability('logistics').then(response => {
      if (current()) setAvailability(response.data.data || {});
    }).catch(() => { if (current()) setAvailability({}); });
    void hrDutyApi.list('logistics', 'assigned').then(response => {
      if (current()) setDuties(response.data.data);
    }).catch(() => {
      if (current()) setDutyError('دریافت وظایف ناموفق بود. از صفحه وظایف دوباره تلاش کنید.');
    });
  };
  useEffect(() => {
    load();
    const controller = new AbortController();
    void logisticsReportsAPI.access(controller.signal).then(() => {
      if (!controller.signal.aborted) setCanViewReports(true);
    }).catch(() => undefined);
    return () => { loadVersion.current++; controller.abort(); };
  }, []);
  if (loading && !data) return <ErpLoading />;
  const metrics: ErpMetric[] = [
    { label: 'پیش‌نویس‌ها', value: (data?.metrics?.drafts || 0).toLocaleString('fa-IR'), icon: FaClipboardList, tone: 'warning', href: '/dashboard/logistics/loadings?status=DRAFT', hint: 'مشاهده ←' },
    { label: 'نهایی‌شده', value: (data?.metrics?.finalized || 0).toLocaleString('fa-IR'), icon: FaTruck, tone: 'success', href: '/dashboard/logistics/loadings?status=FINALIZED', hint: 'مشاهده ←' },
    { label: 'لغوشده', value: (data?.metrics?.cancelled || 0).toLocaleString('fa-IR'), icon: FaBan, tone: 'danger', href: '/dashboard/logistics/loadings?status=CANCELLED', hint: 'مشاهده ←' },
    { label: 'راننده فعال', value: (data?.metrics?.drivers || 0).toLocaleString('fa-IR'), icon: FaUsers, tone: 'info', href: '/dashboard/security/vehicles?operation=queue', hint: 'مشاهده ←' },
  ];
  const recent = data?.recent || [];
  const pendingDuties = duties.filter(duty => duty.status === 'OPEN').slice(0, 4);
  const register = { label: 'بارگیری‌ها', icon: FaClipboardList, href: '/dashboard/logistics/loadings' };
  return <ErpWorkspaceLanding fill>
    <ErpWorkspaceLandingHeader title="داشبورد لجستیک"
      primaryAction={availability.CREATE_LOADING?.enabled ? { label: 'بارگیری جدید', icon: FaPlus, href: '/dashboard/logistics/loadings/new' } : register}
      secondaryActions={[{ label: 'به‌روزرسانی', icon: FaSync, disabled: loading, onClick: load }]} />
    <ErpWorkspaceLandingGroups>
      <ErpShortcutGroup title="بارگیری و دریافت" items={[
        register,
        { label: 'مرجوعی‌ها', icon: FaUndoAlt, href: '/dashboard/logistics/returns' },
      ]} />
      <ErpShortcutGroup title="پیگیری" items={[
        ...(canViewReports ? [{ label: 'گزارش‌های لجستیک', icon: FaChartBar, href: '/dashboard/logistics/reports' }] : []),
        { label: 'پرونده‌های مرجوعی پروژه', icon: FaUndoAlt, href: '/dashboard/logistics/returns/project' },
        { label: 'وظایف', icon: FaClipboardList, href: '/dashboard/logistics/duties' },
      ]} />
      <div className="min-w-0 space-y-4 sm:col-span-2">
    {error && <ErpInlineState kind="error" title={error} action={{ label: 'تلاش دوباره', onClick: load }} />}
    {data && <ErpMetricGrid density="compact" items={metrics} />}
    {data && <ErpSection title="آخرین بارگیری‌ها" actions={[{ label: 'مشاهده همه', href: '/dashboard/logistics/loadings', variant: 'ghost' }]}>
      <ErpListContent<any> rows={recent} rowKey={row => row.id} density="compact"
        columns={[
          { id: 'loading', header: 'بارگیری / مشتری', priority: 'primary', cell: row => <>
            <ErpButton label={dispatchCaseReference(row.loadingNumber)} variant="ghost"
              href={`/dashboard/logistics/loadings/${row.id}`} />
            <p className="font-bold">{row.customerName || 'مشتری ثبت نشده'}</p>
            <p className="text-sm sds-text-secondary">{row.projectName || 'پروژه ثبت نشده'}</p>
          </> },
          { id: 'drivers', header: 'راننده / شماره پلاک', cell: row => row.drivers?.length
            ? <div className="space-y-2">
                {row.drivers.map(({ driverName, plate }: { driverName: string | null; plate: string | null }, index: number) => (
                  <div key={index}>
                    <p className="font-semibold">{driverName || 'بدون راننده'}</p>
                    <p className="whitespace-nowrap text-sm sds-text-secondary"><bdi dir="ltr">{plate || '—'}</bdi></p>
                  </div>
                ))}
              </div>
            : 'بدون راننده' },
          { id: 'status', header: 'وضعیت', mobilePlacement: 'header', cell: row => <>
            <StatusBadge status={row.status} />
            {loadingFinalizationPrerequisite(row) === 'CANONICAL_ALLOCATION_REQUIRED' &&
              <p className="text-xs sds-text-secondary">{loadingAllocationRequiredMessage}</p>}
          </> },
          { id: 'date', header: 'تاریخ بارگیری', cell: row => dateFa(row.loadingDate) },
          { id: 'lines', header: 'اقلام', cell: row => (row.lineCount ?? 0).toLocaleString('fa-IR') },
        ]}
        rowActionMode="menu"
        rowActions={row => {
          const href = `/dashboard/logistics/loadings/${encodeURIComponent(row.id)}`;
          const partnerDraft = row.sourceKind === 'PARTNER_CASE' && row.status === 'DRAFT';
          const actionHref = (action: string) => partnerDraft
            ? `/dashboard/logistics/loadings?loadingId=${encodeURIComponent(row.id)}&action=${action}`
            : `${href}?action=${action}`;
          const canEdit = row.status === 'DRAFT' && availability.EDIT_LOADING?.enabled === true;
          return [
            { label: 'مشاهده', href },
            ...(canEdit ? [{ label: 'ادامه پیش‌نویس', href: `/dashboard/logistics/loadings/new?draftId=${encodeURIComponent(row.id)}` }] : []),
            ...(availability.FINALIZE_LOADING?.enabled && loadingFinalizationPrerequisite(row) === 'CANONICAL_ALLOCATION_PRESENT'
              ? [{ label: 'نهایی‌سازی', icon: FaCheck, href: href + '?action=finalize' }] : []),
            ...(row.status !== 'CANCELLED' && availability.CANCEL_LOADING?.enabled
              ? [{ label: 'لغو بارگیری', icon: FaBan, href: actionHref('cancel'), tone: 'danger' as const }] : []),
            ...(canEdit
              ? [{ label: 'حذف پیش‌نویس', icon: FaTrash, href: actionHref('delete'), tone: 'danger' as const }] : []),
          ];
        }}
        emptyState={<ErpEmptyState title="هنوز بارگیری ثبت نشده است" icon={FaTruck} />} />
    </ErpSection>}
    <ErpSection title="وظایف نیازمند اقدام" actions={[{ label: 'همه وظایف', href: '/dashboard/logistics/duties', variant: 'ghost' }]}>
      {dutyError && <ErpInlineState kind="error" title={dutyError} />}
      <div className="divide-y divide-[var(--sds-border-subtle)]">
        {pendingDuties.map(duty => <div key={duty.id} className="flex flex-wrap items-center gap-3 py-4">
          <div className="min-w-0 flex-1"><p className="font-semibold">{duty.fields.title || 'وظیفه سازمانی'}</p><p className="text-xs sds-text-secondary">مهلت: {duty.dueAtDisplay}</p></div>
          <ErpBadge tone={duty.overdue ? 'danger' : 'info'}>{duty.overdue ? 'گذشته از موعد' : 'باز'}</ErpBadge>
          {duty.detailAvailable && <ErpButton label="انجام وظیفه" href={destinationDutyHref('logistics', duty)} variant="soft" />}
        </div>)}
        {!dutyError && !pendingDuties.length && <ErpEmptyState title="وظیفه بازی برای شما وجود ندارد" />}
      </div>
    </ErpSection>
      </div>
    </ErpWorkspaceLandingGroups>
  </ErpWorkspaceLanding>;
}
