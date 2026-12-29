"use client";

import React, { useState, useEffect, useMemo, useId } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  FaFileContract,
  FaUsers,
  FaUserTie,
  FaCalculator,
  FaShoppingCart,
  FaExchangeAlt,
  FaMoneyCheckAlt,
  FaWarehouse,
  FaShieldAlt,
  FaChevronDown,
  FaPlus,
  FaList,
  FaChartLine,
  FaCog,
  FaUser,
  FaUserPlus,
  FaBuilding,
  FaFileAlt,
  FaHandshake,
  FaBullhorn,
  FaHistory,
  FaCalendarAlt,
  FaClipboardList,
  FaExclamationTriangle,
  FaSignOutAlt,
  FaClock,
  FaUserClock,
  FaCheckCircle,
  FaTimesCircle,
  FaSignature,
  FaUserCog,
  FaUserShield,
  FaChartPie,
  FaMoneyBillWave,
  FaTruck,
  FaBell,
  FaFingerprint,
  FaTools,
} from "react-icons/fa";
import {
  useWorkspace,
  WORKSPACES,
  WORKSPACE_CONFIG,
  workspaceForPathname,
  WORKSPACE_PERMISSIONS,
} from "@/contexts/WorkspaceContext";
import { browserSessionContinuation, dashboardAPI, securityAPI } from "@/lib/api";
import { ErpButton, ErpPressable, useErpPresentationScope } from '@/components/erp';
import { DutyCountBadge } from '@/features/cross-workspace-duties/DutyCountBadge';
import { useCrossWorkspaceDutyCount } from '@/features/cross-workspace-duties/useCrossWorkspaceDutyCount';
import { projectHrNavigation } from '@/features/hr/hrAccessNavigation';
import { purchasingAPI } from '@/features/purchasing/api';
import { accountingGroupHref, accountingNavigationGroups } from '@/features/accounting/accountingNavigation';

interface NavigationItem {
  name: string;
  namePersian: string;
  href: string;
  icon: any;
  show: boolean;
  separatorBefore?: boolean;
  children?: NavigationItem[];
  exact?: boolean;
  badgeCount?: number;
  unavailable?: boolean;
}

interface WorkspaceNavigationProps {
  currentUser: NavigationUser | null;
  className?: string;
  collapsed?: boolean;
  onExpandRail?: () => void;
  onNavigate?: (href: string) => void;
  presentationWorkspace?: WORKSPACES;
  mobilePrimaryActionTarget?: HTMLElement | null;
}

const mobilePrimaryActionPaths: Partial<Record<WORKSPACES, string>> = {
  [WORKSPACES.SALES]: "/dashboard/sales/contracts/create",
  [WORKSPACES.CRM]: "/dashboard/crm/customers/create",
  [WORKSPACES.LOGISTICS]: "/dashboard/logistics/loadings/new",
};

interface NavigationUser {
  id: string;
  role: string;
  permissions?: { features?: Array<{ feature: string; permissionLevel: string; workspace?: string }> };
}

const customerPath = '/dashboard/crm/customers';
const adminReportPath = '/dashboard/admin/reports';
const salesReportPath = '/dashboard/sales/reports';
const partnerPaths = ['/dashboard/sales/partners', '/dashboard/sales/contracts', '/dashboard/sales/contracts/create',
  '/dashboard/sales/partner-inquiries', '/dashboard/sales/partner-cases',
  '/dashboard/sales/partner-customers', '/dashboard/sales/partner-customers/transfers', '/dashboard/sales/partner-reports'];

export const WorkspaceNavigation: React.FC<WorkspaceNavigationProps> = ({
  currentUser,
  className = "",
  collapsed: collapsedProp,
  onExpandRail,
  onNavigate,
  presentationWorkspace,
  mobilePrimaryActionTarget,
}) => {
  const { currentWorkspace: routeWorkspace, hasPermission, accessibleWorkspaces } =
    useWorkspace();
  const currentWorkspace = presentationWorkspace ?? routeWorkspace;
  const [expandedItems, setExpandedItems] = useState<string[]>([]);
  const [canOpenSecurityShiftReport, setCanOpenSecurityShiftReport] =
    useState(false);
  const [purchasingSections,setPurchasingSections]=useState<string[]>([]);
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const navigationId = useId();
  // WorkspaceContext resolves after the route render. Check both before treating the sidebar as unscoped.
  const pathnameWorkspace = presentationWorkspace ?? workspaceForPathname(pathname);
  const needsPartnerRoutes = Boolean(currentUser && (
    (currentWorkspace === WORKSPACES.SALES && pathnameWorkspace === WORKSPACES.SALES) ||
    (!currentWorkspace && !pathnameWorkspace && currentUser.role !== 'ADMIN' && currentUser.role !== 'MANAGER')
  ));
  // The generic route check does not enforce the ADMIN-only reporting API.
  const reportPath = currentUser?.role === 'ADMIN' ? adminReportPath : salesReportPath;
  const needsMainRoutes = !currentWorkspace && !pathnameWorkspace &&
    (currentUser?.role === 'ADMIN' || currentUser?.role === 'MANAGER');
  const routeRequest = useMemo(() => {
    if (!currentUser) return null;
    if (needsMainRoutes) return { user: currentUser, paths: [customerPath, reportPath] };
    return needsPartnerRoutes ? { user: currentUser, paths: partnerPaths } : null;
  }, [currentUser, needsMainRoutes, needsPartnerRoutes, reportPath]);
  const [routeResult, setRouteResult] = useState<{
    request: NonNullable<typeof routeRequest>;
    access: Record<string, boolean>;
  } | null>(null);
  const routeAccess = routeRequest && routeResult?.request === routeRequest ? routeResult.access : {};
  const partnerRouteAccess = needsPartnerRoutes ? routeAccess : {};
  const crmPresentation = useErpPresentationScope() === 'workspace';
  const dutyCount = useCrossWorkspaceDutyCount(currentWorkspace || null);

  const collapsed = !!collapsedProp;
  useEffect(()=>{if(currentWorkspace!==WORKSPACES.PURCHASING)return;let active=true;setPurchasingSections([]);void purchasingAPI.access().then(r=>{if(active)setPurchasingSections(r.data.data.sections);}).catch(()=>{if(active)setPurchasingSections([]);});return()=>{active=false;};},[currentWorkspace,currentUser?.id]);

  useEffect(() => {
    if (!routeRequest) return;
    const controller = new AbortController();
    const unsubscribe = browserSessionContinuation.subscribe(() => controller.abort());
    const check = async (path: string) => {
      try {
        const response = await dashboardAPI.getRouteAvailability(path, { signal: controller.signal });
        return [path, response.data.success === true && response.data.data?.allowed === true] as const;
      } catch {
        return [path, false] as const;
      }
    };
    if (needsMainRoutes) {
      // One slow destination must not keep the other authorized link hidden.
      for (const path of routeRequest.paths) {
        void check(path).then(([, allowed]) => {
          if (controller.signal.aborted) return;
          setRouteResult(previous => ({
            request: routeRequest,
            access: { ...(previous?.request === routeRequest ? previous.access : {}), [path]: allowed },
          }));
        });
      }
    } else {
      // Partner entry chooses the first authorized destination in priority order.
      void Promise.all(routeRequest.paths.map(check)).then(entries => {
        if (!controller.signal.aborted) {
          setRouteResult({ request: routeRequest, access: Object.fromEntries(entries) });
        }
      });
    }
    return () => {
      unsubscribe();
      controller.abort();
    };
  }, [routeRequest, needsMainRoutes]);

  useEffect(() => {
    if (currentWorkspace !== WORKSPACES.SECURITY) {
      setCanOpenSecurityShiftReport(false);
      return;
    }
    let active = true;
    securityAPI
      .getDashboardCurrentShift()
      .then((response) => {
        if (!active) return;
        const awareness = response.data?.data;
        setCanOpenSecurityShiftReport(
          Boolean(
            awareness?.authorized &&
            (awareness?.access === "manager" ||
              (awareness?.access === "operator" &&
                awareness?.overview?.state === "ACTIVE")),
          ),
        );
      })
      .catch(() => {
        if (active) setCanOpenSecurityShiftReport(false);
      });
    return () => {
      active = false;
    };
  }, [currentWorkspace]);

  const toggleExpanded = (itemKey: string) => {
    setExpandedItems((prev) =>
      prev.includes(itemKey)
        ? prev.filter((name) => name !== itemKey)
        : [...prev, itemKey],
    );
  };

  const getNavigationItems = (): NavigationItem[] => {
    if (!currentWorkspace) {
      if (
        currentUser &&
        currentUser.role !== "ADMIN" &&
        currentUser.role !== "MANAGER"
      ) {
        const workspaceIcons: Record<string, any> = {
          FaShoppingCart,
          FaFileContract,
          FaUsers,
          FaUserTie,
          FaCalculator,
          FaWarehouse,
          FaShieldAlt,
          FaTruck,
        };

        const workspaceItems = accessibleWorkspaces.map((workspace) => ({
          name: workspace.name,
          namePersian: workspace.namePersian,
          href: workspace.path,
          icon: workspaceIcons[workspace.icon] || FaChartLine,
          show: true,
        }));
        const firstPartnerPath = ['/dashboard/sales/partners', '/dashboard/sales/contracts/create', '/dashboard/sales/partner-inquiries',
          '/dashboard/sales/partner-cases', '/dashboard/sales/partner-customers',
          '/dashboard/sales/partner-reports'].find(path => partnerRouteAccess[path] === true);
        return firstPartnerPath ? [...workspaceItems, { name: 'PartnerSales', namePersian: 'فروش همکار',
          href: firstPartnerPath, icon: FaHandshake, show: true }] : workspaceItems;
      }

      if (!currentUser) return [];

      // Main dashboard navigation
      const baseItems: NavigationItem[] = [
        {
          name: "Dashboard",
          namePersian: "داشبورد",
          href: "/dashboard",
          icon: FaChartLine,
          show: true,
        },
        {
          name: "Contracts",
          namePersian: "قراردادها",
          href: "/dashboard/contracts",
          icon: FaFileContract,
          show: true,
        },
        {
          name: "Contract Templates",
          namePersian: "قالب قرارداد",
          href: "/dashboard/contract-templates",
          icon: FaFileAlt,
          show: true,
        },
        {
          name: "Customers",
          namePersian: "مشتریان",
          href: customerPath,
          icon: FaUsers,
          show: routeAccess[customerPath] === true,
        },
        {
          name: "Security",
          namePersian: "گارد",
          href: "/dashboard/security",
          icon: FaShieldAlt,
          show: true,
        },
        {
          name: "Reports",
          namePersian: currentUser.role === 'ADMIN' ? 'گزارش‌های مدیریتی' : 'گزارش فروش',
          href: reportPath,
          icon: FaChartLine,
          show: routeAccess[reportPath] === true && (currentUser.role === 'ADMIN' ||
            hasPermission(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW)),
        },
      ];

      // Add admin/manager navigation items
      if (currentUser?.role === "ADMIN" || currentUser?.role === "MANAGER") {
        baseItems.push(
          {
            name: "User Management",
            namePersian: "مدیریت کاربران",
            href: "/dashboard/hr/users",
            icon: FaUserCog,
            show: true,
          },
          {
            name: "Personnel Management",
            namePersian: "مدیریت پرسنل",
            href: "/dashboard/hr/personnel",
            icon: FaUserTie,
            show:
              currentUser.role === "ADMIN" ||
              hasPermission(WORKSPACES.HR, "view" as any),
          },
          {
            name: "Permissions",
            namePersian: "سطوح دسترسی",
            href: "/dashboard/hr/permissions",
            icon: FaShieldAlt,
            show: true,
          },
          {
            name: "Departments",
            namePersian: "دپارتمان‌ها",
            href: "/dashboard/departments",
            icon: FaBuilding,
            show: true,
          },
          {
            name: "System Settings",
            namePersian: "تنظیمات سیستم",
            href: "/dashboard/admin/settings",
            icon: FaCog,
            show: true,
          },
          {
            name: 'Notification Policies',
            namePersian: 'سیاست‌های اعلان',
            href: '/dashboard/admin/notification-policies',
            icon: FaBell,
            show: currentUser?.role === 'ADMIN'
          },
          {
            name: 'Support Targets',
            namePersian: 'اهداف زمانی پشتیبانی',
            href: '/dashboard/admin/support-targets',
            icon: FaClock,
            show: currentUser?.role === 'ADMIN'
          },
          {
            name: 'Sabalan Calendar',
            namePersian: 'تقویم سالیانه سبلان',
            href: '/dashboard/admin/sabalan-calendar',
            icon: FaCalendarAlt,
            show: currentUser?.role === "ADMIN",
          },
          {
            name: "Security",
            namePersian: "امنیت سامانه",
            href: "/dashboard/admin/security",
            icon: FaUserShield,
            show: true,
          },
        );
      }

      return baseItems;
    }

    // Workspace-specific navigation
    if (currentWorkspace === WORKSPACES.SALES && currentUser?.role !== 'ADMIN' &&
        Object.values(partnerRouteAccess).some(Boolean)) {
      return [
        { name: 'Partner Management', namePersian: 'مدیریت همکاران', href: '/dashboard/sales/partners',
          icon: FaHandshake, show: partnerRouteAccess['/dashboard/sales/partners'] === true },
        { name: 'Create Partner Sale', namePersian: 'ایجاد قرارداد جدید',
          href: '/dashboard/sales/contracts/create?entry=new-contract', icon: FaPlus,
          show: partnerRouteAccess['/dashboard/sales/contracts/create'] === true },
        { name: 'Partner Inquiries', namePersian: 'استعلام‌های من',
          href: '/dashboard/sales/partner-inquiries', icon: FaClipboardList,
          show: partnerRouteAccess['/dashboard/sales/partner-inquiries'] === true },
        { name: 'Partner Cases', namePersian: 'مشاهده قراردادها',
          href: '/dashboard/sales/contracts', icon: FaFileContract,
          show: partnerRouteAccess['/dashboard/sales/contracts'] === true },
        { name: 'Partner Customers', namePersian: 'مشتریان',
          href: '/dashboard/sales/partner-customers', icon: FaUsers,
          show: partnerRouteAccess['/dashboard/sales/partner-customers'] === true || partnerRouteAccess['/dashboard/sales/partner-customers/transfers'] === true,
          children: [
            { name: 'My Customers', namePersian: 'مشتریان من', href: '/dashboard/sales/partner-customers', icon: FaUsers, exact: true,
              show: partnerRouteAccess['/dashboard/sales/partner-customers'] === true },
            { name: 'My Customer Transfers', namePersian: 'درخواست‌های انتقال مشتری من', href: '/dashboard/sales/partner-customers/transfers', icon: FaClipboardList,
              show: partnerRouteAccess['/dashboard/sales/partner-customers/transfers'] === true },
          ] },
        { name: 'Partner Reports', namePersian: 'گزارش و حساب من',
          href: '/dashboard/sales/partner-reports', icon: FaChartLine,
          show: partnerRouteAccess['/dashboard/sales/partner-reports'] === true },
      ];
    }

    switch (currentWorkspace) {
      case WORKSPACES.SALES:
        return [
          {
            name: "Sales Dashboard",
            namePersian: "داشبورد فروش",
            href: "/dashboard/sales",
            icon: FaChartLine,
            show: true,
          },
          {
            name: "Contracts",
            namePersian: "قراردادها",
            href: "/dashboard/sales/contracts",
            icon: FaFileContract,
            show: true,
            children: [
              {
                name: "All Contracts",
                namePersian: "همه قراردادها",
                href: "/dashboard/sales/contracts",
                icon: FaList,
                show: true,
              },
              {
                name: "Create Contract",
                namePersian: "ایجاد قرارداد",
                href: "/dashboard/sales/contracts/create",
                icon: FaPlus,
                show: hasPermission(WORKSPACES.SALES, "edit" as any),
              },
              {
                name: "Draft Contracts",
                namePersian: "پیش‌نویس‌ها",
                href: "/dashboard/sales/contracts?status=DRAFT",
                icon: FaFileAlt,
                show: true,
              },
              {
                name: "Pending Approval",
                namePersian: "در انتظار تایید",
                href: "/dashboard/sales/contracts?status=PENDING_APPROVAL",
                icon: FaClock,
                show: true,
              },
              {
                name: "Signed Contracts",
                namePersian: "امضا شده‌ها",
                href: "/dashboard/sales/contracts?status=SIGNED",
                icon: FaSignature,
                show: true,
              },
            ],
          },
          {
            name: "Customers",
            namePersian: "مشتریان",
            href: "/dashboard/crm/customers",
            icon: FaUsers,
            show: true,
            children: [
              {
                name: "All Customers",
                namePersian: "همه مشتریان",
                href: "/dashboard/crm/customers?workspace=sales",
                icon: FaList,
                show: true,
              },
              {
                name: "Add Customer",
                namePersian: "افزودن مشتری",
                href: "/dashboard/crm/customers/create?workspace=sales",
                icon: FaPlus,
                show: hasPermission(WORKSPACES.SALES, "edit" as any),
              },
            ],
          },
          {
            name: "Products",
            namePersian: "محصولات",
            href: "/dashboard/sales/products",
            icon: FaHandshake,
            show: true,
            children: [
              {
                name: "Product Catalog",
                namePersian: "کاتالوگ محصولات",
                href: "/dashboard/sales/products",
                icon: FaList,
                show: true,
              },
            ],
          },
          { name: "Partner Management", namePersian: "مدیریت همکاران",
            href: "/dashboard/sales/partners", icon: FaHandshake,
            show: partnerRouteAccess['/dashboard/sales/partners'] === true },
          {
            name: "Partner Inquiries",
            namePersian: "استعلام های همکار",
            href: "/dashboard/sales/partner-inquiries",
            icon: FaClipboardList,
            show: partnerRouteAccess['/dashboard/sales/partner-inquiries'] === true,
          },
          {
            name: "Partner Cases",
            namePersian: "پرونده‌ها و حساب همکار",
            href: "/dashboard/sales/partner-cases",
            icon: FaFileContract,
            show: partnerRouteAccess['/dashboard/sales/partner-cases'] === true,
          },
          {
            name: "Reports",
            namePersian: "گزارش‌های فروش",
            href: "/dashboard/sales/reports",
            icon: FaChartLine,
            show: true,
          },
        ];

      case WORKSPACES.BI:
        return [
          {
            name: "Business Intelligence",
            namePersian: "هوش تجاری",
            href: "/dashboard/bi",
            icon: FaChartPie,
            show: true,
          },
          {
            name: "Recommendations",
            namePersian: "پیشنهادها",
            href: "/dashboard/bi/recommendations",
            icon: FaChartLine,
            show: true,
          },
          {
            name: "Reconciliation",
            namePersian: "تطبیق",
            href: "/dashboard/bi/reconciliation",
            icon: FaMoneyBillWave,
            show: true,
          },
          {
            name: "Sellers",
            namePersian: "فروشندگان",
            href: "/dashboard/bi/sellers",
            icon: FaUsers,
            show: true,
          },
          {
            name: "Commercial Mix",
            namePersian: "ترکیب تجاری",
            href: "/dashboard/bi/commercial-mix",
            icon: FaWarehouse,
            show: true,
          },
        ];

      case WORKSPACES.CRM:
        return [
          {
            name: "CRM Dashboard",
            namePersian: "داشبورد CRM",
            href: "/dashboard/crm",
            icon: FaChartLine,
            show: true,
          },
          {
            name: "Potential Projects",
            namePersian: "پروژه‌های احتمالی",
            href: "/dashboard/crm/potential-projects",
            icon: FaBuilding,
            show: crmPresentation,
          },
          {
            name: "Follow Ups",
            namePersian: "پیگیری‌ها",
            href: "/dashboard/crm/follow-ups",
            icon: FaHistory,
            show: crmPresentation,
          },
          {
            name: "Customers",
            namePersian: "مشتریان",
            href: "/dashboard/crm/customers",
            icon: FaUsers,
            show: true,
            children: [
              {
                name: "All Customers",
                namePersian: "همه مشتریان",
                href: "/dashboard/crm/customers",
                icon: FaList,
                show: true,
              },
              {
                name: "Add Customer",
                namePersian: "افزودن مشتری",
                href: "/dashboard/crm/customers/create",
                icon: FaPlus,
                show: hasPermission(WORKSPACES.CRM, "edit" as any),
              },
            ],
          },
          {
            name: "Contacts",
            namePersian: "مخاطبین",
            href: "/dashboard/crm/contacts",
            unavailable: true,
            icon: FaUser,
            show: true,
          },
          {
            name: "Leads",
            namePersian: "سرنخ‌ها",
            href: "/dashboard/crm/leads",
            unavailable: true,
            icon: FaBullhorn,
            show: true,
          },
          {
            name: "Communications",
            namePersian: "ارتباطات",
            href: "/dashboard/crm/communications",
            unavailable: true,
            icon: FaHandshake,
            show: true,
          },
          {
            name: "Reports",
            namePersian: "گزارش‌های CRM",
            href: "/dashboard/crm/reports",
            unavailable: true,
            icon: FaChartLine,
            show: true,
          },
        ];

      case WORKSPACES.PURCHASING:
        return [{name:'PurchasingDashboard',namePersian:'داشبورد خرید',href:'/dashboard/purchasing',icon:FaShoppingCart,show:true,exact:true},
          {name:'inquiries',namePersian:'استعلام‌های ثبت‌شده',href:'/dashboard/purchasing/inquiries',icon:FaClipboardList,show:purchasingSections.includes('inquiries')},
          {name:'purchase-records',namePersian:'سوابق و جزئیات',href:'/dashboard/purchasing/requests',icon:FaHistory,show:true,children:[
          ...[['requests','درخواست‌های خرید',FaClipboardList],['orders','سفارش‌های خرید',FaClipboardList],['receipts','دریافت بار',FaTruck],['exchanges','تعویض‌ها',FaExchangeAlt],['suppliers','تأمین‌کنندگان',FaBuilding],['inventory','بارهای پذیرفته‌شده',FaWarehouse],['finance','پیگیری حسابداری',FaCalculator],['changes','تغییر و لغو',FaHistory]].map(([id,label,icon])=>({name:String(id),namePersian:String(label),href:`/dashboard/purchasing/${id}`,icon,show:purchasingSections.includes(String(id))}))]}];
      case WORKSPACES.HR:
        return projectHrNavigation(currentUser?.permissions?.features || [], currentUser?.role).map((item) => ({
          name: item.id,
          namePersian: item.label,
          href: item.href,
          icon: ({
            dashboard: FaChartLine,
            structure: FaBuilding,
            hiring: FaUserPlus,
            tasks: FaClipboardList,
            personnel: FaUsers,
            authority: FaShieldAlt,
            migration: FaClipboardList,
            users: FaUserCog,
          } as Record<string, any>)[item.id] || FaClipboardList,
          show: true,
        }));

      case WORKSPACES.ACCOUNTING:
        return [
          {
            name: "Accounting work",
            namePersian: "کارهای امروز",
            href: "/dashboard/accounting",
            icon: FaClipboardList,
            show: true,
          },
          {
            name: "جایگزینی حسابداری",
            namePersian: "مهاجرت، تطبیق و بازیابی",
            href: "/dashboard/accounting/replacement",
            icon: FaHistory,
            show: true,
          },
          {
            name: "Accounting Dispatch",
            namePersian: "فرمان‌های ارسال",
            href: "/dashboard/accounting/dispatch",
            icon: FaTruck,
            show: true,
          },
          ...accountingNavigationGroups.map((group) => ({
            name: group.id,
            namePersian: group.label,
            href: accountingGroupHref(group.id),
            icon: ({ review: FaClipboardList, money: FaMoneyCheckAlt, records: FaCalculator, reports: FaChartLine })[group.id],
            show: true,
          })),
          {
            name: "Biometric Connector",
            namePersian: "وضعیت اسکنر اثر انگشت",
            href: "/dashboard/accounting/settings/biometric-connector",
            icon: FaFingerprint,
            show:
              currentUser?.role === "ADMIN" ||
              Boolean(currentUser?.permissions?.features?.some((permission) => permission.feature === "accounting_biometric_diagnostics_view")),
          },
        ];

      case WORKSPACES.INVENTORY:
        return [
          {
            name: "Inventory Dashboard",
            namePersian: "داشبورد انبار",
            href: "/dashboard/inventory",
            icon: FaChartLine,
            show: true,
          },
          {
            name: "Master Data",
            namePersian: "داده‌های پایه",
            href: "/dashboard/inventory/master-data",
            icon: FaCog,
            show: true,
          },
          {
            name: "Products",
            namePersian: "محصولات",
            href: "/dashboard/sales/products",
            icon: FaWarehouse,
            show: true,
          },
          { name: 'Services', namePersian: 'خدمات', href: '/dashboard/inventory/services', icon: FaTools, show: true },
          {
            name: "Stock Movements",
            namePersian: "گردش موجودی",
            href: "/dashboard/inventory/movements",
            unavailable: true,
            icon: FaClipboardList,
            show: true,
          },
          {
            name: "Reports",
            namePersian: "گزارش‌های انبار",
            href: "/dashboard/inventory/reports",
            unavailable: true,
            icon: FaChartLine,
            show: true,
          },
        ];

      case WORKSPACES.SECURITY:
        return [
          {
            name: "Security Dashboard",
            namePersian: "داشبورد گارد",
            href: "/dashboard/security",
            icon: FaChartLine,
            show: true,
          },
          {
            name: "Attendance",
            namePersian: "حضور و غیاب",
            href: "/dashboard/security/attendance",
            icon: FaCalendarAlt,
            show: true,
          },
          {
            name: "Shift Reports",
            namePersian: "گزارش شیفت",
            href: "/dashboard/security/supervisor-reports",
            icon: FaClipboardList,
            show:
              hasPermission(WORKSPACES.SECURITY, WORKSPACE_PERMISSIONS.ADMIN) ||
              canOpenSecurityShiftReport,
          },
          {
            name: "Vehicles",
            namePersian: "خودرویی",
            href: "/dashboard/security/vehicles",
            icon: FaTruck,
            show: true,
          },
          {
            name: "Exceptions",
            namePersian: "استثناها و مأموریت‌ها",
            href: "/dashboard/security/exceptions",
            icon: FaExclamationTriangle,
            show: true,
          },
          {
            name: "Shifts",
            namePersian: "شیفت‌ها",
            href: "/dashboard/security/shifts",
            icon: FaClock,
            show: true,
            separatorBefore: true,
          },
          {
            name: "Reports",
            namePersian: "گزارش‌ها",
            href: "/dashboard/security/reports",
            icon: FaChartLine,
            show: hasPermission(
              WORKSPACES.SECURITY,
              WORKSPACE_PERMISSIONS.ADMIN,
            ),
          },
          {
            name: "Personnel Report History",
            namePersian: "سوابق گزارش پرسنل",
            href: "/dashboard/security/personnel-report-history",
            icon: FaHistory,
            show: hasPermission(
              WORKSPACES.SECURITY,
              WORKSPACE_PERMISSIONS.ADMIN,
            ),
          },
          {
            name: "Personnel",
            namePersian: "کارکنان گارد",
            href: "/dashboard/security/personnel",
            icon: FaShieldAlt,
            show: hasPermission(
              WORKSPACES.SECURITY,
              WORKSPACE_PERMISSIONS.ADMIN,
            ),
          },
          {
            name: "Settings",
            namePersian: "تنظیمات گارد",
            href: "/dashboard/security/settings",
            icon: FaCog,
            show: hasPermission(
              WORKSPACES.SECURITY,
              WORKSPACE_PERMISSIONS.ADMIN,
            ),
          },
        ];

      case WORKSPACES.LOGISTICS:
        return [
          {
            name: "Logistics Dashboard",
            namePersian: "داشبورد لجستیک",
            href: "/dashboard/logistics",
            icon: FaChartLine,
            show: true,
          },
          {
            name: "Loadings",
            namePersian: "بارگیری‌ها",
            href: "/dashboard/logistics/loadings",
            icon: FaTruck,
            show: true,
            children: [
              {
                name: "All Loadings",
                namePersian: "همه بارگیری‌ها",
                href: "/dashboard/logistics/loadings",
                icon: FaList,
                show: true,
              },
              {
                name: "New Loading",
                namePersian: "بارگیری جدید",
                href: "/dashboard/logistics/loadings/new",
                icon: FaPlus,
                show: hasPermission(WORKSPACES.LOGISTICS, "edit" as any),
              },
            ],
          },
          {
            name: "Returns", namePersian: "مرجوعی‌ها", href: "/dashboard/logistics/returns",
            icon: FaTruck, show: true,
          },
        ];

      default:
        return [];
    }
  };

  const renderNavigationItem = (item: NavigationItem, level = 0) => {
    const Icon = item.icon;
    const isCurrent = item === currentItem;
    const isActive = isCurrent || Boolean(currentItem && item.children?.includes(currentItem));
    const hasChildren = item.children && item.children.length > 0;
    const itemKey = item.href;
    const isExpanded = expandedItems.includes(itemKey);
    const submenuId = `${navigationId}-${encodeURIComponent(itemKey)}`;
    const labelClassName = `min-w-0 flex-1 truncate text-right font-bold ${collapsed ? "lg:sr-only" : ""}`;

    if (!item.show) return null;

    return (
      <div
        key={itemKey}
        className={
          item.separatorBefore && !collapsed
            ? "mt-3 border-t border-[var(--sds-border-default)] pt-3 dark:border-[var(--sds-border-subtle)]"
            : undefined
        }
      >
        <div
          className={`sds-dashboard-nav-row flex items-center rounded-xl transition-colors duration-200 ${collapsed ? "min-h-11 gap-2 px-3 py-2 lg:mx-auto lg:h-12 lg:w-12 lg:min-h-12 lg:justify-center lg:p-0" : "min-h-11 gap-2 px-3 py-2"} ${
            level > 0 ? "mr-4" : ""
          } ${
            isActive
              ? "sds-dashboard-nav-active bg-[var(--sds-accent-soft)] text-[var(--sds-accent)]"
              : "text-[var(--sds-text-primary)] hover:bg-[var(--sds-surface-subtle)] dark:text-[var(--sds-text-secondary)] dark:hover:bg-[var(--sds-surface-raised)] dark:hover:text-[var(--sds-text-inverse)]"
          }`}
        >
          {hasChildren ? (
            <ErpPressable
              type="button"
              aria-expanded={!collapsed && isExpanded}
              aria-controls={collapsed ? undefined : submenuId}
              data-current-section={isActive || undefined}
              onClick={() => {
                if (collapsed) onExpandRail?.();
                if (!collapsed || !isExpanded) toggleExpanded(itemKey);
              }}
              className={`sds-dashboard-nav-control relative flex min-w-0 flex-1 items-center ${collapsed ? "gap-3 lg:h-12 lg:w-12 lg:flex-none lg:justify-center" : "justify-between gap-4"}`}
            >
              <span className="flex min-w-0 items-center gap-3">
                <span className="sds-dashboard-nav-icon"><Icon className="h-5 w-5" /></span>
                <span className={labelClassName}>{item.namePersian}</span>
                {item.badgeCount !== undefined && <DutyCountBadge count={item.badgeCount} collapsed={collapsed} />}
              </span>
              {!collapsed && <FaChevronDown className="sds-dashboard-chevron h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
            </ErpPressable>
          ) : item.unavailable ? (
            <ErpPressable disabled aria-label={`${item.namePersian}؛ به‌زودی`} variant="ghost" className="sds-dashboard-nav-control flex min-w-0 flex-1 items-center gap-3">
              <span className="sds-dashboard-nav-icon"><Icon className="h-5 w-5" /></span><span className={labelClassName}>{item.namePersian}</span>{!collapsed && <span className="shrink-0 text-xs">به‌زودی</span>}
            </ErpPressable>
          ) : (
            <Link
              href={item.href}
              tabIndex={0}
              aria-current={isCurrent ? "page" : undefined}
              title={collapsed ? item.namePersian : undefined}
              onClick={() => onNavigate?.(item.href)}
              className={`sds-dashboard-nav-control relative flex min-w-0 flex-1 items-center gap-3 ${collapsed ? "lg:h-12 lg:w-12 lg:flex-none lg:justify-center" : ""}`}
            >
              <span className="sds-dashboard-nav-icon"><Icon className="h-5 w-5" /></span>
              <span className={labelClassName}>{item.namePersian}</span>
              {item.badgeCount !== undefined && <DutyCountBadge count={item.badgeCount} collapsed={collapsed} />}
            </Link>
          )}
        </div>

        {hasChildren && !collapsed && (
          <div
            id={submenuId}
            className="sds-dashboard-submenu"
            data-expanded={isExpanded || undefined}
            aria-hidden={!isExpanded}
            ref={element => { if (element) element.inert = !isExpanded; }}
          >
            <div className="sds-dashboard-submenu-body">
              {item.children?.map(child => renderNavigationItem(child, level + 1))}
            </div>
          </div>
        )}
      </div>
    );
  };

  const navigationItems = getNavigationItems();
  if (currentWorkspace) navigationItems.splice(1, 0, {
    name: 'Task-scoped HR duties',
    namePersian: 'وظایف بین‌واحدی',
    href: `${WORKSPACE_CONFIG[currentWorkspace].path}/duties`,
    icon: FaClipboardList,
    show: true,
    badgeCount: dutyCount,
  });

  const availableLinks = navigationItems
    .filter(item => item.show && !item.unavailable)
    .flatMap(item => item.children ?? [item])
    .filter(item => item.show && !item.unavailable);
  const currentItem = availableLinks
    .map(item => {
      const [path, query] = item.href.split("?");
      const entries = Array.from(new URLSearchParams(query));
      const exact = item.exact || path === "/dashboard" || path === (currentWorkspace && WORKSPACE_CONFIG[currentWorkspace].path);
      const matchesPath = pathname === path || (!exact && pathname.startsWith(path + "/"));
      return { item, matchesPath, pathLength: path.length, entries };
    })
    .filter(({ matchesPath, entries }) => matchesPath && entries.every(([key, value]) => searchParams.getAll(key).includes(value)))
    .sort((a, b) => b.pathLength - a.pathLength || b.entries.length - a.entries.length)[0]?.item;

  const primaryPath = currentWorkspace && mobilePrimaryActionPaths[currentWorkspace];
  const primaryAction = mobilePrimaryActionTarget && primaryPath
    ? availableLinks.find(item => item.href.split("?")[0] === primaryPath)
    : undefined;

  return (
    <div className={`flex min-h-0 flex-col lg:h-full ${className}`}>
      {/* Navigation Items */}
      <nav
        aria-label="ناوبری فضای کاری"
        className={`scrollbar-thin w-full flex-none space-y-1 overflow-x-hidden overflow-y-visible p-2 text-sm scrollbar-thumb-[var(--sds-border-strong)] scrollbar-track-[var(--sds-surface-subtle)] lg:flex-1 lg:overflow-y-auto ${collapsed ? "lg:px-0 lg:pb-0 lg:pt-2" : "lg:p-2"}`}
      >
        {navigationItems.map((item) => renderNavigationItem(item))}
      </nav>
      {mobilePrimaryActionTarget && primaryAction && createPortal(
        <ErpButton
          label={primaryAction.namePersian}
          href={primaryAction.href}
          icon={FaPlus}
          variant="glass"
          onClick={() => onNavigate?.(primaryAction.href)}
        />,
        mobilePrimaryActionTarget,
      )}
    </div>
  );
};
