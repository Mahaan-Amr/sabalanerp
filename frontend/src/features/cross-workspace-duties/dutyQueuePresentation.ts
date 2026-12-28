import { FaHistory, FaInbox, FaUserCheck, FaUserShield } from 'react-icons/fa';
import type { CrossWorkspaceDutyView } from './crossWorkspaceDutyApi';

export const buildDutyQueueTabs = (summary?: {
  open: number;
  available: number;
  triage: number;
  historyUnseen: number;
  canManageTriage: boolean;
}) => [
  { value: 'assigned' as const, label: 'برای اقدام من', icon: FaInbox, count: summary?.open, countTone: 'primary' as const },
  { value: 'available' as const, label: 'پذیرش کار', icon: FaUserCheck, count: summary?.available, countTone: 'neutral' as const },
  ...(summary?.canManageTriage
    ? [{ value: 'triage' as const, label: 'تعیین مسئول', icon: FaUserShield, count: summary.triage, countTone: 'neutral' as const }]
    : []),
  { value: 'history' as const, label: 'سوابق', icon: FaHistory, count: summary?.historyUnseen, countTone: 'info' as const, countSuffix: 'جدید' },
];

export const dutyQueueHint: Record<CrossWorkspaceDutyView, string> = {
  assigned: 'کارهای شخصی شما و تصمیم‌های مشترک اینجاست. برای هر تصمیم مشترک، اقدام یک نفر از افراد مجاز کافی است.',
  available: 'با پذیرش هر کار، مسئول انجام آن می‌شوید و آن را در «برای اقدام من» می‌بینید.',
  triage: 'کارهای فردی واحد را با مسئول و بدون مسئول ببینید. اگر مجوز دارید، می‌توانید مسئول کار را تعیین یا عوض کنید.',
  history: 'کارهای تکمیل‌شده، لغوشده یا جایگزین‌شده. «جدید» یعنی از آخرین بازدید شما به سوابق اضافه شده است.',
};

export const dutyQueueEmptyTitle = (view: CrossWorkspaceDutyView) => ({
  assigned: 'کاری در انتظار اقدام شما نیست',
  available: 'کاری برای پذیرش وجود ندارد',
  triage: 'این واحد کار فردی باز ندارد',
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
