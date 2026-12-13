import { chromium, devices, expect, test, webkit } from '@playwright/test';
import { assertNoHorizontalOverflow, loginAsAdmin, setTheme } from './support/design-system';

for (const engine of ['chromium', 'webkit'] as const) {
  test(`HR and Sales mobile drawer, focus and scroll in ${engine}`, async ({}, testInfo) => {
    test.setTimeout(300_000);
    const browser = engine === 'webkit'
      ? await webkit.launch({ channel: undefined })
      : await chromium.launch({ channel: testInfo.project.use.channel });
    try {
      const page = await browser.newPage({
        ...devices[engine === 'webkit' ? 'iPhone 13' : 'Pixel 7'],
        viewport: { width: 390, height: 844 },
        baseURL: String(testInfo.project.use.baseURL),
        locale: 'fa-IR', timezoneId: 'Asia/Tehran', reducedMotion: 'no-preference',
      });
      await loginAsAdmin(page);
      await expect(page.getByRole('button', { name: 'بازکردن منوی اصلی' })).toBeVisible();
      for (const workspace of ['sales', 'hr']) {
        await page.goto(`/dashboard/${workspace}`);
        const title = workspace === 'hr' ? 'داشبورد منابع انسانی' : 'داشبورد فروش';
        await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
        const open = page.getByRole('button', { name: 'بازکردن منوی اصلی' });
        for (const theme of ['light', 'dark'] as const) {
          await setTheme(page, theme);
          await assertNoHorizontalOverflow(page);
          await page.screenshot({ path: testInfo.outputPath(`${workspace}-${theme}.png`) });
          // Keep the non-sticky header visible so tapping it needs no automatic scroll.
          const y = await page.evaluate(() => { window.scrollTo(0, 6); return window.scrollY; });
          await expect(open).toBeInViewport({ ratio: 1 });
          await open.tap();
          const drawer = page.locator('[data-dashboard-sidebar][aria-modal="true"]');
          await expect(drawer).toBeVisible();
          await expect.poll(async () => Math.round((await drawer.boundingBox())?.width ?? 0)).toBe(390);
          await drawer.getByRole('button', { name: 'تغییر فضای کاری' }).tap();
          await expect(drawer.getByRole('listbox')).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(drawer.getByRole('listbox')).toBeHidden();
          await expect(drawer).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(drawer).toBeHidden();
          await expect(open).toBeFocused();
          await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(y);
          await page.evaluate(() => window.scrollTo(0, 0));
        }
      }
    } finally {
      await browser.close();
    }
  });
}
