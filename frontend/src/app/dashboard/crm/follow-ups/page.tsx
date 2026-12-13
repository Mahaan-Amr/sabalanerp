'use client';
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { FaEye, FaPlus, FaTasks, FaUserPlus } from 'react-icons/fa';
import { ErpBadge, ErpEmptyState, ErpListPage, ErpLoading, ErpPagination, ErpSegmentedControl, type ErpAction, type ErpColumn } from '@/components/erp';
import { useWorkspace, WORKSPACES, WORKSPACE_PERMISSIONS } from '@/contexts/WorkspaceContext';
import { QuickContactForm } from '@/features/crm/QuickContactForm';
import { FollowUpReportDetails, FollowUpReviewBadge, type FollowUpReportRow } from '@/features/crm/FollowUpReportDetails';
import { crmAPI, dashboardAPI } from '@/lib/api';
import { crmPersonName, crmUserName } from '@/lib/crmPipeline';
import PersianCalendar from '@/lib/persian-calendar';
import { getCrmPermissions } from '@/lib/permissions';

const followUpsPath = '/dashboard/crm/follow-ups';
const reportsTitle = 'گزارش‌های پیگیری';

const reviewViews = [
  { value: 'history', label: 'تاریخچه' },
  { value: 'pending', label: 'صف بررسی' },
] as const;

export default function FollowUpsPage() {
  return <Suspense fallback={<ErpLoading />}><FollowUpsRoute /></Suspense>;
}

function FollowUpsRoute() {
  const customerId = useSearchParams().get('customerId') || undefined;
  const [permissions, setPermissions] = useState<ReturnType<typeof getCrmPermissions>>();
  const { getWorkspacePermission } = useWorkspace();
  const crmAccess = getWorkspacePermission(WORKSPACES.CRM);
  const canEditWorkspace = crmAccess === WORKSPACE_PERMISSIONS.EDIT || crmAccess === WORKSPACE_PERMISSIONS.ADMIN;

  useEffect(() => {
    let active = true;
    dashboardAPI.getProfile().then(({ data }) => {
      if (active && data.success) setPermissions(getCrmPermissions(data.data));
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  return (
    <FollowUpsList key={customerId ?? ''} customerId={customerId}
      canCreateContact={Boolean(permissions?.canCreateCustomers)}
      canCreateReport={Boolean(permissions?.canCreateFollowUps && canEditWorkspace)} />
  );
}

function FollowUpsList({ customerId, canCreateContact, canCreateReport }: {
  customerId?: string;
  canCreateContact: boolean;
  canCreateReport: boolean;
}) {
  const router = useRouter();
  const [contactName, setContactName] = useState('');
  const [contactSheetOpen, setContactSheetOpen] = useState(false);
  const [rows, setRows] = useState<FollowUpReportRow[]>([]);
  const [canReview, setCanReview] = useState(false);
  const [view, setView] = useState<'history' | 'pending'>('history');
  const [openReport, setOpenReport] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, pages: 1 });
  const { page, limit } = pagination;

  useEffect(() => {
    if (!customerId) return;
    const controller = new AbortController();
    crmAPI.getCustomerOptions({ id: customerId }, controller.signal).then(({ data }) => {
      if (controller.signal.aborted || !data.success) return;
      const customer = data.data.find(option => option.id === customerId);
      if (customer) setContactName(crmPersonName(customer));
    }).catch(() => undefined);
    return () => controller.abort();
  }, [customerId]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(false);
    crmAPI.getFollowUps({ page, limit, customerId, review: view === 'pending' ? 'pending' : undefined }, controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!data.success) {
        setLoadError(true);
        return;
      }
      setRows(data.data);
      setCanReview(data.permissions?.canReview === true);
      setPagination({ ...data.pagination, page: Math.min(page, Math.max(data.pagination.pages, 1)) });
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [customerId, page, limit, retry, view]);

  const columns: ErpColumn<FollowUpReportRow>[] = [
    {
      id: 'summary',
      header: 'گزارش',
      priority: 'primary',
      cell: (row) => (
        <div>
          <p className="line-clamp-2 font-semibold">{row.summary || 'خلاصه صوتی'}</p>
          <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">{row.potentialProject?.title || crmPersonName(row.customer)}</p>
        </div>
      ),
    },
    { id: 'type', header: 'نوع ارتباط', cell: (row) => <ErpBadge tone="info">{row.communicationType}</ErpBadge>, priority: 'secondary' },
    { id: 'review', header: 'وضعیت بررسی', cell: (row) => <FollowUpReviewBadge status={row.reviewStatus} />, priority: 'secondary' },
    { id: 'seller', header: 'فروشنده', cell: (row) => crmUserName(row.seller), priority: 'meta' },
    { id: 'date', header: 'زمان', cell: (row) => PersianCalendar.formatForDisplay(row.happenedAt), priority: 'meta' },
  ];

  const customerQuery = customerId ? `?customerId=${encodeURIComponent(customerId)}` : '';
  const createReport: ErpAction = { label: 'ثبت گزارش', href: `${followUpsPath}/create${customerQuery}`, icon: FaPlus, tone: 'primary', variant: 'solid' };
  const actions: ErpAction[] = [];
  if (customerId) actions.push({ label: 'همه گزارش‌ها', href: followUpsPath, variant: 'ghost' });
  if (canCreateReport) actions.push(createReport);
  if (canCreateContact && !customerId) actions.push({
    label: 'مخاطب جدید', icon: FaUserPlus, tone: 'primary', variant: 'outline', onClick: () => setContactSheetOpen(true),
  });

  return (
    <ErpListPage
      title={customerId ? contactName || 'گزارش‌های پیگیری مخاطب' : reportsTitle}
      eyebrow={customerId ? reportsTitle : 'ارتباط با مشتری'}
      actions={actions}
      sectionNavigation={canReview && <ErpSegmentedControl
        options={[...reviewViews]} value={view} mobileColumns={2}
        onChange={next => {
          setView(next);
          setPagination(previous => ({ ...previous, page: 1 }));
        }} />}
      rows={loadError ? [] : rows}
      rowKey={(row) => row.id}
      columns={columns}
      rowActionMode="menu"
      rowActions={row => [{
        label: canReview && row.reviewStatus !== 'REVIEWED' ? 'بررسی گزارش' : 'مشاهده گزارش',
        icon: FaEye, onClick: () => setOpenReport(row.id),
      }]}
      isLoading={loading}
      emptyState={loadError
        ? <ErpEmptyState title="دریافت گزارش‌های پیگیری ناموفق بود" action={{ label: 'تلاش دوباره', onClick: () => setRetry(attempt => attempt + 1) }} />
        : view === 'pending' ? <ErpEmptyState icon={FaTasks} title="گزارشی در انتظار بررسی نیست" />
          : <ErpEmptyState icon={FaTasks} title="گزارش پیگیری ثبت نشده است" action={canCreateReport ? createReport : undefined} />}
      footer={!loadError && <ErpPagination currentPage={page} totalPages={pagination.pages} totalItems={pagination.total} itemsPerPage={limit} onPageChange={(page) => setPagination((prev) => ({ ...prev, page }))} itemLabel="گزارش" />}
    >
      {contactSheetOpen && <QuickContactForm onClose={() => setContactSheetOpen(false)} onOpenContact={(id) => {
        setContactSheetOpen(false);
        router.push(`${followUpsPath}?customerId=${encodeURIComponent(id)}`);
      }} />}
      {openReport && <FollowUpReportDetails key={openReport} reportId={openReport} canCorrect={canCreateReport}
        onClose={() => setOpenReport(undefined)} onSaved={() => {
          setOpenReport(undefined);
          setRetry(attempt => attempt + 1);
        }} />}
    </ErpListPage>
  );
}
