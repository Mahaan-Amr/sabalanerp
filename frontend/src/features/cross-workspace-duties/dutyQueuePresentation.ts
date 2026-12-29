import { FaHistory, FaInbox, FaUsers } from 'react-icons/fa';
import type { CrossWorkspaceDuty, CrossWorkspaceDutyView } from './crossWorkspaceDutyApi';

export type DutyQueueTab = 'assigned' | 'unit' | 'history';

// The manager list already contains every claimable duty, including those
// the manager can personally claim. Use one scope for both rows and badge.
export const unitDutyView = (canManageTriage?: boolean) => canManageTriage ? 'triage' : 'available';

export function dutyReceiptCutoff(view: CrossWorkspaceDutyView, duties: Pick<CrossWorkspaceDuty, 'access' | 'updatedAt'>[]) {
  if (view === 'assigned') return undefined;
  let latest: string | undefined;
  for (const duty of duties) {
    if (view !== 'history' && duty.access !== 'AVAILABLE') continue;
    if (!latest || duty.updatedAt > latest) latest = duty.updatedAt;
  }
  return latest;
}

export const buildDutyQueueTabs = (summary?: {
  open: number;
  available: number;
  triage: number;
  historyUnseen: number;
  canManageTriage: boolean;
}) => [
  { value: 'assigned' as const, label: 'وظایف من', icon: FaInbox, count: summary?.open, countTone: 'primary' as const },
  { value: 'unit' as const, label: 'وظایف واحد', icon: FaUsers, count: summary?.[unitDutyView(summary.canManageTriage)], countTone: 'neutral' as const },
  { value: 'history' as const, label: 'سوابق', icon: FaHistory, count: summary?.historyUnseen, countTone: 'info' as const, countSuffix: 'جدید' },
];

export const dutyQueueEmptyTitle = (view: CrossWorkspaceDutyView) => ({
  assigned: 'کاری در انتظار اقدام شما نیست',
  available: 'کاری برای پذیرش وجود ندارد',
  triage: 'وظیفهٔ فردیِ باز در این واحد وجود ندارد',
  history: 'هنوز کاری بسته نشده است',
}[view]);

export const dutyClaimFailureMessage = (error: any) => {
  const safeBackendMessage = String(error?.response?.data?.error || error?.response?.data?.message || '').trim();
  if (/[؀-ۿ]/.test(safeBackendMessage)) return safeBackendMessage;
  if (error?.response?.status === 409) {
    return 'پذیرش وظیفه متوقف شد؛ وضعیت آن هم‌زمان تغییر کرده است. فهرست را به‌روزرسانی کنید.';
  }
  if (error?.response?.status === 403) {
    return 'پذیرش وظیفه متوقف شد؛ مجوز لازم فعال نیست. مدیر همان فضای کاری باید دسترسی یا مسئول دیگری را تعیین کند.';
  }
  return 'پذیرش وظیفه انجام نشد. اطلاعات فعلی حفظ شده است؛ دوباره تلاش کنید و در صورت تکرار با مدیر سیستم تماس بگیرید.';
};
