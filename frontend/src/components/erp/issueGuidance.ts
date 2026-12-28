export type IssueKind = 'empty' | 'success' | 'error' | 'stale' | 'permission';

// Message content can select explanatory copy only. Never derive links or commands from it.
export function issueGuidance(kind: IssueKind, text: string, action?: string) {
  if (kind === 'success' || kind === 'empty') return;
  if (kind === 'stale' && /^(در حال |لطفاً صبر|داده آزمایشی|نتیجهٔ آخرین|تحویل پیگیری)/.test(text)) return;
  if (kind === 'permission' && !/دسترسی|مجوز|اجازه|مجاز نیست|اختیار/.test(text)) return;
  if (kind === 'permission') return {
    hint:'سطح دسترسی لازم را با مدیر سامانه بررسی کنید.',
    steps:'نام صفحه و کاری را که اجازهٔ انجام آن را ندارید به مدیر اعلام کنید. پس از تأیید دسترسی، صفحه را دوباره باز کنید.',
  };
  if (/نتیجه.{0,30}(نامشخص|مشخص نیست|معلوم نیست|روشن نیست)|درخواست معلق|ثبت تکراری|ارسال شده باشد/.test(text)) return {
    hint:'تا مشخص شدن نتیجه، درخواست تازه ثبت نکنید.',
    steps:'زمان و مشخصات درخواست را با آخرین مورد در سوابق همین بخش مقایسه کنید. اگر نتیجه روشن نشد، کد پیگیری را به مسئول بخش بدهید.',
  };
  if (/به‌روزرسانی.*(ناموفق|نشد)|بارگذاری.*(نشد|ناموفق)|دریافت اطلاعات|دریافت وضعیت|ارتباط با سرور|پاسخ‌گو|تازه‌سازی/.test(text+' '+(action || ''))) return {
    hint:'اتصال را بررسی کنید و اطلاعات را دوباره بخوانید.',
    steps:'پیش از باز کردن دوبارهٔ صفحه، تغییرات ذخیره‌نشده را حفظ کنید. اگر خطا تکرار شد، زمان و کد پیگیری را به پشتیبانی بدهید.',
  };
  if (action && /تلاش دوباره|تلاش مجدد/.test(action)) return {
    hint:'اتصال را بررسی کنید. اگر ثبت قبلی نامطمئن است، ابتدا سوابق را ببینید.',
    steps:'اگر مشکل ادامه داشت، زمان و کد پیگیری را به پشتیبانی بدهید.',
  };
  if (kind === 'stale' && !/نیازمند|مغایرت|ناقص|تعارض|نامعتبر|امکان‌پذیر نیست|در دسترس نیست|ناموفق|پیدا نشد|مشکل|خطا|نامشخص|مجاز نیست|تعیین تکلیف|انجام نشد|متوقف|مسدود|منقضی/.test(text)) return;
  if (/مغایرت|تعارض|نسخه|تغییر کرده/.test(text)) return {
    hint:'پیش از ادامه، آخرین وضعیت را با اطلاعات فعلی مقایسه کنید.',
    steps:'شماره و تاریخ رکورد را بررسی کنید. اگر شخص دیگری آن را تغییر داده است، پیش از ثبت دوباره با مسئول همان رکورد هماهنگ کنید.',
  };
  return {
    hint: action ? undefined : 'در صورت تکرار، زمان رخداد و پیام را برای پیگیری نگه دارید.',
    steps:'نام صفحه، مرحله‌ای که متوقف شد و کد پیگیری را به مسئول بخش اعلام کنید. گذرواژه، کد ورود و اطلاعات بانکی را ارسال نکنید.',
  };
}

export function visibleInvalidField(notice: HTMLElement) {
  const scope = notice.closest('form, [role="dialog"], main');
  if (!scope) return;
  return Array.from(scope.querySelectorAll<HTMLElement>('[aria-invalid="true"]')).find(el =>
    el.closest('form, [role="dialog"], main') === scope && !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
    !el.matches(':disabled,[aria-disabled="true"]') && el.getClientRects().length > 0);
}

export function focusIssue(target: HTMLElement) {
  if (!target.matches('input,button,select,textarea,a[href],[tabindex]')) target.tabIndex = -1;
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'center', inline:'nearest'});
}
