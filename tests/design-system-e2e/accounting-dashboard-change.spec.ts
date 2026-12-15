import { expect, test, type Page } from '@playwright/test';
import type { AccountingDeadlines } from '../../frontend/src/features/accounting/AccountingDeadlinesPanel';
import type { FinancialTrendData } from '../../frontend/src/features/accounting/accountingFinancialTrendState';

async function login(page: Page) {
  await page.goto('/login');
  await page.locator('input[name="identifier"]').fill(process.env.DESIGN_SYSTEM_E2E_ADMIN_USERNAME || 'admin');
  await page.locator('input[name="password"]').fill(process.env.DESIGN_SYSTEM_E2E_ADMIN_PASSWORD || 'admin123');
  await page.locator('form').getByRole('button', { name: 'ورود' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 });
}

const returnToVisibleTab = (page: Page) => page.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
});

test('Accounting dashboard keeps its position and only refreshes changed sections on tab return', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await login(page);
  let fullReads = 0;
  let checks = 0;
  let workspaceReads = 0;
  let trendReads = 0;
  let changed = false;
  let revoked = false;
  let failTrend = false;
  let interruptNextDashboardRead = false;
  const counts = { all: 0, receivable: 0, check: 0 };
  const deadlines: AccountingDeadlines = {
    selection: { due: '', deadlineType: 'all' },
    typeCounts: counts,
    bucketCounts: { overdue: counts, next7: counts, days8to30: counts, later30: counts },
    items: [],
    total: 0,
  };
  const trend: FinancialTrendData = {
    range: '6m',
    currency: 'RIAL',
    hasLegacyFallback: false,
    points: [{
      periodKey: '1405-09', monthKey: '1405-09', label: 'آذر', marker: true,
      startsAt: '2026-11-22T00:00:00.000Z', endsAt: '2026-12-13T00:00:00.000Z',
      invoicedRial: 10_000_000, receivedRial: 4_000_000, outstandingRial: 6_000_000,
      confidence: 'authoritative',
      destinations: {
        invoiced: '/dashboard/accounting/invoice-candidates',
        received: '/dashboard/accounting/payments',
        outstanding: '/dashboard/accounting/receivables',
      },
    }],
  };
  const initialDashboard = {
    workspace: { deadlines, queues: { contracts: [] }, commandCenter: { reviewableContracts: { count: 12 } } },
    revisions: { access: 'initial-access', workspace: 'initial-workspace', trend: 'initial-trend' },
    trend,
  };
  await page.route('**/api/accounting/dashboard?**', async route => {
    fullReads += 1;
    if (interruptNextDashboardRead) {
      interruptNextDashboardRead = false;
      return route.fulfill({ status: 500, contentType: 'text/plain', body: 'Internal Server Error' });
    }
    await route.fulfill({ json: { success: true, data: initialDashboard } });
  });
  await page.route('**/api/accounting/dashboard/change?**', async route => {
    checks += 1;
    if (revoked) return route.fulfill({ status: 403, contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'دسترسی پایان یافت' }) });
    const revisions = initialDashboard.revisions;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      success: true, data: { accessChanged: false, workspaceChanged: changed, trendChanged: changed,
        revisions: changed ? { access: revisions.access, workspace: 'changed-workspace', trend: 'changed-trend' } : revisions },
    }) });
  });
  await page.route('**/api/accounting/dashboard/workspace?**', async route => {
    workspaceReads += 1;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      success: true, data: { workspace: {
        ...initialDashboard.workspace,
        commandCenter: { ...initialDashboard.workspace.commandCenter, reviewableContracts: { count: 91 } },
      }, revisions: { access: initialDashboard.revisions.access,
        workspace: 'changed-workspace', trend: 'changed-trend' } },
    }) });
  });
  await page.route('**/api/accounting/financial-trend?**', async route => {
    trendReads += 1;
    if (failTrend) return route.fulfill({ status: 500, contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'روند مالی موقتاً در دسترس نیست.' }) });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      success: true, data: initialDashboard.trend,
    }) });
  });

  const initialDashboardResponse = page.waitForResponse(response =>
    response.url().includes('/api/accounting/dashboard?'));
  await page.goto('/dashboard/accounting');
  expect((await initialDashboardResponse).status()).toBe(200);
  await expect(page.getByLabel('در حال بارگذاری داشبورد حسابداری')).toHaveCount(0);
  await expect(page.getByText('قراردادهای قابل بررسی').first()).toBeVisible();
  await page.waitForTimeout(250);
  // The local Next development server mounts effects twice under React Strict Mode.
  const initialFullReads = fullReads;
  expect(initialFullReads).toBeGreaterThanOrEqual(1);
  expect(initialFullReads).toBeLessThanOrEqual(2);
  checks = 0;
  await page.evaluate(() => window.scrollTo(0, 280));
  const scrollBefore = await page.evaluate(() => window.scrollY);
  expect(scrollBefore).toBeGreaterThan(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(y => window.scrollTo(0, y), scrollBefore);
  expect(fullReads).toBe(initialFullReads);

  await returnToVisibleTab(page);
  await expect.poll(() => checks).toBe(1);
  expect(fullReads).toBe(initialFullReads);
  expect(workspaceReads).toBe(0);
  expect(trendReads).toBe(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);

  changed = true;
  failTrend = true;
  await returnToVisibleTab(page);
  await expect.poll(() => workspaceReads).toBe(1);
  await expect.poll(() => trendReads).toBe(1);
  await expect(page.getByText('۹۱').first()).toBeVisible();
  const chart = page.locator('section[aria-labelledby="accounting-financial-trend-title"]');
  await expect(chart.getByText(/آخرین نمایش موفق نشان داده می‌شود|روند مالی در دسترس نیست/)).toBeVisible();
  expect(fullReads).toBe(initialFullReads);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
  await expect(page.getByLabel('در حال بارگذاری داشبورد حسابداری')).toHaveCount(0);

  failTrend = false;
  await chart.getByRole('button', { name: 'تلاش دوباره' }).click();
  await expect.poll(() => trendReads).toBe(2);
  interruptNextDashboardRead = true;
  const explicitRefreshResponse = page.waitForResponse(response =>
    response.url().includes('/api/accounting/dashboard?') && response.ok(), { timeout: 10_000 });
  await page.getByRole('button', { name: 'به‌روزرسانی', exact: true }).click();
  expect((await explicitRefreshResponse).status()).toBe(200);
  await expect.poll(() => fullReads).toBe(initialFullReads + 2);
  await expect(page.getByText('در حال به‌روزرسانی داده‌های حسابداری…')).toHaveCount(0);

  revoked = true;
  await returnToVisibleTab(page);
  await expect(page.getByText('دسترسی شما به داشبورد حسابداری پایان یافته است.')).toBeVisible();
  await expect(page.getByText('۹۱')).toHaveCount(0);
});
