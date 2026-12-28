import {
  LuBadgeCheck, LuBanknote, LuClipboardCheck, LuFilePenLine, LuFileCheck2,
  LuFiles, LuHandCoins, LuPackageSearch, LuReceiptText, LuShieldCheck, LuTruck,
  LuPackageX, LuUsersRound,
} from 'react-icons/lu';
import type { CrossWorkspaceDuty } from './crossWorkspaceDutyApi';

// A category describes the business operation. Its individual steps retain
// their own action, authorization and destination.
const categories = {
  correction: { label: 'اصلاح قرارداد', icon: LuFilePenLine, tone: 'info' },
  collateral: { label: 'وثیقه استخدام', icon: LuShieldCheck, tone: 'purple' },
  employmentContract: { label: 'قرارداد استخدام', icon: LuFileCheck2, tone: 'purple' },
  hiring: { label: 'بررسی استخدام', icon: LuUsersRound, tone: 'purple' },
  hr: { label: 'امور منابع انسانی', icon: LuClipboardCheck, tone: 'purple' },
  finance: { label: 'امور مالی منابع انسانی', icon: LuReceiptText, tone: 'info' },
  payroll: { label: 'حقوق و دستمزد', icon: LuBanknote, tone: 'info' },
  dispatch: { label: 'مجوز ارسال و ضمانت فروشنده', icon: LuBadgeCheck, tone: 'success' },
  guarantee: { label: 'انتقال ضمانت', icon: LuHandCoins, tone: 'info' },
  loading: { label: 'رسیدگی به بارگیری', icon: LuTruck, tone: 'success' },
  cancellation: { label: 'لغو بارگیری', icon: LuPackageX, tone: 'success' },
  purchaseInquiry: { label: 'استعلام خرید', icon: LuPackageSearch, tone: 'primary' },
  partnerPricing: { label: 'استعلام قیمت فروش همکار', icon: LuHandCoins, tone: 'primary' },
  other: { label: 'سایر وظایف', icon: LuFiles, tone: 'neutral' },
} as const;

export type DutyCategory = keyof typeof categories;
type DutyStep = { category: DutyCategory; action: string; source: string };

const steps: Record<string, DutyStep> = {
  ACCOUNTING_PROCESS_CONTRACT_CORRECTION: { category: 'correction', action: 'بررسی درخواست اصلاح', source: 'فروش' },
  ACCOUNTING_DECIDE_CONTRACT_CORRECTION: { category: 'correction', action: 'تصمیم درباره اصلاح', source: 'فروش' },
  ACCOUNTING_VERIFY_CONTRACT_CORRECTION: { category: 'correction', action: 'تأیید اصلاح', source: 'فروش' },
  SALES_EDIT_CONTRACT_CORRECTION: { category: 'correction', action: 'ویرایش قرارداد', source: 'حسابداری' },
  HIRING_COLLATERAL_RECORD_RECEIPT: { category: 'collateral', action: 'ثبت دریافت وثیقه', source: 'منابع انسانی' },
  HIRING_COLLATERAL_VERIFY_RECEIPT: { category: 'collateral', action: 'تأیید دریافت وثیقه', source: 'منابع انسانی' },
  HIRING_COLLATERAL_RECORD_ORIGINAL_RETURN: { category: 'collateral', action: 'ثبت بازگرداندن اصل وثیقه', source: 'منابع انسانی' },
  HIRING_COLLATERAL_VERIFY_ORIGINAL_RETURN: { category: 'collateral', action: 'تأیید بازگرداندن اصل وثیقه', source: 'منابع انسانی' },
  HIRING_CONTRACT_REVIEW: { category: 'employmentContract', action: 'بررسی قرارداد کاغذی', source: 'منابع انسانی' },
  COMPANY_MANAGER_REVIEW: { category: 'hiring', action: 'بررسی مدیریت شرکت', source: 'منابع انسانی' },
  COMPANY_MANAGER_DECISION: { category: 'hiring', action: 'تصمیم مدیریت شرکت', source: 'منابع انسانی' },
  RESPONSIBLE_SUPERVISOR_REVIEW: { category: 'hiring', action: 'بررسی سرپرست مسئول', source: 'منابع انسانی' },
  LEGACY_HR_WORK_ITEM_REVIEW: { category: 'hr', action: 'بررسی وظیفه منابع انسانی', source: 'منابع انسانی' },
  FINANCE_RECORDING: { category: 'finance', action: 'ثبت مالی', source: 'منابع انسانی' },
  FINANCE_APPROVAL: { category: 'finance', action: 'تأیید مالی', source: 'منابع انسانی' },
  PAYROLL_PREPARATION: { category: 'payroll', action: 'آماده‌سازی حقوق', source: 'منابع انسانی' },
  PAYROLL_APPROVAL: { category: 'payroll', action: 'تأیید حقوق', source: 'منابع انسانی' },
  CONTRACT_DISPATCH_DECISION: { category: 'dispatch', action: 'بررسی مجوز ارسال', source: 'فروش' },
  CONTRACT_CREDIT_TRANSFER: { category: 'guarantee', action: 'پذیرش انتقال ضمانت', source: 'فروش' },
  SELLER_DISPATCH_REVIEW: { category: 'loading', action: 'رسیدگی به بارگیری', source: 'لجستیک' },
  LOADING_CANCELLATION_REVIEW: { category: 'cancellation', action: 'بررسی لغو بارگیری', source: 'لجستیک' },
  PURCHASING_INQUIRY_REVIEW: { category: 'purchaseInquiry', action: 'بررسی استعلام خرید', source: 'خرید' },
  PARTNER_PRICE_REVIEW: { category: 'partnerPricing', action: 'بررسی قیمت', source: 'فروش همکار' },
  PARTNER_PRICE_RESULT: { category: 'partnerPricing', action: 'نتیجه استعلام قیمت', source: 'فروش' },
};

export function dutyStep(code: string): DutyStep | undefined {
  return Object.prototype.hasOwnProperty.call(steps, code) ? steps[code] : undefined;
}

type CategoryRow = Pick<CrossWorkspaceDuty, 'sourceActionCode' | 'overdue' | 'status'>;

export function groupDuties<T extends CategoryRow>(duties: T[]) {
  // Map preserves the queue's order of first appearance and each step's server order.
  const groups = new Map<DutyCategory, { id: DutyCategory; duties: T[]; overdue: number }>();
  for (const duty of duties) {
    const id = dutyStep(duty.sourceActionCode)?.category ?? 'other';
    let group = groups.get(id);
    if (!group) {
      group = { id, duties: [], overdue: 0 };
      groups.set(id, group);
    }
    group.duties.push(duty);
    if (duty.status === 'OPEN' && duty.overdue) group.overdue++;
  }
  return Array.from(groups.values(), group => ({ ...group, ...categories[group.id] }));
}

export function visibleDutyCategory(groups: { id: DutyCategory }[], preference: string | null) {
  // No preference opens the first group. An explicitly closed list stays closed.
  if (preference === '') return null;
  return groups.find(group => group.id === preference)?.id ?? groups[0]?.id ?? null;
}
