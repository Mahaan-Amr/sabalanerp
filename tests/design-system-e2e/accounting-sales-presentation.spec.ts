import { chromium, devices, expect, test, webkit } from '@playwright/test';
import { setTheme } from './support/design-system';

for (const profile of ['iPhone 13', 'Pixel 7'] as const) {
  test(`Accounting landing, drawer and filters share the Sales material on ${profile}`, async ({ baseURL }) => {
    const browser = profile === 'iPhone 13' ? await webkit.launch({ channel: 'webkit' }) : await chromium.launch({ channel: 'chrome' });
    try {
      const context = await browser.newContext({ ...devices[profile], baseURL, viewport: { width: 390, height: 844 } });
      const login = await context.request.post('/api/auth/login', { data: {
        identifier: process.env.DESIGN_SYSTEM_E2E_ADMIN_USERNAME || 'admin',
        password: process.env.DESIGN_SYSTEM_E2E_ADMIN_PASSWORD || 'admin123',
      } });
      await expect(login).toBeOK();
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      await page.route('**/api/accounting/dashboard?**', async route => {
        const response = await route.fetch();
        const body = await response.json();
        expect(body.success).toBe(true);
        const points = ['مهر', 'آبان', 'آذر'].map((label, index) => ({
          label, periodKey: String(index), monthKey: String(index), marker: true,
          invoicedRial: (index + 1) * 120000, receivedRial: 30000, outstandingRial: 90000,
          confidence: 'authoritative', destinations: {
            invoiced: '/dashboard/accounting/invoice-candidates', received: '/dashboard/accounting/payments',
            outstanding: '/dashboard/accounting/receivables',
          },
        }));
        body.data.trendError = null;
        body.data.trend = { range: '6m', currency: 'RIAL', points };
        await route.fulfill({ response, json: body });
      });
      await page.goto('/dashboard/accounting');
      const nav = page.getByRole('navigation', { name: 'ناوبری حسابداری' });
      await expect(nav.getByRole('link', { name: 'کارهای امروز' })).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('heading', { name: 'کارهای امروز' })).toBeVisible({ timeout: 60000 });
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        for (const width of [694, 390]) {
          await page.setViewportSize({ width, height: 844 });
          const ranges = page.getByRole('group', { name: 'بازه زمانی نمودار روند مالی' }).getByRole('button');
          await expect(ranges).toHaveCount(4);
          const layout = await ranges.evaluateAll(buttons => buttons.map(button => {
            const label = button.querySelector('span')!;
            const text = document.createRange();
            text.selectNodeContents(label);
            const labelBox = text.getBoundingClientRect();
            const buttonBox = button.getBoundingClientRect();
            const fragments = Array.from(text.getClientRects());
            return {
              singleLine: fragments.length > 0 && fragments.every(fragment => Math.abs(fragment.top - fragments[0].top) < 1),
              fits: labelBox.left >= buttonBox.left && labelBox.right <= buttonBox.right,
              height: buttonBox.height,
              top: buttonBox.top,
            };
          }));
          expect(layout.every(option => option.singleLine && option.fits)).toBe(true);
          expect(new Set(layout.map(option => `${option.top}:${option.height}`)).size).toBe(1);
        }
        for (const zoom of [1, 2]) {
          await page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
        }
        await page.evaluate(() => { document.documentElement.style.zoom = ''; });
      }
      const chart = page.locator('section[aria-labelledby="accounting-financial-trend-title"]');
      const plot = chart.locator('.recharts-wrapper');
      await plot.scrollIntoViewIfNeeded();
      await plot.hover();
      await expect(chart.locator('.recharts-tooltip-wrapper [data-erp-dropdown-material="glass"]')).toContainText('تومان');
      await page.evaluate(() => window.scrollTo(0, 0));
      const trigger = page.getByRole('button', { name: 'بازکردن منوی اصلی' });
      for (const reducedMotion of ['no-preference', 'reduce'] as const) {
        await page.emulateMedia({ reducedMotion });
        await trigger.click();
        await expect(page.locator('[data-drawer-open=true]')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('[data-drawer-open=true]')).toHaveCount(0);
        await expect(trigger).toBeFocused();
      }
      let continuity = { enabled: false, revision: 1 };
      await page.route('**/api/accounting/dispatch-continuity', route => {
        if (route.request().method() === 'PUT') {
          const command = route.request().postDataJSON();
          expect(command.expectedRevision).toBe(continuity.revision);
          continuity = { enabled: command.enabled, revision: continuity.revision + 1 };
        }
        return route.fulfill({ json: { success: true, data: continuity } });
      });
      await nav.getByRole('link', { name: 'بررسی و پیگیری' }).click();
      const continuitySwitch = page.getByRole('switch', { name: 'حالت نبود حسابدار' });
      await continuitySwitch.click();
      await expect(continuitySwitch).toBeChecked();
      await continuitySwitch.click();
      await expect(continuitySwitch).not.toBeChecked();
      await expect(nav.getByRole('link', { name: 'بررسی و پیگیری' })).toHaveAttribute('aria-current', 'page');
      await page.locator('[data-dashboard-main]').getByRole('link', { name: 'قراردادهای قابل بررسی' }).click();
      const filter = page.getByRole('combobox', { name: 'نوع قرارداد', exact: true });
      if (profile === 'Pixel 7') {
        const session = await context.newCDPSession(page);
        await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
      }
      await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
      await filter.click();
      const overlay = page.locator('[data-erp-dropdown-material="glass"]:visible').last();
      await expect(overlay).toBeVisible();
      if (profile === 'Pixel 7') await expect(overlay).toHaveCSS('backdrop-filter', 'none');
      const option = overlay.getByRole('option').first();
      await expect.poll(() => option.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      })).toBe(true);
      await page.keyboard.press('Escape');
      await page.evaluate(() => { document.documentElement.style.zoom = ''; });
      await expect(filter).toBeFocused();
      const calendarButton = page.getByRole('button', { name: 'از تاریخ', exact: true });
      await calendarButton.click();
      const calendar = page.getByRole('dialog', { name: 'انتخاب تاریخ شمسی' });
      await calendar.getByRole('button', { name: 'ماه قبل' }).click();
      await page.keyboard.press('Escape');
      await expect(calendar).toHaveCount(0);
    } finally {
      await browser.close();
    }
  });
}
