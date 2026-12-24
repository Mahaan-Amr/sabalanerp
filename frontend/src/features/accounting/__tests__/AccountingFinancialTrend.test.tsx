import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FinancialTrendChart, FinancialTrendPlot } from '@/components/reporting/FinancialTrendChart';
import { YAxis } from 'recharts';
import { AccountingFinancialTrend, AccountingFinancialTrendView, FinancialTrendReport } from '../AccountingFinancialTrend';
import { ErpSegmentedControl } from '@/components/erp';
import type { FinancialTrendState } from '../accountingFinancialTrendState';

test('dashboard chart does not render the Partner account table', () => {
  const html = renderToStaticMarkup(<AccountingFinancialTrend range="1m" onRangeChange={() => undefined} onRetry={() => undefined}
    state={{ status: 'available', data: { range: '1m', currency: 'RIAL', hasLegacyFallback: false, points: [],
      partnerSeries: [{ currency: 'IRT', points: [{ periodKey: '1405-06-12', label: '۱۲', startsAt: '2026-09-02T20:30:00.000Z',
        endsAt: '2026-09-03T12:00:00.000Z', invoiced: '9007199254740993.01', received: '1', outstanding: '9007199254740992.01' }] }] } }} />);
  assert.doesNotMatch(html, /حساب همکاران/);
  assert.doesNotMatch(html, /۹٬۰۰۷٬۱۹۹٬۲۵۴٬۷۴۰٬۹۹۳٫۰۱ تومان/);
});

const point = (periodKey: string, marker: boolean) => ({
  periodKey,
  monthKey: '1405-05',
  label: periodKey.slice(-2),
  marker,
  startsAt: '2026-08-01T00:00:00.000Z',
  endsAt: '2026-08-02T00:00:00.000Z',
  invoicedRial: 10_000_000,
  receivedRial: 4_000_000,
  outstandingRial: 6_000_000,
  confidence: 'authoritative' as const,
  destinations: {
    invoiced: `/invoices?date=${periodKey}`,
    received: `/payments?date=${periodKey}`,
    outstanding: `/receivables?date=${periodKey}`,
  },
});

test('trend presentation exposes range switching, Toman values, and every point drilldown', () => {
  const state: FinancialTrendState = {
    status: 'available',
    data: {
      range: '1m',
      currency: 'RIAL',
      hasLegacyFallback: false,
      points: [point('1405-05-01', true), point('1405-05-02', false)],
    },
  };
  const html = renderToStaticMarkup(
    <AccountingFinancialTrend range="1m" state={state} onRangeChange={() => undefined} onRetry={() => undefined} />,
  );
  assert.match(html, /role="group"/);
  assert.match(html, /تومان/);
  assert.match(html, /مشاهده گزارش کامل/);
  assert.doesNotMatch(html, /جزئیات و پیگیری مبالغ/);
  const report = renderToStaticMarkup(<FinancialTrendReport points={state.data!.points} />);
  for (const row of state.data!.points) {
    for (const href of Object.values(row.destinations)) assert.ok(report.includes(`href="${href}"`));
  }
  assert.match(report, /۱٬۰۰۰٬۰۰۰/);
});

test('a visible chart is labeled as prior evidence while the dashboard checks for changes', () => {
  const html = renderToStaticMarkup(<AccountingFinancialTrend range="1m" checking
    state={{ status: 'available', data: { range: '1m', currency: 'RIAL', hasLegacyFallback: false,
      points: [point('1405-05-01', true)] } }}
    onRangeChange={() => undefined} onRetry={() => undefined} />);
  assert.match(html, /نمایش قبلی روند مالی است؛ تغییرات در حال بررسی است/);
  assert.match(html, /مشاهده گزارش کامل/);
});

test('range control forwards the selected production range', () => {
  let selected = '';
  const state: FinancialTrendState = { status: 'loading', data: null };
  const tree = AccountingFinancialTrendView({
    report: null, onReportChange: () => undefined,
    range: '1m',
    state,
    onRangeChange: (range) => { selected = range; },
    onRetry: () => undefined,
  }) as React.ReactElement;
  const visit = (node: React.ReactNode): React.ReactElement | null => {
    if (!React.isValidElement(node)) return null;
    if (node.type === ErpSegmentedControl) return node;
    for (const child of React.Children.toArray((node.props as { children?: React.ReactNode }).children)) {
      const match = visit(child);
      if (match) return match;
    }
    return null;
  };
  const control = visit(tree);
  assert.ok(control);
  (control.props as { onChange: (range: '3m') => void }).onChange('3m');
  assert.equal(selected, '3m');
});

test('daily trend lets the value axis size itself to full compact Persian labels', () => {
  const state: FinancialTrendState = {
    status: 'available',
    data: {
      range: '1m',
      currency: 'RIAL',
      hasLegacyFallback: false,
      points: [point('1405-05-01', true)],
    },
  };
  let selected: unknown;
  const tree = AccountingFinancialTrendView({
    report: null, onReportChange: report => { selected = report; },
    range: '1m',
    state,
    onRangeChange: () => undefined,
    onRetry: () => undefined,
  }) as React.ReactElement;
  const visit = (node: React.ReactNode): React.ReactElement | null => {
    if (!React.isValidElement(node)) return null;
    if (node.type === FinancialTrendChart) {
      const plot = node.props as Parameters<typeof FinancialTrendPlot>[0];
      plot.onSelect?.(plot.points[0]);
      return visit(FinancialTrendPlot({ ...plot, gradientId: 'test-trend' }));
    }
    if (node.type === YAxis) return node;
    for (const child of React.Children.toArray((node.props as { children?: React.ReactNode }).children)) {
      const match = visit(child);
      if (match) return match;
    }
    return null;
  };

  const axis = visit(tree);
  assert.deepEqual(selected, { periodKey: '1405-05-01' });
  assert.ok(axis);
  assert.equal((axis.props as { width?: number | 'auto' }).width, 'auto');
});
