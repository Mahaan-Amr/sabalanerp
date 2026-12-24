import { ErpInlineState, ErpStatus } from '@/components/erp';

export type ReaderHealth = {
  online: boolean;
  reading: boolean;
  connectFailed: boolean;
  pendingCount: number | null;
  offsetMs: number | null;
  clockWarning: boolean;
};

function clockDifference(offsetMs: number) {
  const total = Math.round(Math.abs(offsetMs) / 1000);
  const duration = [Math.floor(total / 86400), Math.floor(total / 3600) % 24, Math.floor(total / 60) % 60, total % 60]
    .map((value, i) => value ? value.toLocaleString('fa-IR') + ' ' + ['روز', 'ساعت', 'دقیقه', 'ثانیه'][i] : '')
    .filter(Boolean).join(' و ');
  return duration ? `ساعت دستگاه ${duration} از سرور ${offsetMs > 0 ? 'عقب' : 'جلو'} است` : 'ساعت دستگاه با سرور هماهنگ است';
}

export function ReaderStatus({ health }: { health?: ReaderHealth }) {
  if (!health) return <ErpStatus label="وضعیت ارتباط نامشخص است" tone="neutral" />;
  const { online, reading, pendingCount, offsetMs, clockWarning } = health;
  return <>
    <div className="flex flex-wrap gap-2">
      <ErpStatus label={online ? 'خوانشگر به سرور متصل است' : 'پیام خوانشگر به سرور نمی‌رسد'} tone={online ? 'success' : 'warning'} />
      <ErpStatus label={!online ? 'وضعیت دستگاه نامشخص است' : reading ? 'ارتباط با دستگاه برقرار است' : health.connectFailed ? 'اتصال شبکه به دستگاه برقرار نشد' : 'خواندن دستگاه ناموفق است'}
        tone={!online ? 'neutral' : reading ? 'success' : 'warning'} />
      <ErpStatus label={pendingCount === null ? 'تعداد ترددهای صف گزارش نشده' :
        `${online ? 'در انتظار ارسال' : 'آخرین تعداد گزارش‌شده در صف'} · ${pendingCount.toLocaleString('fa-IR')} تردد`}
        tone={pendingCount ? 'warning' : 'neutral'} />
    </div>
    {clockWarning && offsetMs !== null
      ? <ErpInlineState kind="stale" title={clockDifference(offsetMs) + '؛ تاریخ و ساعت دستگاه را پیش از تأیید کارکرد بررسی کنید.'} />
      : reading && <p className="text-sm sds-text-secondary">{offsetMs === null ? 'اندازه‌گیری تازه و معتبر از ساعت دستگاه در دسترس نیست.' : clockDifference(offsetMs)}</p>}
  </>;
}
