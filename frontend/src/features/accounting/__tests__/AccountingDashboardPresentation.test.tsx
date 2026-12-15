import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AccountingDashboardSkeleton,
  AccountingOperationalMetricGrid,
} from '../AccountingDashboardPresentation';

(globalThis as typeof globalThis & { React: typeof React }).React = React;

test('dashboard loading view follows the balance-first landing layout', () => {
  const html = renderToStaticMarkup(<AccountingDashboardSkeleton />);
  const panels = Array.from(html.matchAll(/aria-label="در حال بارگذاری ([^"]+)"/g), match => match[1]);
  assert.deepEqual(panels, ['داشبورد حسابداری', 'روند مالی', 'سررسیدها', 'کارهای امروز']);
});

test('loaded operational metrics keep canonical drilldowns and hide unavailable HR counts', () => {
  const html = renderToStaticMarkup(
    <AccountingOperationalMetricGrid
      commandCenter={{ reviewableContracts: { count: 23 }, openReceivables: { count: 5 } }}
      hrMetrics={{
        status: 'pending',
        actionableCollateralOrContractCases: 91,
        activeCollateralTemplates: 92,
      }}
    />,
  );
  assert.match(html, /\/dashboard\/accounting\/contracts\?view=reviewable/);
  assert.match(html, /\/dashboard\/accounting\/receivables\?view=open/);
  assert.match(html, />۲۳</);
  assert.match(html, />۵</);
  assert.doesNotMatch(html, />۹۱</);
  assert.doesNotMatch(html, />۹۲</);
  assert.match(html, /در حال بررسی دسترسی/);
});

test('authorized HR metrics appear in the shared Accounting metric grid', () => {
  const html = renderToStaticMarkup(
    <AccountingOperationalMetricGrid
      commandCenter={{}}
      hrMetrics={{
        status: 'available',
        actionableCollateralOrContractCases: 7,
        activeCollateralTemplates: 3,
      }}
    />,
  );
  assert.match(html, />۷</);
  assert.match(html, />۳</);
});
