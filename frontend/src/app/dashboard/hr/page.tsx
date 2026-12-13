"use client";

import { useCallback, useEffect, useState } from "react";
import {
  FaBuilding,
  FaClipboardCheck,
  FaExchangeAlt,
  FaSync,
  FaUserPlus,
  FaUserTie,
  FaUsers,
  FaTruck,
} from "react-icons/fa";
import {
  ErpWorkspaceLanding,
  ErpWorkspaceLandingHeader,
  ErpWorkspaceLandingGroups,
  ErpShortcutGroup,
  ErpEmptyState,
  ErpInlineState,
  ErpLoading,
  ErpMetricGrid,
  ErpProgressRingCard,
  ErpWorkList,
} from "@/components/erp";
import { apiError } from "@/features/hr/hrUi";
import api, { dashboardAPI, hrAPI } from "@/lib/api";
import { hiringAPI } from "@/lib/hiringApi";
import { hasHrFeature, projectHrWorkspaceLanding } from '@/features/hr/hrAccessNavigation';
import {
  hasHrWorkspaceAccess,
  shouldShowHrPersonalDashboard,
} from '@/features/hr/hrDashboardViewModel';

const actionIconById = {
  structure: FaBuilding,
  hiring: FaUserPlus,
  tasks: FaClipboardCheck,
  personnel: FaUsers,
  authority: FaClipboardCheck,
  migration: FaExchangeAlt,
  users: FaUsers,
} as const;

const emptyWorkSummary = {
  progress: { completed: 0, remaining: 0, total: 0, percentage: null },
  items: [],
};

export default function HrDashboardPage() {
  const [data, setData] = useState<any>(null);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [workSummary, setWorkSummary] = useState<any>(emptyWorkSummary);
  const [operationalLinks, setOperationalLinks] = useState<{ label: string; href: string; icon: typeof FaTruck }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const currentUserResponse = await dashboardAPI.getProfile();
      const profile = currentUserResponse.data.data;
      const features = profile.permissions?.features || [];
      setCurrentUser(profile);
      if (!hasHrFeature(features, 'DASHBOARD')) {
        setData(null);
        return;
      }

      const dashboard = await hrAPI.getDashboard();
      setData(dashboard.data.data);
    } catch (err) {
      setError(apiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let active = true;
    setOperationalLinks([]);
    setWorkSummary(emptyWorkSummary);
    if (!currentUser) return;
    const permissions = currentUser.permissions;
    if (hasHrWorkspaceAccess(permissions?.workspaces || [])) {
      void hiringAPI.workItemSummary().then(response => {
        if (active) setWorkSummary(response.data.data);
      }).catch(() => { if (active) setWorkSummary(emptyWorkSummary); });
    }
    if (!hasHrWorkspaceAccess(permissions?.workspaces || []) && !hasHrFeature(permissions?.features || [], 'DASHBOARD')) return;
    const destinations = [
      { label: 'اتصال دستگاه حضور و غیاب', href: '/dashboard/hr/attendance-devices', icon: FaClipboardCheck },
      ...(['ADMIN', 'MANAGER'].includes(currentUser.role)
        ? [{ label: 'رانندگان و خودروهای شرکت', href: '/dashboard/hr/vehicle-operations', icon: FaTruck }]
        : []),
    ];
    void Promise.all(destinations.map(async link => {
      try {
        const response = await dashboardAPI.getRouteAvailability(link.href);
        if (!response.data.data.allowed) return [];
        if (link.href === '/dashboard/hr/attendance-devices') await api.get('/attendance-device/summary');
        return [link];
      } catch {
        return [];
      }
    })).then(results => { if (active) setOperationalLinks(results.flat()); });
    return () => { active = false; };
  }, [currentUser]);

  if (loading) return <ErpLoading />;

  if (!currentUser) {
    return <ErpEmptyState title="خواندن دسترسی منابع انسانی ناموفق بود" description={error || 'دوباره تلاش کنید.'} action={{ label: 'تلاش دوباره', onClick: load }} />;
  }

  const features = currentUser.permissions?.features || [];
  const workspaces = currentUser.permissions?.workspaces || [];
  const landing = projectHrWorkspaceLanding(features, currentUser.role);
  const shortcuts = landing.links.map(link => ({
    ...link, icon: actionIconById[link.id as keyof typeof actionIconById],
  }));
  const refresh = { label: 'به‌روزرسانی', icon: FaSync, onClick: load };
  if (!shouldShowHrPersonalDashboard(workspaces, landing.kind)) {
    return (
      <ErpWorkspaceLanding fill>
        <ErpWorkspaceLandingHeader title="فضای کاری منابع انسانی" primaryAction={refresh} />
        <ErpWorkspaceLandingGroups>
          {landing.kind === 'limited' ? (
            <ErpShortcutGroup title="بخش‌های در دسترس" items={shortcuts} />
          ) : (
            <ErpEmptyState
              icon={FaClipboardCheck}
              title="دسترسی فضای کاری وجود دارد، اما هیچ مجوزی برای بخش‌های منابع انسانی به حساب شما داده نشده است"
              description="برای مشاهده یک بخش، مدیر سامانه باید مجوز پایه همان بخش را ثبت کند."
            />
          )}
        </ErpWorkspaceLandingGroups>
      </ErpWorkspaceLanding>
    );
  }

  const metrics = data?.metrics || {};
  const verification = data?.verification || {};
  const progress = workSummary?.progress || {
    completed: 0,
    remaining: 0,
    total: 0,
    percentage: null,
  };
  const personalWorkItems = (workSummary?.items || []).map((item: any) => ({
    id: `personal-work-${item.id}`,
    label: item.title,
    count: 1,
    href: item.destinationHref,
    tone: item.status === 'IN_PROGRESS' ? 'info' as const : 'warning' as const,
  }));
  const verificationWorkItems = data ? [
    {
      id: "relationships-without-primary-assignment",
      label: "رابطه فاقد تخصیص اصلی",
      count: Number(
        verification.relationshipsWithoutPrimaryAssignment || 0,
      ),
      href: "/dashboard/hr/personnel?attention=missing-primary",
      tone: "danger" as const,
    },
    {
      id: "vacant-supervisor-positions",
      label: "جایگاه سرپرستی بدون متصدی",
      count: Number(verification.vacantSupervisorPositions || 0),
      href: "/dashboard/hr/structure/positions?filter=vacant-supervisor",
      tone: "danger" as const,
    },
    {
      id: "inactive-foundation-records",
      label: "تعاریف غیرفعال",
      count: Number(verification.inactiveFoundationRecords || 0),
      href: "/dashboard/hr/structure?view=inactive",
      tone: "warning" as const,
    },
    {
      id: "planned-hiring",
      label: "استخدام برنامه‌ریزی‌شده",
      count: Number(metrics.planned || 0),
      href: "/dashboard/hr/personnel?relationshipStatus=PLANNED",
      tone: "info" as const,
    },
    {
      id: "suspended-hiring",
      label: "استخدام معلق",
      count: Number(metrics.suspended || 0),
      href: "/dashboard/hr/personnel?relationshipStatus=SUSPENDED",
      tone: "warning" as const,
    },
  ].filter((item) => (
    item.href.startsWith('/dashboard/hr/personnel')
      ? hasHrFeature(features, 'PERSONNEL')
      : hasHrFeature(features, 'ORGANIZATIONAL_STRUCTURE')
  )) : [];

  return (
    <ErpWorkspaceLanding fill>
      <ErpWorkspaceLandingHeader title="داشبورد منابع انسانی" primaryAction={refresh} />
      <ErpWorkspaceLandingGroups>
        {error && <div className="col-span-full"><ErpInlineState kind="error" title={error} /></div>}

        {data && <div className="col-span-full"><ErpMetricGrid
          items={[
            {
              label: "پرسنل ثبت‌شده",
              value: Number(metrics.personnel || 0).toLocaleString("fa-IR"),
              icon: FaUsers,
              tone: "primary",
              href: hasHrFeature(features, 'PERSONNEL') ? "/dashboard/hr/personnel" : undefined,
            },
            {
              label: "سرانه فعال",
              value: Number(metrics.activeHeadcount || 0).toLocaleString("fa-IR"),
              icon: FaUserTie,
              tone: "success",
              href: hasHrFeature(features, 'PERSONNEL') ? "/dashboard/hr/personnel?relationshipStatus=ACTIVE" : undefined,
            },
            {
              label: "ظرفیت متعهد آینده",
              value: Number(metrics.committedCapacity || 0).toLocaleString(
                "fa-IR",
              ),
              icon: FaClipboardCheck,
              tone: "info",
              href: hasHrFeature(features, 'ORGANIZATIONAL_STRUCTURE') ? "/dashboard/hr/structure/positions?filter=committed" : undefined,
            },
            {
              label: "ظرفیت خالی",
              value: Number(metrics.vacancies || 0).toLocaleString("fa-IR"),
              icon: FaBuilding,
              tone: "warning",
              href: hasHrFeature(features, 'ORGANIZATIONAL_STRUCTURE') ? "/dashboard/hr/structure/positions?filter=vacant" : undefined,
            },
          ]}
        /></div>}

        {shortcuts.length > 0 && <ErpShortcutGroup title="دسترسی سریع" items={shortcuts} />}
        {operationalLinks.length > 0 && <ErpShortcutGroup title="عملیات منابع انسانی" items={operationalLinks} />}
        <ErpWorkList
          title="وظایف و موارد نیازمند پیگیری"
          items={[...personalWorkItems, ...verificationWorkItems]}
        />

        <ErpProgressRingCard
          title="پیشرفت وظایف من"
          label="کارهای محول‌شده"
          percentage={progress.percentage}
          emptyLabel="بدون وظیفه"
          detail={
            progress.total === 0
              ? "وظیفه‌ای به شما محول نشده است"
              : `${Number(progress.completed).toLocaleString("fa-IR")} انجام‌شده · ${Number(progress.remaining).toLocaleString("fa-IR")} باقی‌مانده`
          }
          href={hasHrFeature(features, 'HR_WORK_MANAGEMENT') ? "/dashboard/hr/tasks?scope=mine" : undefined}
        />
      </ErpWorkspaceLandingGroups>
    </ErpWorkspaceLanding>
  );
}
