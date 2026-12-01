'use client';
import { useEffect, useState } from 'react';
import {
  FaBox,
  FaChartLine,
  FaFileContract,
  FaPlus,
  FaCog,
  FaUsers,
  FaClipboardList,
} from 'react-icons/fa';
import { ErpNeumorphicActionGrid, ErpWorkspacePage } from '@/components/erp';
import { ResponderWorkspaceViewV2Schema } from '@sabalanerp/partner-sales-contracts';
import { createPartnerWorkspaceHttpPort } from '@/features/partner-sales/workspaces/partnerWorkspaceHttpPort';
import { useAuth } from '@/contexts/AuthContext';
import { useWorkspace, WORKSPACE_PERMISSIONS, WORKSPACES } from '@/contexts/WorkspaceContext';
import { dashboardAPI, salesAPI } from '@/lib/api';

const baseSalesActions: Array<{
  title: string;
  href: string;
  icon: typeof FaFileContract;
}> = [
  {
    title: 'مشاهده قراردادها',
    href: '/dashboard/sales/contracts',
    icon: FaFileContract,
  },
  {
    title: 'ایجاد قرارداد جدید',
    href: '/dashboard/sales/contracts/create',
    icon: FaPlus,
  },
  {
    title: 'ایجاد مشتری',
    href: '/dashboard/crm/customers/create',
    icon: FaUsers,
  },
  {
    title: 'ایجاد محصول',
    href: '/dashboard/sales/products/create',
    icon: FaBox,
  },
  {
    title: 'گزارش فروش',
    href: '/dashboard/sales/reports',
    icon: FaChartLine,
  },
  {
    title: 'برنامه و بودجه فروشندگان',
    href: '/dashboard/sales/commitments',
    icon: FaClipboardList,
  },
];

export default function SalesWorkspacePage() {
  const { user } = useAuth();
  const { hasPermission } = useWorkspace();
  const [canManageSettings, setCanManageSettings] = useState(false);
  useEffect(() => {
    let active = true;
    void salesAPI.getCommercialSettings().then(response => { if (active) setCanManageSettings(response.data.data.canManage === true); }).catch(() => { if (active) setCanManageSettings(false); });
    return () => { active = false; };
  }, [user?.id]);
  const [canViewPartnerCases, setCanViewPartnerCases] = useState(false);
  const [pendingPartnerContracts, setPendingPartnerContracts] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    setPendingPartnerContracts(null);
    if (user) void createPartnerWorkspaceHttpPort().query({ schemaVersion: 2, purpose: 'RESPONDER_WORKSPACE', summaryOnly: true })
      .then(result => { if (active && result.ok) setPendingPartnerContracts(ResponderWorkspaceViewV2Schema.parse(result.value).contractCounts?.pending ?? 0); })
      .catch(() => { if (active) setPendingPartnerContracts(null); });
    return () => { active = false; };
  }, [user?.id]);
  useEffect(() => {
    let active = true;
    setCanViewPartnerCases(false);
    if (user) void dashboardAPI.getRouteAvailability('/dashboard/sales/partner-cases')
      .then(response => { if (active) setCanViewPartnerCases(response.data.data.allowed === true); })
      .catch(() => { if (active) setCanViewPartnerCases(false); });
    return () => { active = false; };
  }, [user?.id]);
  const canViewSellerComparisons = user?.role === 'ADMIN' || hasPermission(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.ADMIN);
  const salesActions = [
    baseSalesActions[0],
    ...(pendingPartnerContracts !== null ? [{
      title: `استعلام های همکار (${pendingPartnerContracts.toLocaleString('fa-IR')})`,
      href: '/dashboard/sales/partner-inquiries?view=pending',
      icon: FaClipboardList,
    }] : []),
    ...baseSalesActions.slice(1),
    ...(canManageSettings ? [{ title: 'تنظیمات فروش', href: '/dashboard/sales/settings', icon: FaCog }] : []),
    ...(canViewPartnerCases ? [{
      title: 'قراردادها و پرونده‌های فروش',
      href: '/dashboard/sales/partner-cases',
      icon: FaFileContract,
    }] : []),
    ...(canViewSellerComparisons ? [{
      title: 'ثبت حسابداری فروشندگان',
      href: '/dashboard/sales/reports?view=accounting-registered&period=month',
      icon: FaChartLine,
    }] : []),
  ];

  return (
    <ErpWorkspacePage title="داشبورد فروش" className="sds-sales-dashboard-scope pb-24 lg:pb-2">
      <ErpNeumorphicActionGrid
        title="دسترسی سریع"
        showTitle={false}
        desktopColumns={5}
        items={salesActions.map((action) => ({
          id: action.href,
          title: action.title,
          href: action.href,
          icon: action.icon,
        }))}
      />
    </ErpWorkspacePage>
  );
}
