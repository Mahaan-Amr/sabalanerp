import { expect, test, type Route } from '@playwright/test';
import { assertNoHorizontalOverflow, loginAsAdmin, setTheme, setViewportAndZoom } from './support/design-system';

const reply = (route: Route, data: unknown) => route.fulfill({ json: { success: true, data } });
const metadata = {
  generatedAtLabel: 'زمان آزمون',
  period: { from: '2026-03-19T20:30:00.000Z', to: '2026-03-20T20:29:59.999Z' },
  scope: { label: 'دامنهٔ مجاز آزمون' },
  permissions: { canCompany: false, canManage: false, canSelectSeller: false, canViewSellerComparisons: false },
};
const overview = (label: string) => ({
  ...metadata,
  generatedAtLabel: label,
  period: { ...metadata.period, label, previousLabel: 'بازهٔ قبل آزمون' },
  cards: { grossRealized: 200, adjustments: -25, netRealized: 175, previousNetRealized: 140, growthPercent: 25, pipelineValue: 50, pipelineCount: 1 },
  trend: [],
  statusDistribution: [],
});

test('sales report applies and stores only the newest filters when responses arrive out of order', async ({ page }) => {
  await loginAsAdmin(page);
  const account = await (await page.request.get('/api/auth/me')).json();
  let releaseOlder: (() => void) | undefined;
  const reads: string[] = [];
  await page.route('**/api/sales/reports/summary?*', async (route) => {
    const request = new URL(route.request().url()).searchParams;
    const period = request.get('period')!;
    reads.push(period);
    expect(request.get('section')).toBe('overview');
    if (period === 'week') {
      await new Promise<void>((resolve) => { releaseOlder = resolve; });
      await reply(route, overview('نتیجهٔ قدیمی')).catch(() => undefined);
    } else {
      const report = overview(period === 'today' ? 'نتیجهٔ امروز' : 'نتیجهٔ فیلتر آخر');
      if (period === 'yesterday') {
        report.cards.previousNetRealized = 0;
        report.cards.growthPercent = 100;
      }
      await reply(route, report);
    }
  });
  const detailReads: string[] = [];
  await page.route('**/api/sales/reports/details?*', async (route) => {
    detailReads.push(route.request().url());
    await reply(route, { rows: [], page: 1, pageSize: 25, total: 0, totalPages: 1 });
  });
  await page.goto('/dashboard/sales/reports?period=today');
  const reportHeader = page.locator('section.sds-glass-workflow[aria-labelledby] > header');
  await expect(reportHeader).toContainText('نتیجهٔ امروز');
  await expect(page.getByRole('heading', { name: 'خلاصه عملکرد فروش', exact: true })).toBeVisible();
  await expect(page.getByText('۱۷۵ تومان', { exact: true })).toHaveCSS('font-size', '16px');
  await expect(page.getByText('فروش قطعی بازهٔ قبل', { exact: true })).toBeVisible();
  await expect(page.getByText('۲۵٪', { exact: true })).toBeVisible();
  expect(reads).toEqual(['today']);
  expect(detailReads).toEqual([]);
  const filter = page.getByRole('combobox', { name: 'بازه', exact: true });
  await filter.click();
  await expect(page.getByRole('listbox')).toHaveAttribute('data-erp-dropdown-material', 'glass');
  await page.getByRole('option', { name: '۷ روز اخیر', exact: true }).click();
  await expect.poll(() => Boolean(releaseOlder)).toBe(true);
  await filter.click();
  await page.getByRole('option', { name: 'دیروز', exact: true }).click();
  await expect(reportHeader).toContainText('نتیجهٔ فیلتر آخر');
  await expect(page.getByText('اختلاف مبلغ با بازهٔ قبل', { exact: true })).toBeVisible();
  await expect(page.getByText('۱۰۰٪', { exact: true })).toHaveCount(0);
  releaseOlder!();
  await expect(page.getByText(/نتیجهٔ قدیمی/)).toHaveCount(0);
  await expect.poll(() => page.evaluate((actorId) => JSON.parse(localStorage.getItem(`sabalan-report-filters-sales:${actorId}`) || '{}').range, account.data.id))
    .toBe('yesterday');
  await page.goto('/dashboard/sales/reports');
  await expect(filter).toContainText('دیروز');
  expect(detailReads).toEqual([]);
});

test('selecting a Persian month on the sales chart opens the corresponding detail page', async ({ page }) => {
  await loginAsAdmin(page);
  await page.clock.setFixedTime(new Date('2026-03-20T20:29:59Z'));
  const period = { from: '2025-03-20T20:30:00.000Z', to: '2026-03-21T20:29:59.999Z' };
  await page.route('**/api/sales/reports/summary?*', route => reply(route, {
    ...overview('آزمون نوروز'), period,
    trend: [
      { key: '1405-01', label: 'فروردین', net: 100, pipeline: 0, adjustments: 0 },
      { key: '1404-12', label: 'اسفند', net: 50, pipeline: 0, adjustments: 0 },
    ],
  }));
  const keys: string[] = [];
  await page.route('**/api/sales/reports/details?*', route => {
    const params = new URL(route.request().url()).searchParams;
    expect([params.get('kind'), params.get('from'), params.get('to')]).toEqual(['trend', period.from, period.to]);
    keys.push(params.get('key')!);
    return reply(route, { rows: [], total: 0, page: 1, totalPages: 1, pageSize: 25 });
  });
  await page.goto('/dashboard/sales/reports?period=last12');
  const chart = page.getByRole('img', { name: /روند زمانی/ });
  await expect(chart).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-03-20T20:30:01Z'));
  for (const [key, label] of [['1405-01', 'فروردین'], ['1404-12', 'اسفند']]) {
    const point = chart.locator(`[data-trend-key="${key}"]`).first();
    await point.click();
    const dialog = page.getByRole('dialog', { name: new RegExp(label) });
    await expect(dialog).toBeVisible();
    await expect.poll(() => keys.at(-1)).toBe(key);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
});

test('customer drilldown opens the authorized result in bounded pages and closes by keyboard', async ({ page }) => {
  await loginAsAdmin(page);
  await setViewportAndZoom(page, { width: 390, height: 844 });
  const pages: string[] = [];
  await page.route('**/api/sales/reports/summary?*', async (route) => {
    const section = new URL(route.request().url()).searchParams.get('section');
    if (section === 'overview') return reply(route, overview('گزارش آزمون'));
    expect(section).toBe('customers');
    await reply(route, {
      ...metadata,
      period: { label: 'بازهٔ آزمون', previousLabel: 'بازهٔ قبل آزمون' },
      customers: [{ id: 'customer-qa', name: 'مشتری آزمون', value: 250, contracts: 27 }],
    });
  });
  await page.route('**/api/sales/reports/details?*', async (route) => {
    const request = new URL(route.request().url()).searchParams;
    expect(request.get('kind')).toBe('customer');
    expect(request.get('key')).toBe('customer-qa');
    expect(request.get('pageSize')).toBe('25');
    const pageNumber = request.get('page')!;
    pages.push(pageNumber);
    await reply(route, {
      rows: [{ id: `contract-${pageNumber}`, contractNumber: `QA-PAGE-${pageNumber}`, customer: 'مشتری آزمون',
        statusLabel: 'قطعی', amount: 250, responsibleSeller: 'فروشنده آزمون', canOpenSource: true }],
      page: Number(pageNumber), pageSize: 25, total: 27, totalPages: 2,
    });
  });
  await page.goto('/dashboard/sales/reports?period=today');
  const sections = page.getByRole('navigation', { name: 'بخش‌های گزارش' });
  const mobileSectionPicker = sections.getByRole('combobox', { name: 'بخش گزارش' });
  await expect(mobileSectionPicker).toContainText('نمای کلی');
  await expect(sections.getByRole('button', { name: 'مشتریان و پروژه‌ها' })).toHaveCount(0);
  await mobileSectionPicker.click();
  await expect(page.getByRole('listbox')).toHaveAttribute('data-erp-dropdown-material', 'glass');
  await page.getByRole('option', { name: 'مشتریان و پروژه‌ها' }).click();
  await expect(page).toHaveURL(/[?&]view=customers/);
  await assertNoHorizontalOverflow(page);
  const customer = page.getByRole('list', { name: 'فروش قطعی بر اساس مشتری' })
    .getByRole('button', { name: /مشتری آزمون/ });
  await expect(customer).toBeVisible();
  expect(pages).toEqual([]);
  await customer.click();
  const drilldown = page.getByRole('dialog', { name: 'مشتری: مشتری آزمون' });
  await expect(drilldown.getByRole('link', { name: 'QA-PAGE-1' })).toBeVisible();
  await drilldown.getByRole('button', { name: 'بعدی', exact: true }).click();
  await expect(drilldown.getByRole('link', { name: 'QA-PAGE-2' })).toBeVisible();
  await expect(drilldown.getByRole('link', { name: 'QA-PAGE-1' })).toHaveCount(0);
  expect(pages).toEqual(['1', '2']);
  await page.keyboard.press('Escape');
  await expect(drilldown).toHaveCount(0);
  await expect(customer).toBeFocused();
});

test('sales charts preserve RTL dates, signed amounts and drilldown selection on desktop and mobile', async ({ page }) => {
  await loginAsAdmin(page);
  const newest = { key: '2026-12-08', label: '۱۴۰۵/۰۹/۱۷', net: 158_500_000, pipeline: 19_000_000, adjustments: -1_000_000 };
  const oldest = { key: '2026-12-07', label: '۱۴۰۵/۰۹/۱۶', net: 24_000_000, pipeline: 35_000_000, adjustments: 0 };
  await page.route('**/api/sales/reports/summary?*', route => reply(route, {
    ...overview('آزمون نمودار'),
    trend: [newest, oldest],
    statusDistribution: [
      { status: 'SIGNED', commercialFlowVersion: 1, label: 'امضاشده', count: 8, value: 158_500_000, bucket: 'realized' },
      { status: 'CANCELLED', commercialFlowVersion: 1, label: 'لغوشده', count: 1, value: 10_000_000, bucket: 'lost' },
    ],
  }));
  const selections: Array<[string | null, string | null, string | null]> = [];
  await page.route('**/api/sales/reports/details?*', route => {
    const query = new URL(route.request().url()).searchParams;
    selections.push([query.get('kind'), query.get('key'), query.get('commercialFlowVersion')]);
    return reply(route, { rows: [], page: 1, pageSize: 25, total: 0, totalPages: 1 });
  });
  await setViewportAndZoom(page, { width: 1440, height: 900 });
  await page.goto('/dashboard/sales/reports?period=week');
  await setTheme(page, 'dark');
  const plot = page.locator('.sds-report-chart-plot');
  await plot.scrollIntoViewIfNeeded();
  const amountAxis = plot.locator('.recharts-yAxis-tick-labels');
  await expect(amountAxis.getByText(/[۰-۹]\s*م$/).first()).toBeVisible();
  await expect(amountAxis.getByText(/میلیون/)).toHaveCount(0);
  const newerTick = plot.getByText(newest.label, { exact: true });
  const olderTick = plot.getByText(oldest.label, { exact: true });
  await expect(newerTick).toBeVisible();
  await expect(olderTick).toBeVisible();
  expect((await newerTick.boundingBox())!.x).toBeLessThan((await olderTick.boundingBox())!.x);
  const newestDot = plot.locator('.recharts-line-dots').first().locator('.recharts-line-dot').first();
  const dot = (await newestDot.boundingBox())!;
  const point = { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 };
  await page.mouse.move(point.x, point.y);
  const tooltip = plot.locator('.recharts-tooltip-wrapper [data-erp-dropdown-material="glass"]');
  await expect(tooltip).toHaveCSS('backdrop-filter', /blur\(/);
  const tooltipText = tooltip.locator('.recharts-default-tooltip');
  await expect(tooltipText).toHaveCSS('filter', 'none');
  await expect(tooltipText).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(tooltipText).toContainText(/[-−]\s*۱[٬,]۰۰۰[٬,]۰۰۰ تومان/);
  await page.mouse.click(point.x, point.y);
  await expect(page.getByRole('dialog', { name: `جزئیات ${newest.label}` })).toBeVisible();
  await expect.poll(() => selections.at(-1)).toEqual(['trend', newest.key, null]);
  await page.keyboard.press('Escape');

  await setViewportAndZoom(page, { width: 390, height: 844 });
  await setTheme(page, 'light');
  await assertNoHorizontalOverflow(page);
  await page.getByRole('combobox', { name: 'جزئیات بازهٔ نمودار' }).click();
  await page.getByRole('option', { name: oldest.label, exact: true }).click();
  await expect(page.getByRole('dialog', { name: `جزئیات ${oldest.label}` })).toBeVisible();
  await expect.poll(() => selections.at(-1)).toEqual(['trend', oldest.key, null]);
  await page.keyboard.press('Escape');
  const statuses = page.getByRole('list', { name: 'مبلغ قراردادها بر اساس وضعیت' });
  const cancelled = statuses.getByRole('button', { name: /لغوشده/ });
  await expect(cancelled).toContainText('تومان');
  await cancelled.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect.poll(() => selections.at(-1)).toEqual(['status', 'CANCELLED', '1']);
  expect(selections).toEqual([
    ['trend', newest.key, null], ['trend', oldest.key, null], ['status', 'CANCELLED', '1'],
  ]);
});

test('an older preset save cannot clear input after a newer save completes', async ({ page }) => {
  await loginAsAdmin(page);
  await page.route('**/api/sales/reports/summary?*', (route) => reply(route, metadata));
  let releaseOlder: (() => void) | undefined;
  const stored: object[] = [];
  await page.route('**/api/sales/reports/presets', async (route) => {
    if (route.request().method() === 'GET') return reply(route, stored);
    const saved = route.request().postDataJSON();
    if (saved.name === 'تنظیم یک') await new Promise<void>((resolve) => { releaseOlder = resolve; });
    const record = { ...saved, id: saved.name };
    stored.push(record);
    await reply(route, record);
  });
  await page.goto('/dashboard/sales/reports?view=export&period=today');
  const name = page.getByPlaceholder('نام پیش‌تنظیم');
  const save = page.getByRole('button', { name: 'ذخیره پیش‌تنظیم', exact: true });
  for (const [label, option] of [['جهت', 'عمودی'], ['اندازه', 'A3']]) {
    await page.getByRole('combobox', { name: label, exact: true }).click();
    const options = page.getByRole('listbox', { name: label, exact: true });
    await expect(options).toHaveCSS('backdrop-filter', /blur\(/);
    await options.getByRole('option', { name: option, exact: true }).click();
  }
  await name.fill('تنظیم یک');
  await save.click();
  await expect.poll(() => Boolean(releaseOlder)).toBe(true);
  await name.fill('تنظیم دو');
  await save.click();
  await expect(name).toHaveValue('');
  await name.fill('تنظیم یک');
  releaseOlder!();
  await page.getByRole('combobox', { name: 'انتخاب پیش‌تنظیم', exact: true }).click();
  const choices = page.getByRole('listbox', { name: 'انتخاب پیش‌تنظیم', exact: true });
  await expect(choices).toHaveCSS('backdrop-filter', /blur\(/);
  await expect(choices.getByRole('option', { name: /تنظیم یک/ })).toHaveCount(1);
  await expect(name).toHaveValue('تنظیم یک');
});

test('Excel download shows preparation, reports a busy exporter, and downloads on retry', async ({ page }) => {
  await loginAsAdmin(page);
  await page.route('**/api/sales/reports/summary?*', (route) => reply(route, metadata));
  await page.route('**/api/sales/reports/presets', (route) => reply(route, []));
  let releaseBusy: (() => void) | undefined;
  let attempts = 0;
  await page.route('**/api/sales/reports/export.xlsx', async (route) => {
    expect(route.request().postDataJSON().filters).toEqual({ period: 'today', ...metadata.period });
    if (++attempts === 1) {
      await new Promise<void>((resolve) => { releaseBusy = resolve; });
      await route.fulfill({ status: 429, json: { success: false, code: 'SALES_WORKBOOK_BUSY' } });
      return;
    }
    await route.fulfill({
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      body: 'Workbook download fixture',
    });
  });
  await page.goto('/dashboard/sales/reports?view=export&period=today');
  const excel = page.getByRole('button', { name: 'Excel', exact: true });
  await excel.click();
  await expect(excel).toBeDisabled();
  await expect(page.getByRole('status').filter({ hasText: 'در حال آماده‌سازی خروجی' })).toBeVisible();
  await expect.poll(() => Boolean(releaseBusy)).toBe(true);
  releaseBusy!();
  await expect(page.getByRole('alert').filter({ hasText: 'خروجی دیگری در حال آماده‌سازی است' })).toBeVisible();
  await expect(excel).toBeEnabled();
  const downloaded = page.waitForEvent('download');
  await excel.click();
  expect((await downloaded).suggestedFilename()).toBe('sales-report.xlsx');
  await expect(page.getByRole('status').filter({ hasText: 'دانلود فایل شروع شد' })).toBeVisible();
  expect(attempts).toBe(2);
});
