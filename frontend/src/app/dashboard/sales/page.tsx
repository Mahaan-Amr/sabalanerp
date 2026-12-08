'use client';

import { useEffect, useState } from 'react';
import { ResponderWorkspaceViewV2Schema } from '@sabalanerp/partner-sales-contracts';
import {
  FaBox, FaChartLine, FaClipboardList, FaCog,
  FaFileContract, FaInbox, FaPlus, FaUsers,
} from 'react-icons/fa';
import {
  ErpShortcutGroup, ErpWorkspaceLanding, ErpWorkspaceLandingGroups,
  ErpWorkspaceLandingHeader, type ErpShortcut,
} from '@/components/erp';
import { useAuth } from '@/contexts/AuthContext';
import { useWorkspace, WORKSPACE_PERMISSIONS, WORKSPACES } from '@/contexts/WorkspaceContext';
import { createPartnerWorkspaceHttpPort } from '@/features/partner-sales/workspaces/partnerWorkspaceHttpPort';
import { dashboardAPI, salesAPI } from '@/lib/api';

const contractsHref = '/dashboard/sales/contracts';
const partnerCasesHref = '/dashboard/sales/partner-cases';

type InquirySummary =
  | { kind: 'hidden' }
  | { kind: 'ready'; pending: number }
  | { kind: 'error' };

type LandingAccess = {
  userId: string;
  canManageSettings: boolean;
  canViewPartnerCases: boolean;
  inquiry: InquirySummary;
};

const defaultAccess = {
  canManageSettings: false,
  canViewPartnerCases: false,
  inquiry: { kind: 'hidden' } as const,
};

const workShortcuts: ErpShortcut[] = [
  { label: 'ایجاد مشتری', href: '/dashboard/crm/customers/create?workspace=sales', icon: FaUsers },
  { label: 'ایجاد محصول', href: '/dashboard/sales/products/create', icon: FaBox },
];

const reportShortcuts: ErpShortcut[] = [
  { label: 'گزارش فروش', href: '/dashboard/sales/reports', icon: FaChartLine },
  { label: 'برنامه و بودجه فروشندگان', href: '/dashboard/sales/commitments', icon: FaClipboardList },
];

async function loadInquirySummary(): Promise<InquirySummary> {
  try {
    const result = await createPartnerWorkspaceHttpPort().query({
      schemaVersion: 2,
      purpose: 'RESPONDER_WORKSPACE',
      summaryOnly: true,
    });
    if (!result.ok) return { kind: result.error.status === 403 ? 'hidden' : 'error' };
    const summary = ResponderWorkspaceViewV2Schema.safeParse(result.value);
    return summary.success
      ? { kind: 'ready', pending: summary.data.contractCounts?.pending ?? 0 }
      : { kind: 'error' };
  } catch (error) {
    const status = (error as { response?: { status?: number } } | null)?.response?.status;
    return { kind: status === 401 || status === 403 ? 'hidden' : 'error' };
  }
}

export default function SalesWorkspacePage() {
  const { user } = useAuth();
  const { hasPermission } = useWorkspace();
  const userId = user?.id;
  const [access, setAccess] = useState<LandingAccess | null>(null);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    const update = (patch: Partial<Omit<LandingAccess, 'userId'>>) => {
      if (!active) return;
      setAccess(previous => ({
        ...defaultAccess,
        ...(previous?.userId === userId ? previous : {}),
        ...patch,
        userId,
      }));
    };

    void salesAPI.getCommercialSettings().then(
      response => update({ canManageSettings: response.data.data.canManage === true }),
      () => update({ canManageSettings: false }),
    );
    void dashboardAPI.getRouteAvailability(partnerCasesHref).then(
      response => update({ canViewPartnerCases: response.data.data.allowed === true }),
      () => update({ canViewPartnerCases: false }),
    );
    void loadInquirySummary().then(inquiry => update({ inquiry }));

    return () => { active = false; };
  }, [userId]);

  const { canManageSettings, canViewPartnerCases, inquiry } =
    access && access.userId === userId ? access : defaultAccess;
  const canViewSellerComparisons = user?.role === 'ADMIN' ||
    hasPermission(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.ADMIN);

  const work: ErpShortcut[] = [
    ...(inquiry.kind === 'ready' ? [{
      label: 'استعلام‌های همکار',
      href: '/dashboard/sales/partner-inquiries?view=pending',
      icon: FaInbox,
      detail: `${inquiry.pending.toLocaleString('fa-IR')} در انتظار`,
    }] : []),
    ...(canViewPartnerCases ? [{
      label: 'قراردادها و پرونده‌های فروش',
      href: partnerCasesHref,
      icon: FaFileContract,
    }] : []),
    ...workShortcuts,
  ];
  const reports: ErpShortcut[] = [
    ...reportShortcuts,
    ...(canViewSellerComparisons ? [{
      label: 'ثبت حسابداری فروشندگان',
      href: '/dashboard/sales/reports?view=accounting-registered&period=month',
      icon: FaChartLine,
    }] : []),
    ...(canManageSettings ? [{
      label: 'تنظیمات فروش',
      href: '/dashboard/sales/settings',
      icon: FaCog,
    }] : []),
  ];

  return (
    <ErpWorkspaceLanding fill>
      <ErpWorkspaceLandingHeader
        title="داشبورد فروش"
        primaryAction={{ label: 'ایجاد قرارداد', href: `${contractsHref}/create`, icon: FaPlus }}
        secondaryActions={[{ label: 'مشاهده قراردادها', href: contractsHref, icon: FaFileContract }]}
      />
      <ErpWorkspaceLandingGroups>
        <ErpShortcutGroup
          title="کارهای فروش"
          items={work}
          error={inquiry.kind === 'error' ? 'دریافت استعلام‌های همکار ممکن نشد' : undefined}
        />
        <ErpShortcutGroup title={canManageSettings ? 'گزارش‌ها و تنظیمات' : 'گزارش‌ها'} items={reports} />
      </ErpWorkspaceLandingGroups>
    </ErpWorkspaceLanding>
  );
}
