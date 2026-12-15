'use client';

import React, { useEffect, useState } from 'react';
import { FaBoxes, FaCog, FaTools, FaWarehouse } from 'react-icons/fa';
import { ErpEmptyState, ErpInlineState, ErpLoading, ErpShortcutGroup, ErpWorkspaceLanding, ErpWorkspaceLandingGroups, ErpWorkspaceLandingHeader } from '@/components/erp';
import { dashboardAPI } from '@/lib/api';

type Availability = Record<string, { visible: boolean; enabled: boolean; reason: string | null }>;

const InventoryDashboard: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [availability, setAvailability] = useState<Availability>({});

  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setFailed(false);
    const loadAvailability = async () => {
      try {
        const response = await dashboardAPI.getActionAvailability('inventory');
        if (!active) return;
        if (response.data.success) {
          setAvailability(response.data.data as Availability);
        } else setFailed(true);
      } catch {
        if (active) setFailed(true);
      } finally {
        if (active) setLoading(false);
      }
    };

    loadAvailability();
    return () => { active = false; };
  }, [attempt]);

  if (loading) {
    return <ErpLoading />;
  }

  const masterDataSections = [
    { id: 'cut-types', title: 'نوع برش', icon: FaCog, prefix: 'CUT_TYPES' },
    { id: 'stone-materials', title: 'جنس سنگ', icon: FaBoxes, prefix: 'STONE_MATERIALS' },
    { id: 'cut-widths', title: 'عرض برش', icon: FaCog, prefix: 'CUT_WIDTHS' },
    { id: 'thicknesses', title: 'ضخامت', icon: FaCog, prefix: 'THICKNESSES' },
    { id: 'mines', title: 'معدن', icon: FaWarehouse, prefix: 'MINES' },
    { id: 'finish-types', title: 'نوع فرآوری', icon: FaCog, prefix: 'FINISH_TYPES' },
    { id: 'colors', title: 'رنگ/تم', icon: FaCog, prefix: 'COLORS' },
  ].map((section) => ({
    ...section,
    canView: availability[`VIEW_${section.prefix}`]?.enabled === true,
  }));

  const hasAnyMasterDataPermission = masterDataSections.some((section) => section.canView);

  return (
    <ErpWorkspaceLanding fill>
      <ErpWorkspaceLandingHeader title="مدیریت انبار" primaryAction={{ label: 'محصولات', href: '/dashboard/sales/products', icon: FaBoxes }} />
      <ErpWorkspaceLandingGroups>
        {failed ? <ErpInlineState kind="error" title="دریافت دسترسی‌های انبار ممکن نشد" action={{ label: 'تلاش مجدد', onClick: () => setAttempt(n => n + 1) }} /> : <>
          <ErpShortcutGroup title="بخش‌های اصلی انبار" items={[
            { label: 'خدمات', href: '/dashboard/inventory/services', icon: FaTools, disabled: !availability.VIEW_SERVICE?.enabled, detail: !availability.VIEW_SERVICE?.enabled ? availability.VIEW_SERVICE?.reason || 'بدون دسترسی' : undefined },
            { label: 'داده‌های پایه', href: '/dashboard/inventory/master-data', icon: FaCog, disabled: !hasAnyMasterDataPermission, detail: !hasAnyMasterDataPermission ? 'بدون دسترسی' : undefined },
          ]} />
          {hasAnyMasterDataPermission ? <ErpShortcutGroup title="بخش‌های داده‌های پایه" items={masterDataSections.map(section => ({
            label: section.title, href: `/dashboard/inventory/master-data?section=${section.id}`, icon: section.icon,
            disabled: !section.canView, detail: section.canView ? undefined : 'بدون دسترسی',
          }))} /> : <ErpEmptyState icon={FaWarehouse} title="دسترسی داده‌های پایه ندارید" description="برای مشاهده یا مدیریت داده‌های پایه انبار با مدیر سیستم تماس بگیرید." />}
        </>}
        <ErpShortcutGroup title="گردش و گزارش‌ها" items={[
          { label: 'گردش موجودی', disabled: true, detail: 'به‌زودی' },
          { label: 'گزارش‌های انبار', disabled: true, detail: 'به‌زودی' },
        ]} />
      </ErpWorkspaceLandingGroups>
    </ErpWorkspaceLanding>
  );
};

export default InventoryDashboard;
