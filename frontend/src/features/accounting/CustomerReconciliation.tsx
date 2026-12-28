import { CustomerReferences } from './CustomerReferences';
import { accountText } from './customerDisplay';
import React from 'react';
import { ErpDisclosure, ErpInlineState, ErpSection, ErpSummaryGrid } from '@/components/erp';
import { accountMoney, type CommercialRow, type CustomerAccount } from './customerAccountModel';

const actions: Record<string, string> = {
  DEBT_TOTAL: 'جمع مانده ریز بدهی‌ها را با کل بدهی باز تطبیق دهید.',
  FREE_TOTAL: 'مانده دریافت‌ها و بستانکاری مستقل را با اعتبار قابل تخصیص مقایسه کنید.',
  LEDGER: 'سرفصل‌های مطالبات و پیش‌دریافت مشتری را با مانده خالص مقایسه کنید.',
  DEBT: 'تخصیص‌های فعال بدهی و برگشت‌های آن را بررسی کنید.',
  TARGET: 'بدهی مقصد این تخصیص در پرونده پیدا نشد. منبع تخصیص را بررسی کنید.',
  CREDIT_REFUND: 'استرداد از بستانکاری مستقل را با مصرف اعتبار مقایسه کنید.',
  FREE: 'اصلاحات، استردادها و تخصیص‌های دریافت را بررسی کنید.',
  OVERDRAWN: 'مصرف بیش از موجودی است. پیش از مصرف مجدد، تخصیص‌ها و استردادها را بررسی کنید.',
  CHECK: 'شماره و مبلغ چک مرتبط با دریافت را بررسی کنید.',
  CHECK_EFFECTIVE: 'مبلغ پرداخت‌نشده یا ابطال چک را با اصلاح دریافت تطبیق دهید.',
  REFUNDABLE: 'وصول چک و مصرف قبلی وجه را پیش از استرداد بررسی کنید.',
  COLLECTION: 'سند بانکی وصول را با رویدادهای چک تطبیق دهید.',
  BANK: 'حساب مالی و مبلغ سند دریافت یا استرداد را بررسی کنید.',
};

const warnings: Record<string, string> = {
  HISTORY_UNAVAILABLE: 'این رکورد بعد از تاریخ مبنا تغییر کرده و مبلغ تاریخی نامشخص است.',
  MISSING_RECEIVABLE: 'دریافتنی ثبت نشده است',
  MISSING_INVOICE: 'مشخصات فاکتور ناقص است',
  MISSING_SEPIDAR: 'مبلغ سپیدار ثبت نشده است',
  NO_POSTING: 'سند قطعی مرتبط پیدا نشد',
  OVERPAID: 'اضافه‌پرداخت تجاری',
  UNREPRESENTABLE_AMOUNT: 'مبلغ کسری ریال یا واحد نامشخص است. سند مبنا را بررسی کنید.',
  SEPIDAR_MISMATCH: 'مغایرت مبلغ سپیدار با فاکتور',
  INVOICE_MISMATCH: 'مغایرت مبلغ فاکتور و دریافتنی',
  BALANCE_MISMATCH: 'مغایرت پرداخت و مانده با مبلغ اولیه',
  SOURCE_MISMATCH: 'مغایرت منشأ فاکتور',
  AMBIGUOUS: 'چند قلم مرتبط پیدا شد',
  LEDGER_MISMATCH: 'مغایرت قلم یا مبلغ دفتر',
};
const display = (amount: string | null) => amount == null ? 'نامشخص' : accountMoney(amount);

export function CommercialReconciliation({ rows }: { rows?: CommercialRow[] }) {
  const [review, setReview] = React.useState(0);
  const target = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!review) return;
    target.current?.focus({ preventScroll:true });
    target.current?.scrollIntoView({block:'start'});
  }, [review]);
  if (!rows?.length) return null;
  const flagged = rows.filter(row => row.flags.length || row.status !== 'EXACT');
  const reasons = Array.from(new Set(flagged.flatMap(row => row.flags))).map(flag => warnings[flag] ?? 'نیازمند بررسی');
  return <div className="space-y-2">
    {flagged.length > 0 && <ErpInlineState kind="stale"
      title={<span>{flagged.length.toLocaleString('fa-IR')} سابقه تجاری نیازمند بررسی است. {reasons.join('، ')}
        <span className="block text-xs font-normal">شماره و مبلغ هر فاکتور را با دریافتنی و سند سپیدار مقایسه کنید. پیش از ثبت مجدد، سابقهٔ دفتر را بررسی کنید.</span>
      </span>}
      action={{label:'بررسی مغایرت‌ها', onClick:()=>setReview(value=>value+1)}} />}
    <ErpDisclosure key={review} expanded={review > 0} title="تطبیق سوابق تجاری با دفتر و سپیدار" density="compact" focusOnOpen>
      <div ref={target} tabIndex={-1} role="region" aria-label="بررسی سوابق تجاری" className="scroll-mt-24">
      <p className="sds-text-secondary text-sm">مبالغ تجاری و سپیدار برای مقایسه‌اند و در مانده قطعی یا اعتبار قابل تخصیص جمع نمی‌شوند.</p>
      {[...flagged, ...rows.filter(row => !row.flags.length && row.status === 'EXACT')].map(row => <section key={row.itemId} className="space-y-2 py-3 text-sm">
        <p>{accountText(row.invoiceNumber,'سابقه مالی')}</p>
        <CustomerReferences values={{'رکورد':row.itemId,'قلم':row.linkedItemId,'سند':row.voucherId}} />
        <strong>{{ EXACT: 'تطبیق قطعی با دفتر', CONFLICT: 'مغایرت سند', UNPROVEN: 'شواهد ناقص' }[row.status]}</strong>
        <p>{row.flags.map(flag => warnings[flag]).join('، ')}</p>
        {row.status !== 'EXACT' && <p className="sds-text-secondary">{row.flags.includes('HISTORY_UNAVAILABLE')
          ? 'تاریخ مبنا را با تاریخ آخرین تغییر رکورد مقایسه کنید.'
          : row.flags.includes('NO_POSTING') || row.flags.includes('MISSING_RECEIVABLE')
            ? 'شمارهٔ فاکتور را در «رکوردها و دریافتنی‌ها» پیدا کنید. اگر سند قبلاً صادر شده، برای تطبیق از همان سند استفاده کنید.'
            : 'مبلغ اولیه، پرداخت‌ها و مانده را با اصل فاکتور و گردش سپیدار تطبیق دهید.'}</p>}
        <ErpSummaryGrid columns={3} items={[
          { label: 'مبلغ اولیه دریافتنی', value: display(row.originalRials) },
          { label: 'پرداخت تجاری', value: display(row.paidRials) },
          { label: 'مانده تجاری', value: display(row.remainingRials) },
          { label: 'مبلغ فاکتور', value: display(row.invoiceRials) },
          { label: 'مبلغ سپیدار', value: display(row.sepidarRials) },
          ...(row.flags.includes('OVERPAID') ? [{ label: 'اضافه‌پرداخت', value: display(row.overpaidRials) }] : []),
          { label: 'ثبت تأییدشده دفتر', value: display(row.ledgerRials) },
          { label: 'مانده قطعی قلم', value: display(row.verifiedRemainingRials) },
        ]} />
      </section>)}
      </div>
    </ErpDisclosure>
  </div>;
}

export default function CustomerReconciliation({ report }: { report: NonNullable<CustomerAccount['reconciliation']> }) {
  const shown = new Set(report.commercial?.flatMap(row => [row.itemId, row.linkedItemId]));
  return <ErpSection title="تطبیق حساب با دفتر کل">
    <div className="space-y-3">
      <ErpSummaryGrid columns={2} items={[
        { label: 'مانده دفتر کل', value: accountMoney(report.ledgerRials) },
        { label: 'اعتبار قابل تخصیص', value: accountMoney(report.allocatableRials) },
        { label: 'تخصیص فعال', value: accountMoney(report.appliedRials) },
        { label: 'جمع استرداد', value: accountMoney(report.refundedRials) },
      ]} />
      <CommercialReconciliation rows={report.commercial} />
      {(['CONFLICT', 'UNPROVEN', 'EXACT'] as const).map(status => {
        const rows = report.recognition?.filter(row => row.status === status && !shown.has(row.itemId));
        if (!rows?.length) return null;
        return <section key={status} className="space-y-2 text-sm">
          <h3>{{ EXACT: 'تطبیق قطعی', CONFLICT: 'مغایرت سند', UNPROVEN: 'نیازمند بررسی منشأ و مصرف' }[status]}</h3>
          {rows.map(row => <div key={row.itemId} className="break-all">
            <p>{accountText(row.invoiceNumber,'قلم مالی')}</p>
            <CustomerReferences values={{'قلم':row.itemId,'سند':row.voucherId}} />
            <p>مبلغ اولیه {accountMoney(row.originalRials)}، ثبت دفتر {accountMoney(row.ledgerRials)}، مانده {accountMoney(row.remainingRials)}</p>
          </div>)}
        </section>;
      })}
      {report.issues.length ? report.issues.map((issue, index) => <div key={index} className="space-y-1 break-words text-sm">
        <ErpInlineState kind="stale" title={actions[issue.code] ?? 'اسناد حساب را بررسی کنید.'} />
        <CustomerReferences values={{'رکورد':issue.recordId}} />
        {issue.code !== 'TARGET' && <p>مبلغ مورد انتظار {accountMoney(issue.expectedRials)}، مبلغ ثبت‌شده {accountMoney(issue.actualRials)}</p>}
      </div>) : !report.commercial?.some(row => row.flags.length) && !report.recognition?.some(row => row.status !== 'EXACT') && <p className="sds-text-secondary text-sm">در اقلام بررسی‌شده مغایرتی پیدا نشد.</p>}
    </div>
  </ErpSection>;
}
