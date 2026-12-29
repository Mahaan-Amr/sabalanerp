'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useRouter } from 'next/navigation';
import {
  FaBuilding,
  FaCalendarAlt,
  FaChartLine,
  FaClipboardList,
  FaCog,
  FaDatabase,
  FaExclamationTriangle,
  FaFileContract,
  FaPercent,
  FaPlus,
  FaShieldAlt,
  FaSync,
  FaUserCog,
  FaUserShield,
  FaUsers,
} from 'react-icons/fa';
import {
  ErpListContent,
  ErpButton,
  ErpWorkspaceLandingHeader,
  ErpEmptyState,
  ErpInlineState,
  ErpLoading,
  ErpShortcutGroup,
  ErpWorkspaceLanding,
  ErpMetricCard,
  ErpWorkspaceLandingGroups,
} from '@/components/erp';
import { WorkspaceSwitcher } from '@/components/WorkspaceSwitcher';
import { LAST_WORKSPACE_STORAGE_KEY, useWorkspace, type WorkspaceInfo } from '@/contexts/WorkspaceContext';
import { resolveDashboardEntry } from './dashboardRouteGuard';
import { dashboardAPI } from '@/lib/api';
import { formatPrice } from '@/lib/numberFormat';
import PersianCalendar from '@/lib/persian-calendar';
import { SalesContractStatus } from '@/features/sales/SalesContractIdentity';

interface DashboardStats {
  contracts: {
    total: number;
    pending: number;
    signed: number;
    draft: number;
    approved: number;
    printed: number;
    cancelled: number;
    expired: number;
  };
  customers: { total: number };
  realizedSales: {
    total: number;
    average: number | null;
    successRate: number | null;
    realizedContracts: number;
  };
  recentContracts: RecentContract[];
}

interface RecentContract {
  commercialFlowVersion?: number;
  partnerCommercialStatus?: string;
  id: string;
  contractNumber: string;
  titlePersian: string;
  status: string;
  totalAmount: number | string | null;
  customer: { firstName: string; lastName: string; companyName: string | null };
  createdAt: string;
}

export default function DashboardPage() {
  const { user, loading } = useAuth();
  const { accessibleWorkspaces, loading: workspaceLoading } = useWorkspace();
  if (loading || workspaceLoading || !user) return <ErpLoading />;
  return <DashboardEntry key={user.id} role={user.role} workspaces={accessibleWorkspaces} />;
}

function DashboardEntry({ role, workspaces }: { role: string; workspaces: WorkspaceInfo[] }) {
  const router = useRouter();
  const [lastWorkspace] = useState(() => localStorage.getItem(LAST_WORKSPACE_STORAGE_KEY));
  const { destination, managerial } = resolveDashboardEntry(role, workspaces, lastWorkspace);
  const [noPartnerRoute, setNoPartnerRoute] = useState(false);

  useEffect(() => {
    if (destination) {
      router.replace(destination);
      return;
    }
    if (managerial) return;
    let active = true;
    async function findPartnerRoute() {
      for (const path of ['/dashboard/sales/partners', '/dashboard/sales/contracts/create',
        '/dashboard/sales/partner-inquiries', '/dashboard/sales/partner-cases']) {
        try {
          const response = await dashboardAPI.getRouteAvailability(path);
          if (!active) return;
          if (response.data.data.allowed === true) { router.replace(path); return; }
        } catch { if (!active) return; }
      }
      if (active) setNoPartnerRoute(true);
    }
    void findPartnerRoute();
    return () => { active = false; };
  }, [destination, managerial, router]);

  if (destination || (!managerial && !noPartnerRoute)) return <ErpLoading />;
  if (!managerial) return <ErpEmptyState icon={FaFileContract} title="اطلاعاتی برای نمایش وجود ندارد" />;
  if (!workspaces.some(workspace => workspace.id === 'sales')) {
    return (
      <ErpWorkspaceLanding fill>
        <ErpWorkspaceLandingHeader title="داشبورد اصلی" primaryAction={{
          label: 'پیگیری مدیریتی رسیدهای تحویل', href: '/dashboard/delivery-receipt-management', icon: FaClipboardList,
        }} />
        <WorkspaceSwitcher variant="grid" compact />
      </ErpWorkspaceLanding>
    );
  }
  return <ManagementDashboard admin={role === 'ADMIN'} />;
}

function ManagementDashboard({ admin }: { admin: boolean }) {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pendingRequest = useRef<AbortController | null>(null);
  const fetchDashboardData = useCallback(async () => {
    if (pendingRequest.current) return;
    const controller = new AbortController();
    pendingRequest.current = controller;
    try {
      setLoading(true);
      setError(null);
      const response = await dashboardAPI.getStats({ signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!response.data.success) throw new Error('خطا در دریافت اطلاعات داشبورد');
      setStats(response.data.data);
    } catch (reason: any) {
      if (controller.signal.aborted) return;
      setError(reason.response?.data?.error || reason.message || 'خطا در ارتباط با سرور');
    } finally {
      if (!controller.signal.aborted) {
        pendingRequest.current = null;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchDashboardData();
    return () => {
      pendingRequest.current?.abort();
      pendingRequest.current = null;
    };
  }, [fetchDashboardData]);

  const amount = (value: number | string | null | undefined) => formatPrice(value, 'تومان');
  const count = (value: number) => value.toLocaleString('fa-IR');

  return (
    <ErpWorkspaceLanding fill>
      <ErpWorkspaceLandingHeader title="داشبورد اصلی" primaryAction={{
        label: loading ? 'در حال به‌روزرسانی' : 'به‌روزرسانی',
        icon: FaSync, onClick: fetchDashboardData, disabled: loading,
      }} />
      {stats ? <ErpWorkspaceLandingGroups>
        <div className="min-w-0 space-y-5 sm:col-span-2">
          {error && <ErpInlineState kind="error" title={error} action={{ label: 'تلاش مجدد', onClick: fetchDashboardData }} />}

          <div role="region" aria-label="شاخص‌های کلیدی" className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            <ErpMetricCard compactValue label="کل قراردادها" value={count(stats.contracts.total)} tone="primary" href="/dashboard/sales/contracts" />
            <ErpMetricCard compactValue label="در انتظار تأیید" value={count(stats.contracts.pending)} tone="warning" href="/dashboard/sales/contracts?status=PENDING_APPROVAL" />
            <ErpMetricCard compactValue label="امضا شده" value={count(stats.contracts.signed)} tone="success" href="/dashboard/sales/contracts?status=SIGNED" />
            <ErpMetricCard compactValue label="کل مشتریان" value={count(stats.customers.total)} tone="info" href="/dashboard/crm/customers" />
          </div>

          <section className="space-y-3" aria-labelledby="contract-summary-title">
            <h2 id="contract-summary-title" className="text-lg font-black text-[var(--sds-text-primary)]">خلاصه قراردادها</h2>
            <div role="region" aria-label="خلاصه وضعیت قراردادها" className="grid gap-3 grid-cols-2 lg:grid-cols-4">
              <ErpMetricCard compactValue label="پیش‌نویس" value={count(stats.contracts.draft)} tone="neutral" href="/dashboard/sales/contracts?status=DRAFT" />
              <ErpMetricCard compactValue label="تأیید شده" value={count(stats.contracts.approved)} tone="info" href="/dashboard/sales/contracts?status=APPROVED" />
              <ErpMetricCard compactValue label="چاپ شده" value={count(stats.contracts.printed)} tone="purple" href="/dashboard/sales/contracts?status=PRINTED" />
              <ErpMetricCard compactValue label="لغو یا منقضی" value={count(stats.contracts.cancelled + stats.contracts.expired)} tone="danger" href="/dashboard/sales/contracts?status=CANCELLED%2CEXPIRED" />
            </div>
          </section>

          <section className="space-y-3" aria-labelledby="realized-sales-title">
            <h2 id="realized-sales-title" className="text-lg font-black text-[var(--sds-text-primary)]">فروش قطعی <span className="sds-text-secondary text-xs font-normal">از ابتدا تا امروز</span></h2>
            <div role="region" aria-label="شاخص‌های فروش قطعی از ابتدا تا امروز" className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
              <ErpMetricCard compactValue label="فروش قطعی خالص" value={amount(stats.realizedSales.total)} tone="primary" href="/dashboard/sales/reports?period=all" />
              <ErpMetricCard compactValue label="میانگین قرارداد قطعی" value={stats.realizedSales.average == null ? '—' : amount(stats.realizedSales.average)} tone="warning" href="/dashboard/sales/reports?period=all" />
              <ErpMetricCard compactValue label="نرخ موفقیت" value={stats.realizedSales.successRate == null ? '—' : `${count(stats.realizedSales.successRate)}٪`} tone="success" href="/dashboard/sales/reports?period=all" />
            </div>
          </section>

          <section className="space-y-3" aria-labelledby="recent-contracts-title">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="recent-contracts-title" className="text-lg font-black text-[var(--sds-text-primary)]">قراردادهای اخیر</h2>
              <ErpButton label="مشاهده همه" href="/dashboard/sales/contracts" tone="neutral" variant="ghost" />
            </div>
            <ErpListContent density="compact" rows={stats.recentContracts} rowKey={contract => contract.id} rowClassName={() => 'relative'}
              emptyState={<ErpEmptyState icon={FaFileContract} title="هنوز قراردادی ثبت نشده است" />}
              columns={[
                { id: 'contract', header: 'قرارداد', mobilePlacement: 'header', cell: contract => (
                  <ErpButton label={contract.titlePersian || contract.contractNumber} href={`/dashboard/sales/contracts/${contract.id}`} variant="ghost" className="text-start after:absolute after:inset-0" />
                ) },
                { id: 'customer', header: 'مشتری', cell: contract => contract.customer.companyName || `${contract.customer.firstName} ${contract.customer.lastName}`.trim() },
                { id: 'date', header: 'تاریخ', cell: contract => PersianCalendar.formatForDisplay(contract.createdAt) },
                { id: 'amount', header: 'مبلغ', cell: contract => contract.totalAmount == null ? '—' : amount(contract.totalAmount) },
                { id: 'status', header: 'وضعیت', mobilePlacement: 'header', cell: contract => <SalesContractStatus contract={contract} /> },
              ]}
            />
          </section>

          <section className="space-y-3" aria-labelledby="workspaces-title">
            <h2 id="workspaces-title" className="text-lg font-black text-[var(--sds-text-primary)]">فضاهای کاری</h2>
            <WorkspaceSwitcher variant="grid" compact />
          </section>
        </div>
        <ErpShortcutGroup
          title="عملیات سریع"
          items={[
            { label: 'قرارداد جدید', href: '/dashboard/sales/contracts/create', icon: FaPlus },
            { label: 'مشتری جدید', href: '/dashboard/crm/customers/create', icon: FaUsers },
            { label: 'گزارش فروش', href: '/dashboard/sales/reports', icon: FaChartLine },
            { label: 'پیگیری مدیریتی رسیدهای تحویل', href: '/dashboard/delivery-receipt-management', icon: FaClipboardList },
          ]}
        />

        {admin && (
          <ErpShortcutGroup
            title="مدیریت سیستم"
            items={[
              { label: 'مدیریت کاربران', href: '/dashboard/hr/users', icon: FaUserCog },
              { label: 'پرسنل', href: '/dashboard/hr/personnel', icon: FaUsers },
              { label: 'اختیار و مسئولیت', href: '/dashboard/hr/permissions', icon: FaShieldAlt },
              { label: 'بخش‌ها', href: '/dashboard/departments', icon: FaBuilding },
              { label: 'تنظیمات', href: '/dashboard/admin/settings', icon: FaCog },
              { label: 'تخفیف قرارداد', href: '/dashboard/admin/discount-settings', icon: FaPercent },
              { label: 'تقویم سالیانه', href: '/dashboard/admin/sabalan-calendar', icon: FaCalendarAlt },
              { label: 'امنیت سیستم', href: '/dashboard/admin/security', icon: FaUserShield },
              { label: 'گزارش‌های مدیریتی', href: '/dashboard/admin/reports', icon: FaChartLine },
              { label: 'پشتیبان‌گیری و بازیابی', href: '/dashboard/admin/system-recovery', icon: FaDatabase },
              { label: 'کنترل صورت‌حساب ارسال', href: '/dashboard/admin/shipment-statements', icon: FaFileContract },
            ]}
          />
        )}
      </ErpWorkspaceLandingGroups> : loading ? <ErpLoading /> : error ? (
        <ErpEmptyState icon={FaExclamationTriangle} title="خطا در دریافت اطلاعات" description={error}
          action={{ label: 'تلاش دوباره', onClick: fetchDashboardData, variant: 'solid', tone: 'primary' }} />
      ) : <ErpEmptyState icon={FaFileContract} title="اطلاعاتی برای نمایش وجود ندارد" />}
    </ErpWorkspaceLanding>
  );
}
