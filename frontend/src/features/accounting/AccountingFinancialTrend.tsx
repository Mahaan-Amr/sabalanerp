'use client';

import React from 'react';
import { FinancialTrendChart } from '@/components/reporting/FinancialTrendChart';
import { ErpButton, ErpCard, ErpInlineState, ErpListContent, ErpSegmentedControl, ErpSheet, ErpSkeleton } from '@/components/erp';
import {
  financialTrendToman,
  type FinancialTrendPoint,
  type FinancialTrendRange,
  type FinancialTrendState,
} from './accountingFinancialTrendState';

const ranges: Array<{ value: FinancialTrendRange; label: string }> = [
  { value: '1m', label: '۱ ماه' },
  { value: '3m', label: '۳ ماه' },
  { value: '6m', label: '۶ ماه' },
  { value: '1y', label: '۱ سال' },
];

const compactToman = new Intl.NumberFormat('fa-IR', { notation: 'compact', maximumFractionDigits: 1 });
const formatToman = (value: number) => `${compactToman.format(value)} تومان`;

type SeriesKey = 'invoiced' | 'received' | 'outstanding';
const seriesLabels: Record<SeriesKey, string> = {
  invoiced: 'فاکتور‌شده',
  received: 'دریافت‌شده',
  outstanding: 'مانده مطالبات',
};

const seriesKeys = Object.keys(seriesLabels) as SeriesKey[];
const exactToman = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 1 });
const periodLabel = (point: FinancialTrendPoint) =>
  (point.periodKey === point.monthKey ? `${point.label} ${point.monthKey.slice(0, 4)}` : point.periodKey.replace(/-/g, '/'))
    .replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);

export function FinancialTrendReport({ points }: { points: FinancialTrendPoint[] }) {
  return <ErpListContent rows={points} rowKey={row => row.periodKey} density="compact" columns={[
    { id: 'period', header: 'دوره', mobilePlacement: 'header', sortValue: row => row.periodKey,
      cell: row => <bdi>{periodLabel(row)}</bdi> },
    ...seriesKeys.map(key => ({
      id: key, header: seriesLabels[key], align: 'end' as const,
      sortValue: (row: FinancialTrendPoint) => row[`${key}Rial`],
      cell: (row: FinancialTrendPoint) => {
        const amount = exactToman.format(financialTrendToman(row[`${key}Rial`]));
        return <a href={row.destinations[key]}
          aria-label={`${seriesLabels[key]}، ${periodLabel(row)}، ${amount} تومان`}
          className="inline-flex min-h-11 items-center font-semibold text-[var(--sds-accent)] underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--sds-focus-ring)]">
          <bdi dir="ltr">{amount}</bdi>
        </a>;
      },
    })),
  ]} />;
}

type TrendProps = {
  range: FinancialTrendRange;
  state: FinancialTrendState;
  checking?: boolean;
  onRangeChange: (range: FinancialTrendRange) => void;
  onRetry: () => void;
  compact?: boolean;
};

type Report = 'all' | { periodKey: string };

export function AccountingFinancialTrend(props: TrendProps) {
  const [report, setReport] = React.useState<Report | null>(null);
  return <AccountingFinancialTrendView {...props} report={report} onReportChange={setReport} />;
}

export function AccountingFinancialTrendView({
  range, state, checking = false, onRangeChange, onRetry, compact = false, report, onReportChange,
}: TrendProps & { report: Report | null; onReportChange: (report: Report | null) => void }) {
  const source = state.data;
  const chartData = (source?.points || []).map((point) => ({
    ...point,
    invoiced: financialTrendToman(point.invoicedRial),
    received: financialTrendToman(point.receivedRial),
    outstanding: financialTrendToman(point.outstandingRial),
  }));
  const selected = report && report !== 'all' ? chartData.find(point => point.periodKey === report.periodKey) : undefined;
  const latest = chartData[chartData.length - 1];
  const empty = source && chartData.every((point) => (
    point.invoiced === 0 && point.received === 0 && point.outstanding === 0
  ));

  return (
    <section aria-labelledby="accounting-financial-trend-title">
      <ErpCard className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
          <div>
            <h2 id="accounting-financial-trend-title" className="sds-text-primary text-base font-semibold">روند مالی قراردادها</h2>
            <p className="sds-text-muted mt-1 text-sm">
              {(source?.range ?? range) === '1m' ? 'حرکت روزانه ماه جاری' : 'حرکت ماهانه'} · تومان
            </p>
          </div>
          <div role="group" aria-label="بازه زمانی نمودار روند مالی"
            className="min-w-0 max-w-full [&_.sds-segmented-toolbar>button]:min-w-max [&_button]:whitespace-nowrap">
            <ErpSegmentedControl appearance="toolbar" mobileDensity="compact" options={ranges} value={range} onChange={next => { onReportChange(null); onRangeChange(next); }} />
          </div>
        </div>

        {state.status === 'stale' && (
          <ErpInlineState kind="stale" title="آخرین نمایش موفق نشان داده می‌شود؛ به‌روزرسانی روند ناموفق بود." action={{ label: 'تلاش دوباره', onClick: onRetry }} />
        )}
        {checking && state.status === 'available' && (
          <ErpInlineState kind="stale" title="نمایش قبلی روند مالی است؛ تغییرات در حال بررسی است." />
        )}
        {state.status === 'loading' && source && (
          <ErpInlineState kind="stale" title="نمایش قبلی روند مالی است؛ داده‌های تازه در حال دریافت است." />
        )}
        {state.status === 'error' && !source && (
          <ErpInlineState kind="error" title="روند مالی در دسترس نیست." action={{ label: 'تلاش دوباره', onClick: onRetry }} />
        )}
        {state.status === 'loading' && !source && <ErpSkeleton label="در حال بارگذاری روند مالی" lines={4} className="m-4" />}
        {empty && <ErpInlineState kind="empty" title="هنوز رویداد مالی معناداری برای این بازه ثبت نشده است." />}

        {source && !empty && (
          <div className="px-2 pb-4 sm:px-4" aria-busy={state.status === 'loading'}>
            <div className="grid items-center gap-4 md:grid-cols-[minmax(12rem,1fr)_minmax(0,3fr)]">
              <div className="min-w-0 px-3">
                <p className="sds-text-secondary text-sm">مانده مطالبات · {source.range === '1m' ? 'روز ' : ''}{latest.label}</p>
                <p className="my-2 break-words text-3xl font-bold leading-tight text-[var(--sds-accent)] sm:text-4xl">{formatToman(latest.outstanding)}</p>
                <dl className="sds-text-muted space-y-1 border-t border-[var(--sds-border-subtle)] pt-3 text-sm">
                  {(['invoiced', 'received'] as const).map(key => (
                    <div key={key} className="flex flex-wrap justify-between gap-2">
                      <dt>{seriesLabels[key]}</dt><dd>{formatToman(latest[key])}</dd>
                    </div>
                  ))}
                </dl>
              </div>
              <div className="min-w-0 [&_.recharts-surface]:cursor-pointer">
                <FinancialTrendChart onSelect={point => onReportChange({ periodKey: point.periodKey })} glassTooltip showArea={false} points={chartData} compact={compact} daily={source.range === '1m'}
                  formatValue={value => `${exactToman.format(value)} تومان`} series={[
                    { key: 'invoiced', label: seriesLabels.invoiced, color: 'var(--sds-accent)' },
                    { key: 'received', label: seriesLabels.received, color: 'var(--sds-success)', strokeDasharray: '8 4' },
                    { key: 'outstanding', label: seriesLabels.outstanding, color: 'var(--sds-warning)', strokeDasharray: '2 5' },
                  ]} />
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-2">
              <p className="sds-text-muted text-xs">برای پیگیری مبالغ، یک نقطه روی نمودار انتخاب کنید.</p>
              <ErpButton label="مشاهده گزارش کامل" variant="outline" opensDialog onClick={() => onReportChange('all')} />
            </div>
            <ErpSheet open={report === 'all' || Boolean(selected)} onClose={() => onReportChange(null)}
              presentation="modal" size="wide"
              title={selected ? <>جزئیات مالی دوره <bdi>{periodLabel(selected)}</bdi></> : 'گزارش کامل روند مالی قراردادها'}
              footer={selected ? <ErpButton label="مشاهده گزارش کامل" onClick={() => onReportChange('all')} /> : undefined}>
              <div className="space-y-3">
                <p className="sds-text-secondary text-sm">مبالغ به تومان است. برای مشاهده اسناد مرتبط، مبلغ را انتخاب کنید.</p>
                {(checking || state.status !== 'available') &&
                  <ErpInlineState kind="stale" title="آخرین داده‌های دریافت‌شده نمایش داده می‌شوند و ممکن است به‌روز نباشند." />}
                {(selected ? selected.confidence === 'legacy-fallback' : source.hasLegacyFallback) &&
                  <ErpInlineState kind="stale" title="بخشی از تاریخ‌ها با شواهد قدیمی و اطمینان کمتر نسبت داده شده‌اند." />}
                <FinancialTrendReport points={selected ? [selected] : chartData} />
              </div>
            </ErpSheet>
          </div>
        )}
        {source?.hasLegacyFallback && (
          <p className="sds-text-muted px-4 pb-4 text-xs sm:px-5">
            بخشی از تاریخ‌ها با شواهد قدیمی و اطمینان کمتر نسبت داده شده‌اند.
          </p>
        )}
      </ErpCard>
    </section>
  );
}
