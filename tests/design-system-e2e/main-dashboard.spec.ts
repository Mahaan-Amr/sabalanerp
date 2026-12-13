import { chromium, devices, expect, test, webkit, type Page } from '@playwright/test';
import { assertNoHorizontalOverflow, setTheme, setViewportAndZoom } from './support/design-system';

const stats = {
  contracts: { total: 14, signed: 5, pending: 2, draft: 1, approved: 2, printed: 1, expired: 1, cancelled: 2 },
  customers: { total: 18 },
  realizedSales: { total: 987654321098765, average: null, successRate: null },
  recentContracts: [{
    id: 'example', contractNumber: '۱۰۰۱', titlePersian: 'قرارداد نمونه', createdAt: '2026-10-10',
    customer: { companyName: 'شرکت نمونه' }, totalAmount: 450000, status: 'SIGNED', commercialFlowVersion: 1,
  }, {
    id: 'partner-example', contractNumber: '۱۰۰۲', titlePersian: 'نمونه همکار', createdAt: '2026-10-11',
    customer: { firstName: 'فروشنده', lastName: 'نمونه' }, totalAmount: null, status: 'DRAFT',
    commercialFlowVersion: 2, partnerCommercialStatus: 'FINAL',
  }],
};

async function prepare(page: Page) {
  await page.route('**/api/workspace-permissions/user-workspaces', route => route.fulfill({
    json: { success: true, data: ['sales', 'crm', 'accounting', 'purchasing', 'security', 'inventory', 'bi', 'hr', 'logistics'].map(workspace => ({ workspace, permission: workspace === 'sales' ? 'admin' : 'view' })) },
  }));
  await page.route('**/api/dashboard/stats', route => route.fulfill({ json: { success: true, data: stats } }));
  const login = await page.request.post('/api/auth/login', { data: {
    identifier: process.env.DESIGN_SYSTEM_E2E_ADMIN_USERNAME || 'admin',
    password: process.env.DESIGN_SYSTEM_E2E_ADMIN_PASSWORD || 'admin123',
  } });
  await expect(login).toBeOK();
  await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('region', { name: 'شاخص‌های کلیدی' })).toBeVisible({ timeout: 60_000 });
}

test('management landing handles initial and refresh failures and preserves its last result', async ({ page }) => {
  await prepare(page);
  const recent = page.getByRole('region', { name: 'قراردادهای اخیر' });
  await expect(recent.getByRole('link', { name: 'قرارداد نمونه' })).toHaveAttribute('href', '/dashboard/sales/contracts/example');
  const current = recent.getByRole('row').filter({ hasText: 'قرارداد نمونه' });
  await expect(current.getByText('قطعی', { exact: true })).toBeVisible();
  const partner = recent.getByRole('row').filter({ hasText: 'نمونه همکار' });
  await expect(partner.getByRole('link')).toHaveAttribute('href', '/dashboard/sales/contracts/partner-example');
  await expect(partner.getByText('قطعی', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /لغو یا منقضی/ })).toHaveAttribute('href', '/dashboard/sales/contracts?status=CANCELLED%2CEXPIRED');
  await expect(page.getByRole('region', { name: 'مدیریت سیستم' }).getByRole('link')).toHaveCount(11);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/dashboard/stats', async route => {
    await gate;
    await route.fulfill({ status: 503, json: { error: 'دریافت ناموفق' } });
  });
  await page.getByRole('button', { name: 'به‌روزرسانی', exact: true }).click();
  await expect(page.getByRole('button', { name: 'در حال به‌روزرسانی' })).toBeDisabled();
  release();
  await expect(page.getByText('دریافت ناموفق')).toBeVisible();
  await expect(recent).toBeVisible();
  await page.reload();
  await expect(page.getByText('خطا در دریافت اطلاعات', { exact: true })).toBeVisible();
  await page.route('**/api/dashboard/stats', route => route.fulfill({ json: { success: true, data: { ...stats, recentContracts: [] } } }));
  await page.getByRole('button', { name: 'تلاش دوباره' }).click();
  await expect(page.getByText('هنوز قراردادی ثبت نشده است')).toBeVisible();
});

test('entry routes resolve before management statistics are requested', async ({ page }) => {
  test.setTimeout(480_000);
  await prepare(page);
  const me = await (await page.request.get('/api/auth/me')).json();
  const profile = await (await page.request.get('/api/dashboard/profile')).json();
  let role = 'MANAGER';
  let workspaces = ['sales', 'crm'];
  let allowedPartner = '';
  let requests = 0;
  await page.route('**/api/auth/me', route => route.fulfill({ json: { ...me, data: { ...me.data, role } } }));
  await page.route('**/api/dashboard/profile', route => route.fulfill({ json: { ...profile, data: { ...profile.data, role } } }));
  await page.route('**/api/workspace-permissions/user-workspaces', route => route.fulfill({
    json: { success: true, data: workspaces.map(workspace => ({ workspace, permission: 'view' })) },
  }));
  await page.route('**/api/dashboard/route-availability?*', route => {
    const path = new URL(route.request().url()).searchParams.get('path');
    return route.fulfill({ json: { success: true, data: { allowed: path === '/dashboard' || path === allowedPartner || workspaces.some(w => path === '/dashboard/' + w) } } });
  });
  await page.route('**/api/dashboard/stats', route => {
    requests++;
    return route.fulfill({ json: { success: true, data: stats } });
  });
  const enter = async (last: string) => {
    await page.evaluate(value => localStorage.setItem('sabalan:lastWorkspace', value), last);
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
  };
  await enter('invalid');
  await expect(page.getByRole('region', { name: 'شاخص‌های کلیدی' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('region', { name: 'مدیریت سیستم' })).toHaveCount(0);
  const managementRequests = requests;
  await enter('crm');
  await expect(page).toHaveURL(/\/dashboard\/crm$/, { timeout: 90_000 });
  workspaces = ['sales'];
  await enter('crm');
  await expect(page).toHaveURL(/\/dashboard\/sales$/, { timeout: 90_000 });
  role = 'USER';
  workspaces = ['sales', 'crm'];
  await enter('invalid');
  await expect(page).toHaveURL(/\/dashboard\/sales$/, { timeout: 90_000 });
  workspaces = [];
  allowedPartner = '/dashboard/sales/partner-inquiries';
  await enter('invalid');
  await expect(page).toHaveURL(/\/dashboard\/sales\/partner-inquiries$/, { timeout: 90_000 });
  allowedPartner = '';
  await enter('invalid');
  await expect(page.getByText('اطلاعاتی برای نمایش وجود ندارد')).toBeVisible();
  expect(requests).toBe(managementRequests);
});

for (const mode of ['laptop', 'chromium', 'webkit'] as const) {
  test(`main and sales landing in both themes on ${mode}`, async ({}, info) => {
    test.setTimeout(300_000);
    const browser = mode === 'webkit' ? await webkit.launch({ channel: 'webkit' }) : await chromium.launch({ channel: 'chrome' });
    try {
      const mobile = mode !== 'laptop';
      const page = await browser.newPage({
        ...(mobile ? devices[mode === 'webkit' ? 'iPhone 13' : 'Pixel 7'] : devices['Desktop Chrome']),
        viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 },
        baseURL: String(info.project.use.baseURL), reducedMotion: mobile ? 'no-preference' : 'reduce',
      });
      await prepare(page);
      for (const surface of ['main', 'sales']) {
        if (surface === 'sales') await page.goto('/dashboard/sales');
        const title = surface === 'main' ? 'داشبورد اصلی' : 'داشبورد فروش';
        await expect(page.getByRole('heading', { name: title, exact: true, level: 1 })).toHaveCount(1);
        await setViewportAndZoom(page, mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 });
        if (surface === 'main') await expect(page.locator('.sds-mobile-nav-surface')).toHaveCount(0);
        for (const theme of ['light', 'dark'] as const) {
          await setTheme(page, theme);
          await assertNoHorizontalOverflow(page);
          await page.screenshot({ path: info.outputPath(`${surface}-${theme}.png`) });
          if (surface === 'main') {
            await page.locator('[data-dashboard-main]').screenshot({
              path: info.outputPath(`main-content-${theme}.png`),
              style: '[data-dashboard-sidebar] { visibility: hidden !important; }',
            });
            await page.evaluate(() => window.scrollTo(0, 0));
          }
          if (!mobile) {
            const rail = page.locator('[data-dashboard-sidebar]');
            const toggle = rail.getByRole('button', { name: 'بازکردن منو' });
            await expect(rail).toHaveCSS('width', '80px');
            await toggle.click();
            await expect(rail).toHaveCSS('width', '256px');
            await rail.getByRole('button', { name: 'جمع‌کردن منو', exact: true }).click();
            await expect(rail).toHaveCSS('width', '80px');
            continue;
          }
          await page.evaluate(() => window.scrollTo(0, 120));
          if (surface === 'main') await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(120);
          const open = page.getByRole('button', { name: 'بازکردن منوی اصلی' });
          // The top bar scrolls with the page. Return the trigger to touch range first.
          await page.evaluate(() => window.scrollTo(0, 6));
          await open.scrollIntoViewIfNeeded();
          const y = await page.evaluate(() => window.scrollY);
          await open.tap();
          const drawer = page.getByRole('dialog');
          await expect.poll(async () => Math.round((await drawer.boundingBox())?.width ?? 0)).toBe(390);
          if (surface === 'main') {
            const backdrop = drawer.locator('[data-dashboard-drawer-backdrop]');
            await expect(backdrop).toHaveCSS('backdrop-filter', 'none');
            await expect(backdrop).toHaveCSS('opacity', '1');
            await expect(drawer.locator('.sds-dashboard-sidebar-frame')).toHaveCSS('opacity', '1');
            await page.screenshot({ path: info.outputPath(`main-menu-${theme}.png`) });
          }
          const trigger = drawer.getByRole('button', { name: 'تغییر فضای کاری' });
          await trigger.tap();
          const choices = drawer.getByRole('listbox');
          await expect(choices).toBeVisible();
          if (surface === 'main') {
            await expect(drawer.locator('.sds-dashboard-workspace-choices')).toHaveCSS('opacity', '1');
            await page.screenshot({ path: info.outputPath(`main-picker-${theme}.png`) });
          }
          const search = drawer.getByRole('textbox', { name: 'جستجوی فضای کاری' });
          await search.fill('فروش');
          await expect(choices.getByRole('button')).toHaveCount(1);
          await expect(choices.getByRole('button')).toHaveAttribute('aria-pressed', String(surface === 'sales'));
          await expect(choices.getByText('مدیر')).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(trigger).toBeFocused();
          await page.keyboard.press('Escape');
          await expect(open).toBeFocused();
          await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(y);
          await page.evaluate(() => window.scrollTo(0, 0));
        }
        if (mobile && surface === 'sales') {
          await page.getByRole('button', { name: 'بازکردن منوی اصلی' }).tap();
          const drawer = page.getByRole('dialog');
          await drawer.getByRole('button', { name: 'تغییر فضای کاری' }).tap();
          await drawer.getByRole('listbox').getByRole('button', { name: 'داشبورد اصلی' }).tap();
          await expect(page.getByRole('region', { name: 'شاخص‌های کلیدی' })).toBeVisible({ timeout: 60_000 });
          expect(await page.evaluate(() => localStorage.getItem('sabalan:lastWorkspace'))).toBeNull();
        }
      }
    } finally { await browser.close(); }
  });
}
