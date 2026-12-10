'use client';

import React from 'react';
import { FaChartLine } from 'react-icons/fa';
import { FinancialTrendChart } from '@/components/reporting/FinancialTrendChart';
import { ErpCard, ErpInlineState, ErpSegmentedControl, ErpSkeleton } from '@/components/erp';
import {
  financialTrendToman,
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

export function AccountingFinancialTrend({
  range,
  state,
  checking = false,
  onRangeChange,
  onRetry,
  compact = false,
}: {
  range: FinancialTrendRange;
  state: FinancialTrendState;
  checking?: boolean;
  onRangeChange: (range: FinancialTrendRange) => void;
  onRetry: () => void;
  compact?: boolean;
}) {
  const source = state.data;
  const chartData = (source?.points || []).map((point) => ({
    ...point,
    invoiced: financialTrendToman(point.invoicedRial),
    received: financialTrendToman(point.receivedRial),
    outstanding: financialTrendToman(point.outstandingRial),
  }));
  const empty = source && chartData.every((point) => (
    point.invoiced === 0 && point.received === 0 && point.outstanding === 0
  ));

  return (
    <section aria-labelledby="accounting-financial-trend-title">
    <ErpCard className="overflow-hidden">
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="accounting-financial-trend-title" className="sds-text-primary text-base font-semibold">روند مالی قراردادها</h2>
            <p className="sds-text-muted mt-1 text-sm">
              {range === '1m' ? 'حرکت روزانه ماه جاری' : 'حرکت ماهانه'} · نمایش فشرده تومان از مبالغ منبع ریالی
            </p>
          </div>
          <span className="sds-neumorphic-icon sds-tone-primary inline-flex h-11 w-11 shrink-0 items-center justify-center" aria-hidden="true">
            <FaChartLine className="h-4 w-4" />
          </span>
        </div>
        <div role="group" aria-label="بازه زمانی نمودار روند مالی">
          <ErpSegmentedControl appearance="toolbar" mobileDensity="compact" options={ranges} value={range} onChange={onRangeChange} />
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
      {source?.hasLegacyFallback && (
        <ErpInlineState kind="stale" title="بخشی از تاریخ‌ها با شواهد قدیمی و اطمینان کمتر نسبت داده شده‌اند." />
      )}
      {state.status === 'error' && !source && (
        <ErpInlineState kind="error" title="روند مالی در دسترس نیست." action={{ label: 'تلاش دوباره', onClick: onRetry }} />
      )}
      {state.status === 'loading' && !source && <ErpSkeleton label="در حال بارگذاری روند مالی" lines={4} className="m-4" />}
      {empty && <ErpInlineState kind="empty" title="هنوز رویداد مالی معناداری برای این بازه ثبت نشده است." />}

      {source && !empty && (
        <div className="px-2 pb-4 sm:px-4" aria-busy={state.status === 'loading'}>
          <FinancialTrendChart glassTooltip points={chartData} compact={compact} daily={source.range === '1m'}
            formatValue={value => formatToman(value)} series={[
              { key: 'invoiced', label: seriesLabels.invoiced, color: 'var(--sds-accent)' },
              { key: 'received', label: seriesLabels.received, color: 'var(--sds-success)' },
              { key: 'outstanding', label: seriesLabels.outstanding, color: 'var(--sds-warning)' },
            ]} />
          <div
            className="mt-3 max-h-40 space-y-2 overflow-y-auto rounded-[var(--sds-radius-card)] border border-[var(--sds-border-subtle)] bg-[var(--sds-surface-subtle)] p-2"
            aria-label="پیوندهای نقاط روند مالی"
          >
            {chartData.map((point) => (
              <div key={point.periodKey} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="sds-text-muted min-w-12">{point.label}</span>
                {(Object.keys(seriesLabels) as SeriesKey[]).map((series) => (
                  <a
                    key={`${point.periodKey}-${series}`}
                    href={point.destinations[series]}
                    className="sds-text-primary inline-flex min-h-11 items-center rounded-[var(--sds-radius-control)] px-2 py-1 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sds-focus-ring)]"
                  >
                    {seriesLabels[series]}: {formatToman(point[series])}
                  </a>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </ErpCard>
    </section>
  );
}
