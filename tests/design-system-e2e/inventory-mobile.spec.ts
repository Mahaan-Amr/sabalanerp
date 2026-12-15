import { devices, chromium, webkit, expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow } from './support/design-system';

for (const profile of ['Pixel 7', 'iPhone 13'] as const) {
  test(`${profile} mobile touch navigation, tab scroll, glass choices and focus`, async ({ baseURL }) => {
    test.setTimeout(240_000);
    const browser = profile === 'iPhone 13' ? await webkit.launch({ channel: 'webkit' }) : await chromium.launch({ channel: 'chrome' });
    try {
      const page = await browser.newPage({ ...devices[profile], baseURL, locale: 'fa-IR', reducedMotion: 'reduce' });
      const login = await page.request.post('/api/auth/login', { data: {
        identifier: process.env.DESIGN_SYSTEM_E2E_ADMIN_USERNAME || 'admin',
        password: process.env.DESIGN_SYSTEM_E2E_ADMIN_PASSWORD || 'admin123',
      } });
      await expect(login).toBeOK();
      await page.goto('/dashboard/inventory/services');
      for (const [theme, reducedMotion] of [['light', 'no-preference'], ['dark', 'reduce']] as const) {
        await page.emulateMedia({ reducedMotion });
        await page.getByRole('button', { name: 'بازکردن منوی اصلی' }).tap();
        if (await page.locator('html').getAttribute('data-theme') !== theme) {
          await page.getByRole('button', { name: theme === 'light' ? 'فعال‌کردن حالت روشن' : 'فعال‌کردن حالت تیره' }).tap();
        }
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await page.getByRole('button', { name: 'بستن منوی اصلی' }).tap();
        await page.getByRole('button', { name: /^طول پله/ }).tap();
        const add = page.getByRole('button', { name: 'افزودن طول استاندارد پله' });
        await add.tap();
        const sheet = page.getByRole('dialog', { name: 'افزودن طول استاندارد پله' });
        await sheet.getByRole('spinbutton').fill('120');
        const select = sheet.getByRole('combobox', { name: 'واحد', exact: true });
        // Measure the settled form, after the sheet entrance scale reaches one.
        await expect.poll(() => select.evaluate(el => Math.abs(el.getBoundingClientRect().width - (el as HTMLElement).offsetWidth))).toBeLessThan(0.1);
        const before = await select.boundingBox();
        await select.tap();
        const options = page.getByRole('listbox');
        await expect(options).toBeInViewport({ ratio: 1 });
        const after = await select.boundingBox();
        expect(before).not.toBeNull();
        expect(after).not.toBeNull();
        for (const axis of ['x', 'y', 'width', 'height'] as const) {
          expect(after![axis]).toBeCloseTo(before![axis], 0);
        }
        await page.getByRole('option', { name: 'سانتی‌متر', exact: true }).tap();
        await expect(select).toContainText('سانتی‌متر');
        await expect(sheet.getByRole('spinbutton')).toHaveValue('120');
        await assertNoHorizontalOverflow(page);
        await sheet.getByRole('button', { name: 'انصراف' }).tap();
        await expect(sheet).toBeHidden();
        await expect(add).toBeFocused();
        await page.getByRole('button', { name: /^خدمات/ }).tap();
      }
    } finally { await browser.close(); }
  });
}
