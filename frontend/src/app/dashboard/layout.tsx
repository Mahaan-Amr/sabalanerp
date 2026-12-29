"use client";

import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {useUnarchivedDraftGuard} from '@/lib/useUnarchivedDraftGuard';
import { createPortal } from "react-dom";
import { useRouter, usePathname, useSearchParams, useParams } from "next/navigation";
import Link from "next/link";
import {
  FaHome,
  FaTruck,
  FaClock,
  FaFileContract,
  FaUsers,
  FaBuilding,
  FaChartLine,
  FaCog,
  FaSignOutAlt,
  FaBars,
  FaTimes,
  FaUser,
  FaFileAlt,
  FaPercent,
  FaShieldAlt,
  FaLifeRing,
  FaHistory,
  FaUserPlus,
  FaClipboardList,
  FaBox,
  FaChevronLeft,
  FaChevronRight,
} from "react-icons/fa";
import { ThemeToggle } from "@/components/ThemeToggle";
import { WorkspaceSwitcher } from "@/components/WorkspaceSwitcher";
import { WorkspaceNavigation } from "@/components/WorkspaceNavigation";
import { useWorkspace, WORKSPACES } from "@/contexts/WorkspaceContext";
import { authAPI, dashboardAPI, systemRecoveryAPI,browserSessionContinuation } from "@/lib/api";
import {ownedSupportOrigin,supportOriginKey} from '@/features/support/supportOriginOwnership';
import type {BrowserSessionLease} from '@/lib/browserSessionContinuation';
import { SecurityNoticeHost } from "@/components/SecurityNoticeHost";
import {
  ErpButton,
  ErpCheckbox,
  ErpDropdownOptics,
  ErpEmptyState,
  ErpMobileBottomNavigation,
  ErpMain,
  ErpPage,
  ErpPageHeadingContext,
  ErpPressable,
  ErpPresentationProvider,
  ErpSheet,
  ErpInlineState,
} from '@/components/erp';
import { NotificationCenter } from "@/components/NotificationCenter";
import { projectHrNavigation } from '@/features/hr/hrAccessNavigation';
import { PersonalPerformanceBadge } from '@/features/hr/performance-badge/PerformanceBadge';
import { deniesDashboardWorkspaceRoute } from './dashboardRouteGuard';
import { installWorkspaceHistoryTracking, workspaceRoot } from '@/lib/workspaceBackNavigation';
import SalesCommitmentProgress from './sales/commitments/sales-commitment-progress';
import { usesCrmPresentation } from '@/features/crm/crmPresentation';

interface User {
  id: string;
  personnelId?: string | null;
  firstName: string;
  lastName: string;
  username: string;
  email: string;
  role: string;
  departmentId: string;
  isActive: boolean;
  createdAt: string;
  department?: {
    id: string;
    name: string;
    namePersian: string;
    description: string;
    isActive: boolean;
  };
  profile?: {
    id: string;
    bio: string;
    avatar: string;
    phone: string;
    address: string;
  };
  permissions?: {
    features?: Array<{ feature: string; permissionLevel: string; workspace?: string }>;
  };
}

interface DashboardLayoutProps {
  children: React.ReactNode;
}

interface RouteAvailability {
  allowed: boolean;
  reason: string | null;
}

const captureSupportOrigin = () => {
  // Legacy Contract diagnostics do not prove their original owner/session.
  // Omit them from this new envelope; the original domain journal is untouched.
  return {
    route: `${window.location.pathname}${window.location.search}`,
    pageTitle: document.title,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    buildCommit: process.env.NEXT_PUBLIC_BUILD_COMMIT || 'local',
  };
};

type SensitiveCandidateItem = {
  id: string;
  label: string;
  kind: 'PAGE_TEXT' | 'FORM_VALUE' | 'FILE_METADATA';
  key?: string;
  value: string | boolean;
  metadata?: { name: string; size: number; type: string };
};

const captureSensitiveCandidateItems = (): SensitiveCandidateItem[] => {
  const secretName = /(password|passcode|token|cookie|secret|authorization|otp|credential|private.?key|api.?key|recovery.?code|رمز|گذرواژه|توکن|کوکی|کلید|کد.?بازیابی|کد.?تأیید|کد.?تایید)/i;
  const items: SensitiveCandidateItem[] = [];
  const main = document.querySelector('main');
  const safeClone = main?.cloneNode(true) as HTMLElement | undefined;
  safeClone?.querySelectorAll(
    'input, textarea, select, option, script, style, [contenteditable="true"], [data-sensitive="true"], [data-support-private="true"]',
  ).forEach((element) => element.remove());
  const pageText = safeClone?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 20_000);
  if (pageText) items.push({ id: 'page-text', label: 'متن قابل‌مشاهده صفحه', kind: 'PAGE_TEXT', value: pageText });
  document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('main input, main select, main textarea')
    .forEach((element, index) => {
      const key = element.name || element.id || element.getAttribute('aria-label') || `field-${index + 1}`;
      if (secretName.test(key) || (element instanceof HTMLInputElement && ['password', 'hidden'].includes(element.type))) return;
      if (element instanceof HTMLInputElement && element.type === 'file') {
        Array.from(element.files || []).forEach((file, fileIndex) => items.push({
          id: `file-${index}-${fileIndex}`,
          label: `مشخصات فایل: ${file.name}`,
          kind: 'FILE_METADATA',
          value: `${file.name} · ${file.type || 'نامشخص'} · ${file.size.toLocaleString('fa-IR')} بایت`,
          metadata: { name: file.name, size: file.size, type: file.type },
        }));
        return;
      }
      const value = element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)
        ? element.checked
        : element.value.slice(0, 2_000);
      if (value !== '') items.push({ id: `field-${index}`, label: key, kind: 'FORM_VALUE', key, value });
    });
  return items;
};

const hrBottomDestinations: Partial<Record<string, { label: string; icon: typeof FaUsers; exact?: boolean }>> = {
  dashboard: { label: 'داشبورد', icon: FaChartLine, exact: true },
  structure: { label: 'ساختار', icon: FaBuilding },
  hiring: { label: 'جذب', icon: FaUserPlus },
  personnel: { label: 'پرسنل', icon: FaUsers },
  migration: { label: 'تطبیق', icon: FaClipboardList },
};

export default function DashboardLayout({ children }: DashboardLayoutProps) {
  const [user, setUser] = useState<User | null>(null);
  const renderUser=useRef(user);renderUser.current=user;
  const [navigationProfileVerified, setNavigationProfileVerified] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [mobileViewport, setMobileViewport] = useState(false);
  const [sidebarPrimaryAction, setSidebarPrimaryAction] = useState<HTMLDivElement | null>(null);
  const sidebarTriggerRef = useRef<HTMLButtonElement>(null);
  const sidebarCloseRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const dashboardContentRef = useRef<HTMLDivElement>(null);
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const [profileDropdownPosition, setProfileDropdownPosition] = useState({
    bottom: 0,
    left: 0,
  });
  const [profileBadgeTarget, setProfileBadgeTarget] = useState<HTMLDivElement | null>(null);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const profileButtonRef = useRef<HTMLButtonElement | null>(null);
  const topbarRef = useRef<HTMLElement | null>(null);
  const [pageHeadingTarget, setPageHeadingTarget] = useState<HTMLDivElement | null>(null);
  const [topbarHeight, setTopbarHeight] = useState(64);
  const [loading, setLoading] = useState(true);
  const [sanitizedEnvironment, setSanitizedEnvironment] = useState(false);
  const [checkedRoute, setCheckedRoute] = useState<(RouteAvailability & {
    pathname: string;
    userId: string | undefined;
  }) | null>(null);
  const [supportCaptureOpen, setSupportCaptureOpen] = useState(false);
  const [sensitiveCaptureConsent, setSensitiveCaptureConsent] = useState(false);
  const [sensitiveCandidateItems, setSensitiveCandidateItems] = useState<SensitiveCandidateItem[]>([]);
  const [selectedSensitiveItemIds, setSelectedSensitiveItemIds] = useState<string[]>([]);
  const [supportCapturePending,setSupportCapturePending]=useState(false),[supportCaptureError,setSupportCaptureError]=useState('');
  useUnarchivedDraftGuard('support-capture-buffer',supportCaptureOpen||supportCapturePending);
  const sensitiveCaptureLease=useRef<BrowserSessionLease>();
  useEffect(()=>browserSessionContinuation.subscribe(()=>{
    setSupportCaptureOpen(false);setSensitiveCaptureConsent(false);setSensitiveCandidateItems([]);setSelectedSensitiveItemIds([]);sensitiveCaptureLease.current=undefined;
  }),[]);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    const topbar = topbarRef.current;
    if (!topbar) return;
    const updateHeight = () => setTopbarHeight(topbar.getBoundingClientRect().height);
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(topbar);
    return () => observer.disconnect();
  }, [loading, user]);
  const searchParams = useSearchParams();
  const routeParams = useParams();
  const lastSegment = pathname.split('/').at(-1);
  const detailBackHref = Object.entries(routeParams ?? {}).some(([param, value]) =>
    (param === 'id' || param.endsWith('Id')) && typeof value === 'string' &&
    (value === lastSegment || encodeURIComponent(value) === lastSegment))
    ? workspaceRoot(`${pathname}?${searchParams}`) : undefined;
  const pageHeadingContext = useMemo(() => pageHeadingTarget ? { target: pageHeadingTarget, detailBackHref } : null,
    [pageHeadingTarget, detailBackHref]);
  useEffect(() => installWorkspaceHistoryTracking(window), []);
  const { currentWorkspace, accessibleWorkspaces, loading: workspaceAccessLoading } = useWorkspace();
  const isHrWorkspace = pathname.startsWith("/dashboard/hr");
  const isSalesWorkspace = pathname.startsWith("/dashboard/sales");
  const isSalesCustomerScreen = (pathname === "/dashboard/crm/customers" || pathname.startsWith("/dashboard/crm/customers/"))
    && searchParams.get("workspace") === "sales";
  const isPurchasingWorkspace = pathname.startsWith('/dashboard/purchasing');
  const isAccountingWorkspace = pathname === '/dashboard/accounting' || pathname.startsWith('/dashboard/accounting/');
  const isGuardWorkspace = pathname === '/dashboard/security' || pathname.startsWith('/dashboard/security/');
  const isCrmWorkspace = usesCrmPresentation(pathname, searchParams);
  const isLogisticsWorkspace = pathname === "/dashboard/logistics" || pathname.startsWith("/dashboard/logistics/");
  const isInventoryWorkspace = pathname === "/dashboard/inventory" || pathname.startsWith("/dashboard/inventory/");
  const isMainDashboard = pathname === "/dashboard";
  const isGlassUtilityPage = /^\/dashboard\/(?:admin|users|departments|bi|personal|support|contracts|contract-templates|delivery-receipt-management)(?:\/|$)/.test(pathname);
  const glassWorkspace = isMainDashboard || isInventoryWorkspace || isLogisticsWorkspace || isCrmWorkspace || isHrWorkspace || isGuardWorkspace || isAccountingWorkspace || isPurchasingWorkspace || isSalesWorkspace || isSalesCustomerScreen || isGlassUtilityPage
    || (pathname.startsWith('/dashboard/crm/customers/') && searchParams.get('returnTo') === 'contract');
  const salesCustomerWorkspace = isSalesCustomerScreen
    ? accessibleWorkspaces.find(workspace => workspace.id === WORKSPACES.SALES)
    : undefined;
  const displayedWorkspace = salesCustomerWorkspace ?? accessibleWorkspaces.find(workspace => workspace.id === currentWorkspace);
  const showsSalesMobileNavigation = isSalesWorkspace || isSalesCustomerScreen;
  const mobileDrawerOpen = sidebarOpen && mobileViewport;
  const hasMobileBottomNavigation = isLogisticsWorkspace || isGuardWorkspace || isAccountingWorkspace || isHrWorkspace || isPurchasingWorkspace || showsSalesMobileNavigation || isCrmWorkspace;
  const isWorkspaceDetail = pathname !== "/dashboard";
  const effectiveHrFeatures = user?.permissions?.features || [];
  const routeAvailability = checkedRoute?.pathname === pathname ? checkedRoute : null;
  const deniesHrRoute = Boolean(isHrWorkspace && routeAvailability?.allowed === false);
  const isTaskScopedDutyRoute = /\/duties(?:\/|$)/.test(pathname);
  const deniesWorkspaceRoute = deniesDashboardWorkspaceRoute({
    workspaceAccessLoading,
    currentWorkspace,
    taskScopedDutyRoute: isTaskScopedDutyRoute,
    accessibleWorkspaceIds: accessibleWorkspaces.map((workspace) => workspace.id),
    routeAllowed: routeAvailability?.allowed ?? null,
  });
  const deniesFeatureRoute = Boolean(!isHrWorkspace && routeAvailability?.allowed === false);
  const fillsWorkspaceLanding = (isMainDashboard || pathname === "/dashboard/inventory" || pathname === "/dashboard/logistics" || pathname === "/dashboard/crm" || pathname === "/dashboard/hr" || pathname === "/dashboard/security" || pathname === "/dashboard/sales" || pathname === "/dashboard/purchasing" || pathname === "/dashboard/accounting") && !deniesWorkspaceRoute && !deniesFeatureRoute && !deniesHrRoute;
  const showsSalesProgress = !deniesWorkspaceRoute && !deniesFeatureRoute &&
    accessibleWorkspaces.some(workspace => workspace.id === 'sales') &&
    workspaceRoot(`${pathname}?${searchParams}`) === '/dashboard/sales';

  useEffect(() => {
    setCheckedRoute(null);
    if (isTaskScopedDutyRoute) {
      return;
    }
    let controller = new AbortController();
    const checkRoute = (signal: AbortSignal) => {
      const recordAvailability = (availability: RouteAvailability) => {
        if (!signal.aborted) {
          setCheckedRoute({ ...availability, pathname, userId: browserSessionContinuation.expectedUserId() });
        }
      };
      dashboardAPI.getRouteAvailability(pathname, { signal })
        .then((response) => recordAvailability(response.data.data))
        .catch(() => recordAvailability({
          allowed: false,
          reason: 'بررسی دسترسی انجام نشد. پشتیبان سامانه باید وضعیت سرور را بررسی کند.',
        }));
    };
    const unsubscribe = browserSessionContinuation.subscribe(() => {
      controller.abort();
      const owner = browserSessionContinuation.expectedUserId();
      if (!owner) {
        setCheckedRoute(null);
      } else if (!browserSessionContinuation.snapshot()) {
        setCheckedRoute(previous =>
          previous?.pathname === pathname && previous.userId === owner && !previous.allowed
            ? previous
            : null,
        );
        controller = new AbortController();
        checkRoute(controller.signal);
      }
    });
    checkRoute(controller.signal);
    return () => {
      unsubscribe();
      controller.abort();
    };
  }, [isTaskScopedDutyRoute, pathname]);
  const visibleHrMobileNavigation = projectHrNavigation(effectiveHrFeatures, user?.role).flatMap(({ id, href }) => {
    const destination = hrBottomDestinations[id];
    return destination ? [{ id, href, ...destination }] : [];
  });
  const crmMobileNavigation = [
    { id: 'dashboard', label: 'داشبورد', href: '/dashboard/crm', icon: FaChartLine, exact: true },
    { id: 'customers', label: 'مشتریان', href: '/dashboard/crm/customers', icon: FaUsers },
    { id: 'projects', label: 'پروژه‌ها', href: '/dashboard/crm/potential-projects', icon: FaBuilding },
    { id: 'follow-ups', label: 'پیگیری‌ها', href: '/dashboard/crm/follow-ups', icon: FaHistory },
    { id: 'duties', label: 'وظایف', href: '/dashboard/crm/duties', icon: FaClipboardList },
  ];
  const salesMobileNavigation = [
    {
      id: "dashboard",
      label: "داشبورد",
      href: "/dashboard/sales",
      icon: FaHome,
      exact: true,
    },
    {
      id: "contracts",
      label: "قراردادها",
      href: "/dashboard/sales/contracts",
      icon: FaFileContract,
    },
    {
      id: "customers",
      label: "مشتریان",
      href: "/dashboard/crm/customers?workspace=sales",
      activePath: "/dashboard/crm/customers",
      icon: FaUsers,
    },
    {
      id: "products",
      label: "محصولات",
      href: "/dashboard/sales/products",
      icon: FaBox,
    },
    {
      id: "reports",
      label: "گزارش‌ها",
      href: "/dashboard/sales/reports",
      icon: FaChartLine,
    },
  ];

  const continueToSupportTicket = async(includeSensitive = false) => {
    if(supportCapturePending)return;
    const originalUser=renderUser.current?.id;if(!originalUser)return;
    setSupportCapturePending(true);setSupportCaptureError('');
    try{
    const lease=await browserSessionContinuation.acquire();
    const assertOwner=()=>{browserSessionContinuation.assertCurrent(lease);if(lease.userId!==originalUser||renderUser.current?.id!==originalUser)throw Error('SUPPORT_ORIGIN_OWNER_CHANGED');};
    assertOwner();
    const origin = captureSupportOrigin() as ReturnType<typeof captureSupportOrigin> & { sensitiveCandidate?: Record<string, unknown> };
    if (includeSensitive && sensitiveCaptureConsent) {
      if(sensitiveCaptureLease.current?.sessionId!==lease.sessionId||sensitiveCaptureLease.current.userId!==lease.userId)throw Error('SUPPORT_ORIGIN_OWNER_CHANGED');
      const selected = sensitiveCandidateItems.filter((item) => selectedSensitiveItemIds.includes(item.id));
      origin.sensitiveCandidate = {
        pageText: selected.find((item) => item.kind === 'PAGE_TEXT')?.value || '',
        formValues: Object.fromEntries(
          selected.filter((item) => item.kind === 'FORM_VALUE' && item.key).map((item) => [item.key!, item.value]),
        ),
        uploadedFileMetadata: selected.filter((item) => item.kind === 'FILE_METADATA').map((item) => item.metadata),
      };
    }
    assertOwner();
    const owner={userId:lease.userId,sessionId:lease.sessionId},key=supportOriginKey(owner),raw=ownedSupportOrigin(owner,origin);
    sessionStorage.setItem(key,raw);if(sessionStorage.getItem(key)!==raw)throw Error('SUPPORT_ORIGIN_UNVERIFIED');assertOwner();
    setSupportCaptureOpen(false);
    setProfileDropdownOpen(false);
    router.push('/dashboard/support/new');
    }catch{setSupportCaptureError('مالک اطلاعات همراه تأیید نشد؛ با حساب فعلی دوباره آن‌ها را انتخاب کنید.');}
    finally{setSupportCapturePending(false);}
  };
  const selectSensitiveCapture=async(checked:boolean)=>{
    setSensitiveCaptureConsent(false);setSensitiveCandidateItems([]);setSelectedSensitiveItemIds([]);sensitiveCaptureLease.current=undefined;
    if(!checked)return;
    const originalUser=renderUser.current?.id;if(!originalUser)return;
    setSupportCapturePending(true);setSupportCaptureError('');
    try{
      const lease=await browserSessionContinuation.acquire();browserSessionContinuation.assertCurrent(lease);
      if(lease.userId!==originalUser||renderUser.current?.id!==originalUser)throw Error('SUPPORT_ORIGIN_OWNER_CHANGED');
      const items=captureSensitiveCandidateItems();browserSessionContinuation.assertCurrent(lease);
      if(renderUser.current?.id!==originalUser)throw Error('SUPPORT_ORIGIN_OWNER_CHANGED');
      sensitiveCaptureLease.current=lease;setSensitiveCandidateItems(items);setSelectedSensitiveItemIds(items.map(item=>item.id));setSensitiveCaptureConsent(true);
    }catch{setSupportCaptureError('مالک اطلاعات همراه تأیید نشد؛ اطلاعات خام جمع‌آوری نشد.');}finally{setSupportCapturePending(false);}
  };

  useEffect(() => {
    let controller = new AbortController();
    let environmentVerified = false;

    async function checkAuth(signal: AbortSignal, initial: boolean) {
      try {
        const response = await dashboardAPI.getProfile({ signal });
        if (signal.aborted) return;
        if (!response.data.success || response.data.data?.id !== browserSessionContinuation.expectedUserId()) {
          throw new Error("Authentication required");
        }
        if (response.data.data.mustChangePassword) {
          router.push("/change-password");
          return;
        }
        setUser(response.data.data);
        setNavigationProfileVerified(true);
        if (!environmentVerified) {
          const recoveryEnvironment = await systemRecoveryAPI.getEnvironment({ signal });
          if (!signal.aborted) {
            setSanitizedEnvironment(Boolean(recoveryEnvironment.data.data.sanitizedEnvironment));
            environmentVerified = true;
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        console.error('Auth check error:', error);
        if (!initial) return;
        const returnTo = `${window.location.pathname}${window.location.search}`;
        if (returnTo.startsWith('/dashboard')) sessionStorage.setItem('post-login-return-to', returnTo);
        const status = error && typeof error === 'object' && 'response' in error
          ? Number((error as { response?: { status?: unknown } }).response?.status || 0)
          : 0;
        // The shared HTTP client handles 401 navigation.
        const contextChanged = error && typeof error === 'object' && 'code' in error && error.code === 'AUTH_CONTEXT_CHANGED';
        if (status !== 401 && !contextChanged) router.replace('/login');
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }

    const unsubscribe = browserSessionContinuation.subscribe(() => {
      controller.abort();
      setNavigationProfileVerified(false);
      const owner = browserSessionContinuation.expectedUserId();
      // A blocked session can recover the same owner while the page stays mounted.
      setUser(previous => previous?.id === owner ? previous : null);
      if (!owner || browserSessionContinuation.snapshot()) {
        setLoading(false);
        return;
      }
      controller = new AbortController();
      void checkAuth(controller.signal, false);
    });
    void checkAuth(controller.signal, true);
    return () => {
      unsubscribe();
      controller.abort();
    };
  }, [router]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 1023px)");
    const updateViewport = () => {
      setMobileViewport(query.matches);
      setSidebarOpen(false);
      setProfileDropdownOpen(false);
    };
    updateViewport();
    query.addEventListener("change", updateViewport);
    return () => query.removeEventListener("change", updateViewport);
  }, []);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const content = dashboardContentRef.current;
    const trigger = sidebarTriggerRef.current;
    const closeButton = sidebarCloseRef.current;
    if (content) content.inert = true;
    closeButton?.focus({ preventScroll: true });

    const handleDrawerKeys = (event: KeyboardEvent) => {
      const drawer = sidebarRef.current;
      if (event.defaultPrevented || !drawer || document.querySelector('[data-erp-overlay-root]')) return;
      if (event.key === "Escape") {
        setProfileDropdownOpen(false);
        setSidebarOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const controls = Array.from(drawer.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled])',
      )).filter(control => control.tabIndex >= 0 && control.getClientRects().length > 0);
      const first = controls[0];
      const last = controls.at(-1);
      const active = document.activeElement;
      if (!drawer.contains(active) || active === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    window.addEventListener("keydown", handleDrawerKeys);
    return () => {
      window.removeEventListener("keydown", handleDrawerKeys);
      if (content) content.inert = false;
      trigger?.focus({ preventScroll: true });
    };
  }, [mobileDrawerOpen]);

  useLayoutEffect(() => {
    const menu = profileMenuRef.current;
    if (!profileDropdownOpen || !menu || !profileButtonRef.current) return;

    const updatePosition = () => {
      const rect = profileButtonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const menuWidth = menu.offsetWidth;
      const margin = 12;

      setProfileDropdownPosition({
        bottom: window.innerHeight - rect.top + 8,
        left: Math.max(
          margin,
          Math.min(rect.left + (rect.width - menuWidth) / 2, window.innerWidth - menuWidth - margin),
        ),
      });
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setProfileDropdownOpen(false);
        profileButtonRef.current?.focus({ preventScroll: true });
      }
    };
    const moveMenuFocus = (event: KeyboardEvent) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
      const current = items.indexOf(document.activeElement as HTMLElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      event.preventDefault();
      items[next]?.focus();
    };

    updatePosition();
    menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    menu.addEventListener("keydown", moveMenuFocus);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    document.addEventListener("keydown", closeOnEscape);

    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      document.removeEventListener("keydown", closeOnEscape);
      menu.removeEventListener("keydown", moveMenuFocus);
    };
  }, [profileDropdownOpen]);

  // Close profile dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (profileDropdownOpen) {
        const target = event.target as Element;
        if (!target.closest(".profile-dropdown-container")) {
          setProfileDropdownOpen(false);
        }
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [profileDropdownOpen]);

  const handleLogout = async () => {
    await authAPI.logout().catch(() => undefined);
    setProfileDropdownOpen(false);
    router.push("/login");
  };

  const handleSidebarNavigate = () => {
    setProfileDropdownOpen(false);
    setSidebarOpen(false);
  };

  const getNavigationItems = () => {
    const baseItems = [
      {
        name: "داشبورد",
        href: "/dashboard",
        icon: FaHome,
        show: true,
      },
      {
        name: "قراردادها",
        href: "/dashboard/contracts",
        icon: FaFileContract,
        show: true,
      },
      {
        name: "قالب قرارداد",
        href: "/dashboard/contract-templates",
        icon: FaFileAlt,
        show: true,
      },
      {
        name: "امنیت",
        href: "/dashboard/security",
        icon: FaShieldAlt,
        show: true,
      },
      {
        name: "مشتریان",
        href: "/dashboard/customers",
        icon: FaUsers,
        show: true,
      },
      {
        name: "گزارش‌ها",
        href: "/dashboard/reports",
        icon: FaChartLine,
        show: true,
      },
    ];

    // Admin/Manager items
    if (user?.role === "ADMIN" || user?.role === "MANAGER") {
      baseItems.push(
        {
          name: "مدیریت پرسنل",
          href: "/dashboard/hr/personnel",
          icon: FaUsers,
          show:
            user.role === "ADMIN" ||
            accessibleWorkspaces.some((workspace) => workspace.id === "hr"),
        },
        {
          name: "سطوح دسترسی",
          href: "/dashboard/hr/permissions",
          icon: FaShieldAlt,
          show: true,
        },
        {
          name: "دپارتمان‌ها",
          href: "/dashboard/departments",
          icon: FaBuilding,
          show: true,
        },
        {
          name: "تنظیمات تخفیف",
          href: "/dashboard/admin/discount-settings",
          icon: FaPercent,
          show: true,
        },
      );
    }

    return baseItems.filter((item) => item.show);
  };

  const isActivePath = (href: string) => {
    if (href === "/dashboard") {
      return pathname === "/dashboard";
    }
    return pathname.startsWith(href);
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--sds-surface-subtle)] dark:bg-[var(--sds-surface-subtle)]">
        <div className="h-12 w-12 animate-spin rounded-full border-b-2 border-[var(--sds-accent)] motion-reduce:animate-none"></div>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  const brandMark = (
    <div className="sds-dashboard-brand flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl lg:h-12 lg:w-12">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/logo-project.png" alt="Sabalan ERP" className="h-full w-full object-cover" />
    </div>
  );

  return (
    <ErpPresentationProvider scope={isCrmWorkspace ? 'workspace' : 'default'}
      complementWarnings={glassWorkspace} glassMaterial={glassWorkspace} glassDropdowns={glassWorkspace}>
    <div
      data-erp-presentation={isCrmWorkspace ? 'workspace' : undefined}
      data-erp-material={glassWorkspace ? "glass" : undefined}
      data-erp-warning-palette={glassWorkspace ? 'complement' : undefined}
      className="dashboard-shell sds-neumorphic-scope min-h-screen overflow-x-hidden bg-[var(--sds-surface-canvas)] text-[var(--sds-text-primary)]"
    >
      <SecurityNoticeHost />
      {/* Sidebar */}
      <div
        ref={sidebarRef}
        id="dashboard-sidebar"
        data-dashboard-sidebar
        data-main-dashboard={isMainDashboard || undefined}
        data-rail-collapsed={sidebarCollapsed || undefined}
        data-drawer-open={mobileDrawerOpen || undefined}
        role={mobileDrawerOpen ? "dialog" : undefined}
        aria-modal={mobileDrawerOpen || undefined}
        aria-labelledby={mobileDrawerOpen ? "dashboard-sidebar-title" : undefined}
        style={{ top: mobileViewport ? 0 : topbarHeight + 8 }}
        className={`sds-dashboard-sidebar fixed bottom-0 right-0 z-50 lg:transition-[width] lg:duration-300 lg:ease-in-out motion-reduce:transition-none ${sidebarCollapsed ? "lg:w-20" : "lg:w-64"}`}
      >
        <div data-dashboard-drawer-backdrop className="sds-dashboard-drawer-backdrop lg:hidden" aria-hidden="true" />
        {mobileDrawerOpen && (
          <ErpPressable
            type="button"
            data-dashboard-dismiss-space
            aria-hidden="true"
            tabIndex={-1}
            className="sds-dashboard-dismiss-space absolute inset-0 lg:hidden"
            onClick={handleSidebarNavigate}
          />
        )}
        <ErpPressable
          type="button"
          aria-label={sidebarCollapsed ? "بازکردن منو" : "جمع‌کردن منو"}
          aria-expanded={!sidebarCollapsed}
          aria-controls="dashboard-sidebar-rail"
          title={sidebarCollapsed ? "بازکردن منو" : "جمع‌کردن منو"}
          onClick={() => setSidebarCollapsed((current) => !current)}
          variant="ghost"
          className="sds-dashboard-sidebar-toggle absolute top-1/2 z-10 hidden h-16 w-11 -translate-y-1/2 items-center justify-center p-0 lg:inline-flex"
        >
          <span className="sds-dashboard-sidebar-handle-surface" aria-hidden="true">
            {!mobileViewport && <ErpDropdownOptics />}
          </span>
          {sidebarCollapsed ? (
            <FaChevronLeft className="h-4 w-4" aria-hidden="true" />
          ) : (
            <FaChevronRight className="h-4 w-4" aria-hidden="true" />
          )}
        </ErpPressable>
        <div className="sds-dashboard-sidebar-frame flex min-h-full flex-col lg:h-full">
          <div id="dashboard-sidebar-rail" className={`sds-dashboard-rail flex min-h-0 flex-1 flex-col lg:mx-3 lg:mb-3 lg:overflow-hidden ${sidebarCollapsed ? "sds-dashboard-rail-collapsed" : ""}`}>
          {/* Mobile drawer header */}
          <div
            data-sidebar-section
            className="sds-dashboard-sidebar-header flex items-center justify-between p-3 lg:hidden"
          >
            <div className="flex min-w-0 items-center gap-3">
              {brandMark}
              <span id="dashboard-sidebar-title" className="min-w-0 truncate text-lg font-bold text-[var(--sds-text-primary)]">
                {displayedWorkspace?.namePersian || "داشبورد اصلی"}
              </span>
            </div>
            <ErpPressable
              ref={sidebarCloseRef}
              type="button"
              aria-label="بستن منوی اصلی"
              onClick={handleSidebarNavigate}
              className="inline-flex h-11 w-11 items-center justify-center p-0 lg:hidden"
            >
              <FaTimes />
            </ErpPressable>
          </div>

          {/* User Info */}
          <div data-sidebar-section className={`sds-dashboard-sidebar-account border-b border-[var(--sds-border-subtle)] p-3 ${sidebarCollapsed ? "lg:hidden" : ""}`}>
              <div className="flex items-center gap-3">
                <div className="rounded-lg bg-[var(--sds-surface-subtle)] p-2.5 text-[var(--sds-accent)]">
                  <FaUser className="h-5 w-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <p
                    className="truncate text-sm font-semibold text-[var(--sds-text-primary)]"
                  >
                    {user.firstName} {user.lastName}
                  </p>
                  <p className="sds-text-secondary truncate text-xs">
                    {user.department?.namePersian || "بدون دپارتمان"} · <bdi dir="ltr">@{user.username}</bdi>
                  </p>
                </div>
                {user.role === "ADMIN" && (
                  <span className="rounded-full bg-[var(--sds-accent-soft)] px-2 py-1 text-xs font-semibold text-[var(--sds-accent-on-soft)]">
                    مدیر
                  </span>
                )}
              </div>
          </div>

          {/* Workspace Switcher */}
          <div data-sidebar-section className={`hidden border-b border-[var(--sds-border-subtle)] p-3 ${sidebarCollapsed ? "" : "lg:block"}`}>
              <WorkspaceSwitcher variant="dropdown" compact presentationWorkspace={salesCustomerWorkspace?.id} />
          </div>

            {/* Workspace Navigation */}
            <div data-sidebar-section className="sds-dashboard-sidebar-navigation flex-1 lg:overflow-hidden">
              <WorkspaceNavigation
                currentUser={navigationProfileVerified ? user : null}
                presentationWorkspace={salesCustomerWorkspace?.id}
                collapsed={sidebarCollapsed && !mobileViewport}
                onExpandRail={() => setSidebarCollapsed(false)}
                onNavigate={handleSidebarNavigate}
                mobilePrimaryActionTarget={mobileViewport ? sidebarPrimaryAction : null}
              />
            </div>

            {/* Sidebar Footer */}
            <div
              data-sidebar-section
              data-erp-material={mobileViewport ? "glass" : undefined}
              className={`sds-dashboard-sidebar-footer flex items-center gap-3 p-3 ${sidebarCollapsed ? "sds-dashboard-sidebar-footer-collapsed lg:flex-col lg:items-center lg:justify-center lg:gap-2" : ""}`}
            >
              {mobileViewport && (
                <>
                  <div className="sds-dashboard-sidebar-primary" ref={setSidebarPrimaryAction} />
                  <WorkspaceSwitcher
                    variant="dropdown"
                    compact
                    placement="footer"
                    presentationWorkspace={salesCustomerWorkspace?.id}
                    onSelect={handleSidebarNavigate}
                  />
                </>
              )}
              <ErpPressable
                type="button"
                ref={profileButtonRef}
                aria-label="حساب کاربری"
                title="حساب کاربری"
                aria-haspopup="menu"
                aria-expanded={profileDropdownOpen}
                aria-controls={profileDropdownOpen ? "dashboard-account-menu" : undefined}
                onClick={() => setProfileDropdownOpen(open => !open)}
                className="profile-dropdown-container sds-dashboard-footer-action inline-flex h-11 w-11 shrink-0 items-center justify-center p-0"
              >
                <FaUser className="h-5 w-5" aria-hidden="true" />
              </ErpPressable>
              <ThemeToggle />
              <ErpPressable
                type="button"
                onClick={handleLogout}
                tone="danger"
                title={mobileViewport ? "خروج از حساب" : undefined}
                className={`sds-dashboard-footer-action sds-dashboard-sidebar-logout flex items-center text-[var(--sds-danger)] transition-all duration-200 hover:bg-[var(--sds-danger-surface)] hover:text-[var(--sds-danger)] dark:text-[var(--sds-danger)] dark:hover:bg-[var(--sds-danger-surface)] dark:hover:text-[var(--sds-danger)] ${
                  sidebarCollapsed
                    ? "h-12 flex-1 gap-3 rounded-lg px-3 py-2 lg:w-12 lg:flex-none lg:justify-center lg:rounded-full lg:px-0 lg:py-0"
                    : "h-12 flex-1 justify-center gap-3 rounded-lg px-3 py-2"
                }`}
              >
                <FaSignOutAlt className="h-5 w-5" aria-hidden="true" />
                <span className={sidebarCollapsed || mobileViewport ? "sr-only" : ""}>خروج</span>
              </ErpPressable>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div
        ref={dashboardContentRef}
        data-dashboard-content
        data-erp-presentation={isCrmWorkspace ? 'workspace' : undefined}
        className={`transition-all duration-300 ${isWorkspaceDetail ? "dashboard-workspace-detail" : ""} ${fillsWorkspaceLanding ? "flex min-h-dvh flex-col" : ""}`}
      >
        {/* Top Bar */}
        <header
          ref={topbarRef}
          data-dashboard-topbar
          className="sds-dashboard-topbar sds-dashboard-topbar-page flex min-h-16 items-center px-3 py-2 sm:px-4"
        >
          <div className="sds-dashboard-topbar-page-grid">
            <div className="flex shrink-0 items-center">
              <ErpPressable
                ref={sidebarTriggerRef}
                type="button"
                aria-label="بازکردن منوی اصلی"
                aria-controls="dashboard-sidebar"
                aria-expanded={sidebarOpen}
                onClick={() => {
                  setProfileDropdownOpen(false);
                  setSidebarOpen(true);
                }}
                className="inline-flex h-12 w-12 min-h-12 min-w-12 items-center justify-center rounded-lg text-[var(--sds-text-muted)] hover:text-[var(--sds-text-primary)] dark:text-[var(--sds-text-muted)] dark:hover:text-[var(--sds-text-inverse)] lg:hidden"
              >
                <FaBars className="h-6 w-6" />
              </ErpPressable>
              <div className="hidden lg:block">{brandMark}</div>
            </div>
            <div className="sds-dashboard-title-slot min-w-0">
              <div ref={setPageHeadingTarget} data-dashboard-page-heading />
              <h1 className="sds-dashboard-topbar-page-title sds-dashboard-topbar-fallback">
                {isMainDashboard ? "داشبورد اصلی" : fillsWorkspaceLanding ? (isLogisticsWorkspace ? "داشبورد لجستیک" : isCrmWorkspace ? "مدیریت ارتباط و پیگیری مشتری" : isHrWorkspace ? "داشبورد منابع انسانی" : isGuardWorkspace ? "داشبورد گارد" : isAccountingWorkspace ? "داشبورد حسابداری" : isPurchasingWorkspace ? "داشبورد خرید" : "داشبورد فروش") : displayedWorkspace ? `فضای کاری ${displayedWorkspace.namePersian}` : "داشبورد اصلی"}
              </h1>
            </div>
            <div className="sds-dashboard-topbar-tools" data-sales-progress={showsSalesProgress || undefined}>
              {showsSalesProgress && <SalesCommitmentProgress key={user.id} />}
              <NotificationCenter />
            </div>
          </div>
        </header>

        {/* Page Content */}
        <ErpMain
          data-dashboard-main
          className={`${sidebarCollapsed ? "lg:mr-20" : "lg:mr-64"} transition-[margin] duration-300 motion-reduce:transition-none ${
            fillsWorkspaceLanding
              ? "flex min-w-0 flex-1 flex-col"
              : isCrmWorkspace
              ? "p-4 pb-28 sm:p-6 sm:pb-28 xl:p-8"
              : hasMobileBottomNavigation
                ? "p-4 pb-28 sm:p-6 sm:pb-28 lg:pb-6"
                : "p-4 sm:p-6"
          }`}
        >
          {sanitizedEnvironment && (
            <div
              dir="rtl"
              className="mb-4 rounded-xl border-2 border-[var(--sds-warning-border)] bg-[var(--sds-warning-surface)] p-3 text-center font-bold text-[var(--sds-warning)]"
            >
              محیط آزمایشی با داده‌های پاک‌سازی‌شده — استفاده عملیاتی ممنوع
            </div>
          )}
          <ErpPageHeadingContext.Provider value={pageHeadingContext}>
            {deniesWorkspaceRoute || deniesFeatureRoute || deniesHrRoute ? (
              <ErpPage eyebrow={deniesHrRoute ? 'منابع انسانی' : 'دسترسی'} title="دسترسی به این بخش مجاز نیست">
                <ErpEmptyState
                  icon={FaShieldAlt}
                  title="مجوز لازم برای این بخش به حساب شما داده نشده است"
                  description={routeAvailability?.reason || "آدرس صفحه حفظ شده است. برای دسترسی، مجوز مرتبط باید توسط مدیر همان فضای کاری ثبت شود."}
                />
              </ErpPage>
            ) : children}
          </ErpPageHeadingContext.Provider>
        </ErpMain>
        {isHrWorkspace && !deniesWorkspaceRoute && visibleHrMobileNavigation.length > 0 && (
          <ErpMobileBottomNavigation
            variant="compact"
            items={visibleHrMobileNavigation}
            ariaLabel="ناوبری منابع انسانی"
          />
        )}
        {isCrmWorkspace && !deniesWorkspaceRoute && accessibleWorkspaces.some((workspace) => workspace.id === 'crm') && (
          <ErpMobileBottomNavigation variant="compact" items={crmMobileNavigation} ariaLabel="ناوبری مدیریت ارتباط با مشتری" />
        )}
        {isAccountingWorkspace && !deniesWorkspaceRoute && !deniesFeatureRoute &&
          accessibleWorkspaces.some(workspace => workspace.id === WORKSPACES.ACCOUNTING) && (
          <ErpMobileBottomNavigation variant="compact" ariaLabel="ناوبری حسابداری" items={[
            { id: 'dashboard', label: 'کارهای امروز', href: '/dashboard/accounting', icon: FaHome, exact: true },
            { id: 'review', label: 'بررسی و پیگیری', href: '/dashboard/accounting/workflows/review', icon: FaClipboardList },
            { id: 'money', label: 'دریافت و پرداخت', href: '/dashboard/accounting/workflows/money', icon: FaFileAlt },
            { id: 'records', label: 'ثبت و دارایی', href: '/dashboard/accounting/workflows/records', icon: FaBox },
            { id: 'reports', label: 'گزارش و تنظیمات', href: '/dashboard/accounting/workflows/reports', icon: FaChartLine },
          ]} />
        )}
        {isLogisticsWorkspace && !deniesWorkspaceRoute && !deniesFeatureRoute &&
          accessibleWorkspaces.some(workspace => workspace.id === WORKSPACES.LOGISTICS) && (
          <ErpMobileBottomNavigation variant="compact" ariaLabel="ناوبری لجستیک" items={[
            { id: 'dashboard', label: 'داشبورد لجستیک', href: '/dashboard/logistics', icon: FaHome, exact: true },
            ...(user.permissions?.features?.some(item => item.feature === 'logistics_loadings_view' && ['view', 'edit', 'admin'].includes(item.permissionLevel))
              ? [{ id: 'loadings', label: 'بارگیری‌ها', href: '/dashboard/logistics/loadings', icon: FaTruck }] : []),
            { id: 'returns', label: 'مرجوعی‌ها', href: '/dashboard/logistics/returns', icon: FaBox },
            { id: 'duties', label: 'وظایف', href: '/dashboard/logistics/duties', icon: FaClipboardList },
          ]} />
        )}
        {isPurchasingWorkspace && !deniesWorkspaceRoute && !deniesFeatureRoute &&
          accessibleWorkspaces.some(workspace => workspace.id === 'purchasing') && (
          <ErpMobileBottomNavigation variant="compact" ariaLabel="ناوبری خرید" items={[
            { id: 'dashboard', label: 'داشبورد', href: '/dashboard/purchasing', icon: FaHome, exact: true },
            { id: 'inquiries', label: 'استعلام‌ها', href: '/dashboard/purchasing/inquiries', icon: FaClipboardList },
            { id: 'requests', label: 'درخواست‌ها', href: '/dashboard/purchasing/requests', icon: FaFileContract },
          ]} />
        )}
        {isGuardWorkspace && !deniesWorkspaceRoute && !deniesFeatureRoute &&
          accessibleWorkspaces.some(workspace => workspace.id === WORKSPACES.SECURITY) && (
          <ErpMobileBottomNavigation variant="compact" ariaLabel="ناوبری گارد" items={[
            { id: 'dashboard', label: 'داشبورد گارد', href: '/dashboard/security', icon: FaHome, exact: true },
            { id: 'vehicles', label: 'تردد خودروها', href: '/dashboard/security/vehicles', icon: FaTruck },
            { id: 'attendance', label: 'حضور و غیاب', href: '/dashboard/security/attendance', icon: FaUsers },
            { id: 'shifts', label: 'شیفت‌ها', href: '/dashboard/security/shifts', icon: FaClock },
          ]} />
        )}
        {showsSalesMobileNavigation && (
          <ErpMobileBottomNavigation
            items={salesMobileNavigation}
            ariaLabel="ناوبری فروش"
            variant="compact"
          />
        )}
      </div>
      {profileDropdownOpen && createPortal(
        <div
          ref={profileMenuRef}
          id="dashboard-account-menu"
          dir="rtl"
          role="menu"
          aria-label="حساب کاربری"
          data-erp-dropdown-material="glass"
          className="profile-dropdown-container sds-account-menu sds-neumorphic-scope z-[100000]"
          style={{ ...profileDropdownPosition, maxHeight: `calc(100dvh - ${profileDropdownPosition.bottom}px - 0.75rem)` }}
        >
          <ErpDropdownOptics />
          <div>
            <div className="sds-account-menu-identity">
              <div className="min-w-0">
                <p className="font-bold">{user.firstName} {user.lastName}</p>
                <bdi dir="ltr" className="text-xs sds-text-secondary">@{user.username}</bdi>
              </div>
              {user.personnelId && <div ref={setProfileBadgeTarget} />}
            </div>
            <Link
              href="/dashboard/personal"
              role="menuitem"
              onClick={handleSidebarNavigate}
              className="sds-account-menu-item"
            >
              <FaUser className="h-4 w-4 shrink-0" aria-hidden="true" />
              امور شخصی
            </Link>
            <div className="sds-account-menu-group" role="group" aria-label="پشتیبانی">
              <p className="sds-account-menu-group-label">پشتیبانی</p>
              <ErpPressable
                type="button"
                role="menuitem"
                onClick={() => {
                  handleSidebarNavigate();
                  setSensitiveCaptureConsent(false);
                  setSensitiveCandidateItems([]);
                  setSelectedSensitiveItemIds([]);
                  continueToSupportTicket();
                }}
                className="sds-account-menu-item"
              >
                <FaLifeRing className="h-4 w-4 shrink-0" aria-hidden="true" />
                ثبت درخواست
              </ErpPressable>
              <Link
                href="/dashboard/support/history"
                role="menuitem"
                onClick={handleSidebarNavigate}
                className="sds-account-menu-item"
              >
                <FaHistory className="h-4 w-4 shrink-0" aria-hidden="true" />
                درخواست‌های پشتیبانی
              </Link>
            </div>
            <ErpPressable
              type="button"
              role="menuitem"
              onClick={handleLogout}
              tone="danger"
              className="sds-account-menu-item sds-account-menu-exit"
            >
              <FaSignOutAlt className="h-4 w-4 shrink-0" aria-hidden="true" />
              خروج
            </ErpPressable>
          </div>
        </div>,
        (mobileViewport ? sidebarRef.current : null) ?? document.body
      )}
      {user.personnelId && (
        <PersonalPerformanceBadge
          key={user.personnelId}
          menuTarget={profileDropdownOpen ? profileBadgeTarget : null}
          onOpen={() => setProfileDropdownOpen(false)}
          returnFocusElement={profileButtonRef.current}
        />
      )}
      <ErpSheet
        open={supportCaptureOpen}
        onClose={() => setSupportCaptureOpen(false)}
        title="اطلاعات همراه تیکت"
        presentation="modal"
        pending={supportCapturePending}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <ErpButton label="انصراف" onClick={() => setSupportCaptureOpen(false)} tone="neutral" variant="outline" />
            <ErpButton label="ادامه به ثبت درخواست" disabled={supportCapturePending} onClick={() => void continueToSupportTicket(true)} tone="primary" />
          </div>
        )}
      >
        <div className="space-y-4" dir="rtl">
          {supportCaptureError&&<ErpInlineState kind="error" title={supportCaptureError} />}
          <p className="text-sm leading-7 text-[var(--sds-text-secondary)]">
            مسیر، نسخه و اطلاعات فنی امن همیشه ثبت می‌شوند. اطلاعات خام فقط پس از اجازهٔ شما جمع‌آوری می‌شوند و پیش از ادامه قابل حذف‌اند.
          </p>
          <ErpCheckbox
            checked={sensitiveCaptureConsent}
            disabled={supportCapturePending}
            onChange={event=>void selectSensitiveCapture(event.target.checked)}
            label="اطلاعات خام این صفحه را برای انتخاب و پیش‌نمایش جمع‌آوری کن"
          />
          {sensitiveCaptureConsent && (
            sensitiveCandidateItems.length ? (
              <div className="space-y-2">
                {sensitiveCandidateItems.map((item) => (
                  <div key={item.id} className="rounded-xl border border-[var(--sds-border-subtle)] p-3">
                    <ErpCheckbox
                      checked={selectedSensitiveItemIds.includes(item.id)}
                      onChange={(event) => setSelectedSensitiveItemIds((current) => event.target.checked
                        ? (current.includes(item.id) ? current : [...current, item.id])
                        : current.filter((id) => id !== item.id))}
                      label={item.label}
                    />
                    <p className="mt-2 max-h-24 overflow-auto break-words text-xs leading-6 text-[var(--sds-text-muted)]">
                      {String(item.value).slice(0, 800)}
                    </p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-[var(--sds-text-muted)]">مورد خام قابل‌اشتراکی در این صفحه پیدا نشد.</p>
            )
          )}
        </div>
      </ErpSheet>
    </div>
    </ErpPresentationProvider>
  );
}
