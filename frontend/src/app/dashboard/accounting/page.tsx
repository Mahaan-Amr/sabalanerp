'use client';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { isAxiosError } from 'axios';
import { FaBalanceScale, FaClipboardCheck, FaChartLine, FaMoneyCheckAlt, FaSync } from 'react-icons/fa';
import {
  ErpActionMenu,
  ErpShortcutGroup,
  ErpGlassDropdowns,
  ErpSection,
  ErpDisclosure,
  ErpWorkspaceLanding,
  ErpWorkspaceLandingGroups,
  ErpWorkspaceLandingHeader,
  ErpInlineState,
  ErpPage,
} from '@/components/erp';
import { accountingAPI, hrHiringMetricsAPI } from '@/lib/api';
import { useWorkspace } from '@/contexts/WorkspaceContext';
import { useAuth } from '@/contexts/AuthContext';
import { AccountingWorkInbox } from '@/features/accounting/AccountingWorkInbox';
import { accountingGroupHref, accountingNavigationGroups } from '@/features/accounting/accountingNavigation';
import { AccountingFinancialTrend } from '@/features/accounting/AccountingFinancialTrend';
import { AccountingDashboardSkeleton, AccountingPendingLinks, AccountingOperationalMetricGrid } from '@/features/accounting/AccountingDashboardPresentation';
import {
  pendingFinancialTrend,
  failFinancialTrend,
  resolveFinancialTrend,
  type FinancialTrendRange,
  type FinancialTrendState,
} from '@/features/accounting/accountingFinancialTrendState';
import {
  clearHrHiringMetrics,
  pendingHrHiringMetrics,
  resolveHrHiringMetrics,
  type HrHiringMetricsState,
} from '@/features/accounting/hrHiringMetricsState';
import AccountingDeadlinesPanel from '@/features/accounting/AccountingDeadlinesPanel';
import {
  reduceAccountingWorkspaceLoad,
  type DeadlineBucket,
} from '@/features/accounting/accountingDeadlines';
import {
  canonicalizeAccountingDashboardQuery,
  patchAccountingDashboardQuery,
} from '@/features/accounting/accountingQueryState';

const isTemporaryDashboardDisconnect = (error: unknown) => {
  if (!isAxiosError(error)) return false;
  const { response, code } = error;
  if (!response) return code === 'ERR_NETWORK';
  return [502, 503, 504].includes(response.status)
    || (response.status === 500 && response.data === 'Internal Server Error');
};

export default function AccountingDashboardPage() {
  const { user } = useAuth();
  const { hasAccountingProfile, permissionsReady } = useWorkspace();
  if (user?.role === 'ADMIN' && !permissionsReady) return <AccountingDashboardSkeleton />;
  if (user?.role === 'ADMIN' && hasAccountingProfile === false) {
    return (
      <ErpPage appearance="glass" title="داشبورد حسابداری" backHref="/dashboard"
        description="برای مشاهدهٔ گزارش‌های مالی، دسترسی حسابداری لازم است.">
        <ErpShortcutGroup title="عملیات ارسال" items={[
          { label: 'فرمان‌های ارسال', href: '/dashboard/accounting/dispatch', icon: FaClipboardCheck },
          { label: 'پیگیری مدیریتی رسیدهای تحویل', href: '/dashboard/delivery-receipt-management', icon: FaClipboardCheck },
        ]} />
      </ErpPage>
    );
  }
  return <FinancialDashboard key={user?.id} />;
}

function FinancialDashboard() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, loading: authLoading } = useAuth();
  const currentUserId = user?.id;
  const [workspaceState, dispatchWorkspace] = useReducer(reduceAccountingWorkspaceLoad<any>, {
    data: null,
    loading: true,
    stale: false,
    error: null,
  });
  const [hrMetrics, setHrMetrics] = useState<HrHiringMetricsState>(pendingHrHiringMetrics);
  const [hrMetricsOwnerId, setHrMetricsOwnerId] = useState<string | null>(null);
  const [trendRange, setTrendRange] = useState<FinancialTrendRange>('6m');
  const [financialTrend, setFinancialTrend] = useState<FinancialTrendState>(pendingFinancialTrend);
  const [accessDenied, setAccessDenied] = useState(false);
  const [checkingDashboard, setCheckingDashboard] = useState(false);
  const [openShortcutGroup, setOpenShortcutGroup] = useState<string | null>(null);
  const shortcutGroups = useRef<HTMLDivElement>(null);
  const changeShortcutGroup = useCallback((id: string, open: boolean) => {
    setOpenShortcutGroup(current => open ? id : current === id ? null : current);
  }, []);
  const hrRequestGeneration = useRef(0);
  const workspaceRequestGeneration = useRef(0);
  const trendRequestGeneration = useRef(0);
  const trendRangeRef = useRef<FinancialTrendRange>('6m');
  const dashboardOwnerRef = useRef<string | null>(null);
  const dashboardRevisionsRef = useRef<{ access?: string; workspace?: string; trend?: string }>({});
  const checkInFlightRef = useRef(false);
  const workspaceRefreshInFlightRef = useRef(false);
  const trendRefreshInFlightRef = useRef(false);
  const rawSearchParams = searchParams.toString();
  const dashboardQuery = useMemo(
    () => canonicalizeAccountingDashboardQuery(new URLSearchParams(rawSearchParams)),
    [rawSearchParams],
  );
  const workspace = workspaceState.data;
  const loading = workspaceState.loading;
  const dashboardParams = useCallback((range = trendRangeRef.current) => ({
    range,
    due: dashboardQuery.state.due || undefined,
    deadlineType: dashboardQuery.state.deadlineType === 'all' ? undefined : dashboardQuery.state.deadlineType,
  }), [dashboardQuery.state.deadlineType, dashboardQuery.state.due]);
  const revoked = (error: unknown) => {
    const status = (error as { response?: { status?: number } })?.response?.status;
    return status === 401 || status === 403;
  };
  const clearDenied = useCallback(() => {
    workspaceRequestGeneration.current += 1;
    trendRequestGeneration.current += 1;
    hrRequestGeneration.current += 1;
    dashboardRevisionsRef.current = {};
    dispatchWorkspace({ type: 'reset' });
    setFinancialTrend(pendingFinancialTrend());
    setHrMetrics(clearHrHiringMetrics('unavailable'));
    setCheckingDashboard(false);
    setAccessDenied(true);
  }, []);

  const loadDashboard = useCallback(async () => {
    const requestGeneration = ++workspaceRequestGeneration.current;
    const trendGeneration = ++trendRequestGeneration.current;
    const requestedRange = trendRangeRef.current;
    dispatchWorkspace({ type: 'start' });
    setFinancialTrend((previous) => pendingFinancialTrend(previous, requestedRange));
    try {
      const params = dashboardParams(requestedRange);
      const response = await accountingAPI.getDashboard(params).catch(async (error: unknown) => {
        if (!isTemporaryDashboardDisconnect(error)) throw error;
        await new Promise(resolve => setTimeout(resolve, 300));
        if (requestGeneration !== workspaceRequestGeneration.current) throw error;
        return accountingAPI.getDashboard(params);
      });
      if (requestGeneration !== workspaceRequestGeneration.current) return;
      if (!response.data.success) {
        dispatchWorkspace({ type: 'failure', message: 'داده‌های حسابداری دریافت نشد.' });
        if (trendGeneration === trendRequestGeneration.current) setFinancialTrend({ status: 'error', data: null });
        return;
      }
      dashboardRevisionsRef.current = response.data.data.revisions || {};
      setAccessDenied(false);
      dispatchWorkspace({ type: 'success', data: response.data.data.workspace });
      if (trendGeneration === trendRequestGeneration.current) {
        setFinancialTrend(response.data.data.trendError || !response.data.data.trend
          ? { status: 'error', data: null }
          : { status: 'available', data: response.data.data.trend });
      }
    } catch (error) {
      if (requestGeneration !== workspaceRequestGeneration.current) return;
      if (revoked(error)) { clearDenied(); return; }
      console.error('Error loading accounting workspace:', error);
      dispatchWorkspace({ type: 'failure', message: 'ارتباط با حسابداری برقرار نشد.' });
      if (trendGeneration === trendRequestGeneration.current) setFinancialTrend({ status: 'error', data: null });
    }
  }, [clearDenied, dashboardParams]);

  const loadWorkspace = useCallback(async (ownerId: string, accessChanged = false) => {
    if (workspaceRefreshInFlightRef.current) return;
    workspaceRefreshInFlightRef.current = true;
    const requestGeneration = ++workspaceRequestGeneration.current;
    dispatchWorkspace({ type: 'start', preservePrivate: !accessChanged });
    try {
      const response = await accountingAPI.getDashboardWorkspace(dashboardParams());
      if (requestGeneration !== workspaceRequestGeneration.current || dashboardOwnerRef.current !== ownerId) return;
      if (!response.data.success) throw new Error('Accounting workspace read failed');
      dashboardRevisionsRef.current.access = response.data.data.revisions.access;
      dashboardRevisionsRef.current.workspace = response.data.data.revisions.workspace;
      dispatchWorkspace({ type: 'success', data: response.data.data.workspace });
    } catch (error) {
      if (requestGeneration !== workspaceRequestGeneration.current || dashboardOwnerRef.current !== ownerId) return;
      if (revoked(error)) { clearDenied(); return; }
      dispatchWorkspace({ type: 'failure', message: 'به‌روزرسانی حسابداری انجام نشد.' });
    } finally {
      workspaceRefreshInFlightRef.current = false;
    }
  }, [clearDenied, dashboardParams]);

  const loadHrMetrics = useCallback(async (userId: string) => {
    const requestGeneration = ++hrRequestGeneration.current;
    setHrMetricsOwnerId(userId);
    setHrMetrics(pendingHrHiringMetrics());
    try {
      const response = await hrHiringMetricsAPI.getDashboardMetrics();
      if (requestGeneration !== hrRequestGeneration.current) return;
      if (!response.data.success) {
        setHrMetrics(clearHrHiringMetrics('failed'));
        return;
      }
      setHrMetrics(resolveHrHiringMetrics(response.data.data));
    } catch {
      if (requestGeneration === hrRequestGeneration.current) {
        setHrMetrics(clearHrHiringMetrics('failed'));
      }
    }
  }, []);

  const loadFinancialTrend = useCallback(async (range: FinancialTrendRange, revision?: string) => {
    if (revision && trendRefreshInFlightRef.current) return;
    trendRefreshInFlightRef.current = true;
    const requestGeneration = ++trendRequestGeneration.current;
    setFinancialTrend((previous) => pendingFinancialTrend(previous, range));
    try {
      const response = await accountingAPI.getFinancialTrend(range);
      if (requestGeneration !== trendRequestGeneration.current) return;
      if (!response.data.success) {
        setFinancialTrend(failFinancialTrend);
        return;
      }
      if (revision) dashboardRevisionsRef.current.trend = revision;
      setFinancialTrend((previous) => resolveFinancialTrend(previous, response.data.data));
    } catch (error) {
      if (requestGeneration === trendRequestGeneration.current) {
        if (revoked(error)) { clearDenied(); return; }
        setFinancialTrend(failFinancialTrend);
      }
    } finally {
      if (requestGeneration === trendRequestGeneration.current) trendRefreshInFlightRef.current = false;
    }
  }, [clearDenied]);

  const checkDashboard = useCallback(async (ownerId: string) => {
    if (checkInFlightRef.current || dashboardOwnerRef.current !== ownerId || accessDenied ||
        !workspaceState.data) return;
    checkInFlightRef.current = true;
    setCheckingDashboard(true);
    try {
      const response = await accountingAPI.getDashboardChange({ ...dashboardParams(),
        accessRevision: dashboardRevisionsRef.current.access,
        workspaceRevision: dashboardRevisionsRef.current.workspace,
        trendRevision: dashboardRevisionsRef.current.trend });
      if (dashboardOwnerRef.current !== ownerId) return;
      if (!response.data.success) throw new Error('Accounting change check failed');
      const change = response.data.data;
      if (change.workspaceChanged && !workspaceRefreshInFlightRef.current) void loadWorkspace(ownerId, change.accessChanged);
      if (change.trendChanged && !trendRefreshInFlightRef.current) void loadFinancialTrend(trendRangeRef.current, change.revisions.trend);
    } catch (error) {
      if (dashboardOwnerRef.current !== ownerId) return;
      if (revoked(error)) clearDenied();
      else {
        dispatchWorkspace({ type: 'failure', message: 'بررسی تغییرات حسابداری انجام نشد.' });
        setFinancialTrend(failFinancialTrend);
      }
    } finally {
      checkInFlightRef.current = false;
      setCheckingDashboard(false);
    }
  }, [accessDenied, clearDenied, dashboardParams, loadFinancialTrend, loadWorkspace, workspaceState.data]);

  useEffect(() => {
    if (authLoading) return;
    if (!currentUserId) {
      dashboardOwnerRef.current = null;
      dashboardRevisionsRef.current = {};
      setAccessDenied(false);
      setCheckingDashboard(false);
      workspaceRequestGeneration.current += 1;
      trendRequestGeneration.current += 1;
      dispatchWorkspace({ type: 'reset' });
      setFinancialTrend(pendingFinancialTrend());
      return;
    }
    if (dashboardOwnerRef.current !== currentUserId) {
      dashboardOwnerRef.current = currentUserId;
      dashboardRevisionsRef.current = {};
      setAccessDenied(false);
      setCheckingDashboard(false);
      workspaceRequestGeneration.current += 1;
      trendRequestGeneration.current += 1;
      dispatchWorkspace({ type: 'reset' });
      setFinancialTrend(pendingFinancialTrend());
    }
    const canonicalSearch = dashboardQuery.params.toString();
    if (canonicalSearch !== rawSearchParams) {
      router.replace(`/dashboard/accounting${canonicalSearch ? `?${canonicalSearch}` : ''}`, { scroll: false });
      return;
    }
    if (!accessDenied) void loadDashboard();
  }, [accessDenied, authLoading, currentUserId, dashboardQuery.params, loadDashboard, rawSearchParams, router]);

  useEffect(() => {
    if (authLoading) return;
    if (!currentUserId) {
      hrRequestGeneration.current += 1;
      setHrMetricsOwnerId(null);
      setHrMetrics(clearHrHiringMetrics('unavailable'));
      return;
    }
    void loadHrMetrics(currentUserId);
  }, [authLoading, currentUserId, loadHrMetrics]);

  useEffect(() => {
    let focusTimer: ReturnType<typeof setTimeout> | null = null;
    const revalidateOnFocus = () => {
      if (document.visibilityState === 'visible' && currentUserId) {
        if (focusTimer) clearTimeout(focusTimer);
        focusTimer = setTimeout(() => {
          focusTimer = null;
          if (document.visibilityState !== 'visible') return;
          void loadHrMetrics(currentUserId);
          void checkDashboard(currentUserId);
        }, 100);
      }
    };
    window.addEventListener('focus', revalidateOnFocus);
    document.addEventListener('visibilitychange', revalidateOnFocus);
    return () => {
      if (focusTimer) clearTimeout(focusTimer);
      window.removeEventListener('focus', revalidateOnFocus);
      document.removeEventListener('visibilitychange', revalidateOnFocus);
    };
  }, [currentUserId, loadHrMetrics, checkDashboard]);

  const financialTrendPanel = (
    <AccountingFinancialTrend
      range={trendRange}
      state={financialTrend}
      checking={checkingDashboard}
      onRangeChange={(range) => {
        trendRangeRef.current = range;
        setTrendRange(range);
        void loadFinancialTrend(range);
      }}
      onRetry={() => void loadFinancialTrend(trendRange)}
    />
  );

  const hrMetricsPending = Boolean(currentUserId &&
    (hrMetricsOwnerId !== currentUserId || hrMetrics.status === 'pending'));
  if (!authLoading && !currentUserId) {
    return <ErpPage appearance="glass" eyebrow="حسابداری" title="داشبورد حسابداری" backHref="/dashboard">
      <ErpInlineState kind="permission" title="برای مشاهده حسابداری وارد حساب خود شوید." />
    </ErpPage>;
  }
  if (accessDenied) {
    return <ErpPage appearance="glass" eyebrow="حسابداری" title="داشبورد حسابداری" backHref="/dashboard">
      <ErpInlineState kind="permission" title="دسترسی شما به داشبورد حسابداری پایان یافته است." />
    </ErpPage>;
  }
  if (authLoading || dashboardOwnerRef.current !== currentUserId || (!workspace && loading) ||
      (!workspace && hrMetricsPending)) {
    return (
      <ErpPage appearance="glass" eyebrow="حسابداری" title="داشبورد حسابداری" backHref="/dashboard">
        <AccountingDashboardSkeleton />
      </ErpPage>
    );
  }

  if (!workspace) {
    return (
      <ErpPage appearance="glass" eyebrow="حسابداری" title="داشبورد حسابداری" backHref="/dashboard">
        {financialTrendPanel}
        <ErpInlineState
          kind="error"
          title={workspaceState.error || 'داده‌های حسابداری در دسترس نیست.'}
          action={{ label: 'تلاش دوباره', icon: FaSync, onClick: loadDashboard, tone: 'primary' }}
        />
      </ErpPage>
    );
  }

  const commandCenter = workspace?.commandCenter || {};
  const refreshDashboard = () => {
    void loadDashboard();
    if (currentUserId) void loadHrMetrics(currentUserId);
  };
  const hrMetricsBelongToCurrentUser = Boolean(currentUserId && hrMetricsOwnerId === currentUserId);
  const dashboardHrMetrics = hrMetricsBelongToCurrentUser ? hrMetrics : { status: 'unavailable' as const };
  const dashboardHref = (patch: { due?: DeadlineBucket | ''; deadlineType?: 'all' | 'receivable' | 'check' }) => {
    const result = patchAccountingDashboardQuery(new URLSearchParams(rawSearchParams), patch);
    const query = result.params.toString();
    return `/dashboard/accounting${query ? `?${query}` : ''}`;
  };

  return (
    <ErpWorkspaceLanding fill>
      <ErpWorkspaceLandingHeader
        title="داشبورد حسابداری"
        primaryAction={{ label: 'بررسی قراردادها', href: '/dashboard/accounting/contracts?view=reviewable', icon: FaClipboardCheck }}
        secondaryActions={[{ label: 'به‌روزرسانی', icon: FaSync, onClick: refreshDashboard }]}
      />
      <ErpWorkspaceLandingGroups>
        <div className="min-w-0 space-y-5 sm:col-span-2">
          {workspaceState.stale && (
            <ErpInlineState
              kind="stale"
              title="آخرین نمایش موفق حفظ شده است؛ به‌روزرسانی انجام نشد."
              action={{ label: 'تلاش دوباره', icon: FaSync, onClick: loadDashboard, tone: 'warning' }}
            />
          )}
          {loading && workspace && (
            <p role="status" className="sds-text-muted text-sm">در حال به‌روزرسانی داده‌های حسابداری…</p>
          )}

          {financialTrendPanel}
          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div className="min-w-0">
              <AccountingDeadlinesPanel
                deadlines={workspace.deadlines}
                dashboardHref={dashboardHref}
                onTypeChange={(deadlineType) => router.replace(dashboardHref({ deadlineType }), { scroll: false })}
              />
            </div>
            <ErpSection title="کارهای امروز">
              <AccountingPendingLinks commandCenter={commandCenter} />
              <ErpDisclosure density="compact" title="جزئیات قراردادهای در انتظار">
                <AccountingWorkInbox contracts={workspace.queues?.contracts || []} />
              </ErpDisclosure>
            </ErpSection>
          </div>
          {hrMetrics.status === 'failed' && (
            <ErpInlineState
              kind="error"
              title="شاخص‌های استخدام در دسترس نیستند. برای تلاش دوباره از به‌روزرسانی استفاده کنید."
            />
          )}
        </div>
        <div ref={shortcutGroups} className="grid grid-cols-2 items-stretch gap-3 sm:col-span-2 xl:grid-cols-4">
          <ErpGlassDropdowns>
            {accountingNavigationGroups.map(group => (
              <ErpActionMenu key={group.id} label={group.label}
                anchor={{ id: group.id, open: openShortcutGroup === group.id, onOpenChange: changeShortcutGroup, boundary: shortcutGroups }}
                actions={[
                  { label: group.description, href: accountingGroupHref(group.id), variant: 'soft',
                    icon: ({ review: FaClipboardCheck, money: FaMoneyCheckAlt, records: FaBalanceScale, reports: FaChartLine })[group.id] },
                  ...group.links.map(link => ({ ...link, tone: 'neutral' as const })),
                ]} />
            ))}
          </ErpGlassDropdowns>
        </div>
        <ErpDisclosure density="compact" title="سایر شاخص‌های عملیاتی و مبنای ارقام" focusOnOpen className="sm:col-span-2">
          <div className="space-y-3">
            <ErpInlineState kind="permission"
              title="رکوردهای مالی قدیمی، مانده رسمی دفترکل جدید نمی‌سازند. مرجعیت نهایی پس از تطبیق و انتقال کنترل‌شده تعیین می‌شود."
              action={{ label: 'دفترکل و کدینگ', onClick: () => router.push('/dashboard/accounting/ledger'), tone: 'primary' }} />
            <AccountingOperationalMetricGrid commandCenter={commandCenter} hrMetrics={dashboardHrMetrics} />
          </div>
        </ErpDisclosure>
      </ErpWorkspaceLandingGroups>
    </ErpWorkspaceLanding>
  );
}
