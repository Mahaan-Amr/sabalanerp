'use client';

import { FaFolderOpen, FaUsers } from 'react-icons/fa';
import { ErpShortcutGroup, ErpWorkspacePage } from '@/components/erp';

const destinations = [
  { label: 'فهرست حضور و غیاب', href: '/dashboard/security/settings/attendance-roster', icon: FaUsers },
  { label: 'ساختار گزارش شیفت', href: '/dashboard/security/settings/report-structure', icon: FaFolderOpen },
];

export default function SecuritySettingsPage() {
  return (
    <ErpWorkspacePage className="guard-workspace" title="تنظیمات گارد">
      <ErpShortcutGroup title="بخش‌های تنظیمات" items={destinations} />
    </ErpWorkspacePage>
  );
}
