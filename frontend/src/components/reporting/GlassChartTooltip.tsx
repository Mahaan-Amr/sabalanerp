'use client';
import { DefaultTooltipContent, type TooltipContentProps } from 'recharts';
import { ErpDropdownOptics } from '@/components/erp';

export function renderGlassChartTooltip(props: TooltipContentProps<number | string | ReadonlyArray<number | string>, string | number>) {
  if (!props.active || !props.payload.length) return null;
  return <div dir="rtl" data-erp-dropdown-material="glass" className="relative rounded-[var(--sds-radius-control)] border">
    <ErpDropdownOptics />
    <DefaultTooltipContent {...props} contentStyle={{
      textAlign: 'right', background: 'transparent', border: 0, color: 'var(--sds-text-primary)',
    }} />
  </div>;
}
