// Only the register's existing filter values are selectable. Other events can still appear in its history.
const filterLabels = {
  CREATE_INVOICE: 'ایجاد پیش‌نویس صورتحساب',
  APPROVE_FINANCIAL_INVOICE: 'تأیید مالی صورتحساب',
  CREATE_RECEIVABLE: 'ایجاد دریافتنی',
  REGISTER_RECEIPT: 'ثبت دریافت',
  UPDATE_CHECK_STATUS: 'تغییر وضعیت چک',
  TRACK_TAX_SUBMISSION: 'پیگیری ارسال مالیاتی',
  REQUEST_CORRECTION: 'درخواست اصلاح',
  RESOLVE_CORRECTION: 'بستن درخواست اصلاح',
  FLAG_CONTRACT: 'علامت‌گذاری قرارداد',
};

export const auditActionOptions = [
  { label: 'همه عملیات', value: 'ALL' },
  ...Object.entries(filterLabels).map(([value, label]) => ({ value, label })),
];

const actionLabels = new Map(Object.entries({
  ...filterLabels,
  CREATE_REPLACEMENT_INVOICE: 'ایجاد پیش‌نویس جایگزین',
  SAVE_INVOICE_DRAFT: 'ذخیره پیش‌نویس صورتحساب',
  DELETE_DRAFT_ACCOUNTING_RECORD: 'حذف پیش‌نویس سند مالی',
  REVERSE_RECEIPT: 'برگشت دریافت',
  START_ACCOUNTING_VOID_CASE: 'شروع پرونده ابطال',
  CANCEL_ACCOUNTING_VOID_CASE: 'لغو پرونده ابطال',
  COMPLETE_ACCOUNTING_VOID_CASE: 'تکمیل پرونده ابطال',
  VOID_ACCOUNTING_RECORD: 'ابطال رکورد مالی',
  VOID_ACCOUNTING_RECEIVABLE: 'ابطال دریافتنی',
  APPROVE_CORRECTION_FOR_SALES_EDIT: 'تأیید درخواست اصلاح برای ویرایش فروش',
  DECLINE_CORRECTION: 'رد درخواست اصلاح',
  MARK_TAX_READY: 'آماده‌سازی برای ارسال مالیاتی',
  UPDATE_ACCOUNTING_SETTINGS: 'به‌روزرسانی تنظیمات حسابداری',
  CREATE_PARTNER_RECEIVABLE: 'ایجاد دریافتنی همکار',
  ACCOUNTING_REQUESTED_CONTRACT_CORRECTION: 'درخواست اصلاح قرارداد از طرف حسابداری',
  SELLER_REQUESTED_CONTRACT_CORRECTION: 'درخواست اصلاح قرارداد از طرف فروشنده',
}));

const entityLabels = new Map(Object.entries({
  CONTRACT: 'قرارداد',
  SalesContract: 'قرارداد فروش',
  AccountingFinancialRecord: 'سند مالی',
  AccountingFinancialVoidCase: 'پرونده ابطال سند مالی',
  AccountingReceivable: 'دریافتنی',
  AccountingPaymentStatus: 'وضعیت پرداخت',
  AccountingCorrectionRequest: 'درخواست اصلاح',
  AccountingContractFlag: 'علامت قرارداد',
  AccountingTaxRecord: 'رکورد مالیاتی',
  AccountingSetting: 'تنظیمات حسابداری',
  PartnerPaymentPlan: 'برنامه پرداخت همکار',
  LogisticsLoading: 'بارگیری',
}));

export const auditActionLabel = (action: string) => actionLabels.get(action) ?? 'عملیات ناشناخته';
export const auditEntityLabel = (entity?: string | null) =>
  entity ? entityLabels.get(entity) ?? 'نوع رکورد ناشناخته' : 'نوع رکورد ثبت نشده';
