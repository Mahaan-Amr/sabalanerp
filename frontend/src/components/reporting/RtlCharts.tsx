'use client';
import React from 'react';
import { Area, CartesianGrid, ComposedChart, DefaultTooltipContent, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ErpAdaptiveSelect, ErpDropdownOptics, ErpInlineState, ErpPressable } from '@/components/erp';

const faNumber = (value: unknown) => Number(value || 0).toLocaleString('fa-IR');
const compactNumber = new Intl.NumberFormat('fa-IR', { notation: 'compact', maximumFractionDigits: 1 });
const compactAxisValue = (value: number) => compactNumber.formatToParts(value)
  .map(part => part.type === 'compact' && part.value === 'میلیون' ? 'م' : part.value).join('');

const series = [
  { key: 'net', label: 'فروش قطعی خالص', color: 'var(--sds-accent)' },
  { key: 'pipeline', label: 'پایپ‌لاین', color: 'var(--sds-warning)', dashed: true },
  { key: 'adjustments', label: 'تعدیلات', color: 'var(--sds-purple)' },
] as const;

const tooltipStyle = {
  direction: 'rtl' as const,
  textAlign: 'right' as const,
  background: 'var(--sds-surface-raised)',
  border: '1px solid var(--sds-border-default)',
  borderRadius: 'var(--sds-radius-control)',
  color: 'var(--sds-text-primary)',
  boxShadow: 'var(--sds-shadow-raised)',
};

const glassTooltipContentStyle = {
  direction: 'rtl' as const,
  textAlign: 'right' as const,
  background: 'transparent',
  border: 0,
  color: 'var(--sds-text-primary)',
};

export const chartTickInterval = (length: number, maximumVisibleTicks = 8) =>
  Math.max(0, Math.ceil(length / maximumVisibleTicks) - 1);

export const resolveChartLabel = (row: any, labelKey = 'label') =>
  String(row?.[labelKey] ?? row?.statusLabel ?? row?.status ?? 'نامشخص');

type TrendPoint = { key: string; label: string; net: number; pipeline: number; adjustments: number };

function SeriesLegend() {
  return <ul className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-semibold sds-text-secondary">
    {series.map(item => (
      <li key={item.key} className="inline-flex items-center gap-2">
        <span aria-hidden="true" className="sds-report-chart-swatch"
          style={{ borderColor: item.color, borderTopStyle: 'dashed' in item ? 'dashed' : 'solid' }} />
        {item.label}
      </li>
    ))}
  </ul>;
}

type TrendChartProps<T extends TrendPoint> = { data: T[]; onSelect?: (row: T) => void; valueAxisSide?: 'left' | 'right' };
type TrendPresentation = { fillId: string; formatValue: (value: number) => string };

export function SalesTrendChart<T extends TrendPoint>({ formatValue, ...props }: TrendChartProps<T> & {
  formatValue: (value: number) => string;
}) {
  const fillId = `sales-trend-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  if (!props.data.length) return <ErpInlineState kind="empty" title="داده‌ای برای نمایش روند در این بازه وجود ندارد." />;
  return <RtlTrendChart {...props} report={{ fillId, formatValue }} />;
}

export function RtlTrendChart<T extends TrendPoint>({ data, onSelect, valueAxisSide = 'right', report }: TrendChartProps<T> & {
  report?: TrendPresentation;
}) {
  const hasNegativeValues = data.some(row => row.net < 0 || row.pipeline < 0 || row.adjustments < 0);
  const tick = { fontSize: report ? 11 : 10, fill: 'var(--sds-text-secondary)' };
  const alignValueLabelsToRightEdge = Boolean(report && valueAxisSide === 'right');
  const valueAxisWidth = report ? 72 : 92;
  const selectFromIndex = (index: number | string | null | undefined) => {
    const row = index == null ? undefined : data[Number(index)];
    if (row) onSelect?.(row);
  };

  const trendDot = (radius: number, active = false) => function TrendDot({ cx, cy, fill, stroke, strokeWidth, payload }: any) {
    return <circle className="recharts-line-dot" cx={cx} cy={cy} r={radius} fill={fill} stroke={stroke} strokeWidth={strokeWidth}
      pointerEvents={active ? 'none' : undefined} data-trend-key={payload.key} onClick={(event) => {
        event.stopPropagation();
        onSelect?.(payload);
      }} />;
  };
  return (
    <div dir="rtl" className={report ? 'sds-report-chart min-w-0 space-y-3' : 'min-w-0 w-full overflow-hidden'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SeriesLegend />
        {report && onSelect && <div className="w-full min-w-0 sm:w-44">
          <ErpAdaptiveSelect label="جزئیات بازهٔ نمودار" value="" onValueChange={(key) => {
            const row = data.find(point => point.key === key);
            if (row) onSelect(row);
          }}>
            <option value="" disabled>جزئیات بازه</option>
            {data.map(row => <option key={row.key} value={row.key}>{row.label}</option>)}
          </ErpAdaptiveSelect>
        </div>}
      </div>
      {report && <p className="text-xs sds-text-secondary">مبلغ به تومان</p>}
      <div dir={report ? 'ltr' : undefined} role="img"
        aria-label="روند زمانی؛ قدیمی‌ترین بازه در سمت راست و جدیدترین بازه در سمت چپ است"
        className={report ? 'sds-report-chart-plot h-[17rem] min-w-0 sm:h-[21rem]' : 'h-[300px] min-w-0 w-full'}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={report ? { top: 16, right: 12, left: 12, bottom: 8 } : { top: 8, right: 12, left: 16, bottom: 28 }}
            onClick={onSelect ? state => selectFromIndex(state.activeTooltipIndex) : undefined}>
            {report && <defs>
              <linearGradient id={report.fillId} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="var(--sds-accent)" stopOpacity={0.25} />
                <stop offset="100%" stopColor="var(--sds-accent)" stopOpacity={0.025} />
              </linearGradient>
            </defs>}
            <CartesianGrid stroke="var(--sds-border-subtle)" strokeDasharray={report ? '3 5' : undefined} vertical={false} />
            <XAxis dataKey="label" tick={tick} interval={report ? 'preserveStartEnd' : chartTickInterval(data.length, 3)}
              minTickGap={report ? 24 : 36} tickMargin={10} height={report ? 30 : 50}
              padding={report ? { left: 25, right: 25 } : undefined}
              tickLine={!report} axisLine={report ? { stroke: 'var(--sds-border-subtle)' } : undefined} />
            <YAxis orientation={valueAxisSide} tickFormatter={report ? compactAxisValue : faNumber}
              tick={{ ...tick, textAnchor: alignValueLabelsToRightEdge ? 'end' : valueAxisSide === 'left' ? 'start' : undefined }}
              tickSize={alignValueLabelsToRightEdge ? 0 : undefined}
              tickMargin={alignValueLabelsToRightEdge ? valueAxisWidth : 8}
              width={valueAxisWidth} tickCount={5} tickLine={!report} axisLine={!report} />
            {report && hasNegativeValues && <ReferenceLine y={0} stroke="var(--sds-border-strong)" />}
            <Tooltip contentStyle={tooltipStyle} labelStyle={{ textAlign: 'right', fontWeight: 800 }}
              content={report ? props => props.active && props.payload.length > 0 && (
                <div data-erp-dropdown-material="glass" className="relative rounded-[var(--sds-radius-control)] border">
                  <ErpDropdownOptics />
                  <DefaultTooltipContent {...props} contentStyle={glassTooltipContentStyle} />
                </div>
              ) : undefined}
              cursor={{ stroke: 'var(--sds-border-strong)', strokeDasharray: '4 4' }}
              isAnimationActive={false}
              formatter={(value, name) => [report ? report.formatValue(Number(value)) : faNumber(value), name]}
              itemSorter={entry => series.findIndex(item => item.key === entry.dataKey)} />
            {report && <Area type="linear" dataKey="net" baseValue={0} fill={`url(#${report.fillId})`}
              stroke="none" legendType="none" tooltipType="none" activeDot={false} isAnimationActive={false} />}
            {series.map((item, index) => (
              <Line key={item.key} type={report ? 'linear' : 'monotone'} dataKey={item.key} name={item.label}
                stroke={item.color} strokeWidth={index === 0 ? 3 : 2}
                strokeDasharray={'dashed' in item ? '7 5' : undefined}
                dot={(report ? data.length <= 8 : index < 2) ? trendDot(index === 0 ? 3 : 2) : false}
                activeDot={trendDot(index === 0 ? 5 : 4, true)}
                isAnimationActive={!report} />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

type BarTone = 'accent' | 'warning' | 'danger' | 'text-muted';

export function RtlHorizontalBarChart<T extends { value?: unknown }>({ data, formatValue = faNumber, getTone, onSelect, label }: {
  data: T[];
  formatValue?: (value: number) => string;
  getTone?: (row: T) => BarTone;
  onSelect?: (row: T) => void;
  label: string;
}) {
  if (!data.length) return <ErpInlineState kind="empty" title="داده‌ای برای نمایش در این بازه وجود ندارد." />;
  const rows = data.map(row => {
    const rawValue = Number(row.value ?? 0);
    return { row, value: Number.isFinite(rawValue) ? rawValue : 0 };
  });
  const min = rows.reduce((lowest, { value }) => Math.min(lowest, value), 0);
  const max = rows.reduce((highest, { value }) => Math.max(highest, value), 0);
  const range = max - min || 1;
  const zero = -min / range * 100;

  return <ul className="sds-report-chart space-y-1" aria-label={label}>
    {rows.map(({ row, value }, index) => {
      const rowLabel = resolveChartLabel(row);
      const content = <>
        <span className="sds-report-chart-row-label">{rowLabel}</span>
        <bdi className="sds-report-chart-row-value">{formatValue(value)}</bdi>
        <span className="sds-report-chart-track" aria-hidden="true">
          {min < 0 && <span className="sds-report-chart-zero" style={{ insetInlineStart: `${zero}%` }} />}
          <span className="sds-report-chart-fill" style={{
            insetInlineStart: `${(Math.min(0, value) - min) / range * 100}%`,
            inlineSize: `${Math.abs(value) / range * 100}%`,
            backgroundColor: `var(--sds-${getTone?.(row) ?? (value < 0 ? 'danger' : 'accent')})`,
          }} />
        </span>
      </>;
      return <li key={`${rowLabel}-${index}`}>
        {onSelect ? <ErpPressable className="sds-report-chart-row" onClick={() => onSelect(row)}>
          {content}
        </ErpPressable> : <div className="sds-report-chart-row">{content}</div>}
      </li>;
    })}
  </ul>;
}
