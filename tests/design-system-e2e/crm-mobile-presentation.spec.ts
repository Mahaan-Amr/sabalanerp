import { chromium, devices, expect, test, webkit } from '@playwright/test';
import { assertNoHorizontalOverflow, setTheme } from './support/design-system';

for (const profile of ['iPhone 13', 'Pixel 7'] as const) {
  test(`CRM landing and customer stage picker on ${profile}`, async ({ baseURL }) => {
    const browser = profile === 'iPhone 13' ? await webkit.launch({ channel: 'webkit' }) : await chromium.launch({ channel: 'chrome' });
    try {
      const page = await browser.newPage({ ...devices[profile], baseURL, viewport: { width: 390, height: 844 } });
      const login = await page.request.post('/api/auth/login', { data: {
        identifier: process.env.DESIGN_SYSTEM_E2E_ADMIN_USERNAME || 'admin',
        password: process.env.DESIGN_SYSTEM_E2E_ADMIN_PASSWORD || 'admin123',
      } });
      await expect(login).toBeOK();
      for (const [theme, reducedMotion] of [['light', 'no-preference'], ['dark', 'reduce']] as const) {
        await page.emulateMedia({ reducedMotion });
        await page.goto('/dashboard/crm');
        await expect(page.getByRole('link', { name: 'مشتری جدید', exact: true })).toBeVisible();
        await setTheme(page, theme);
        await expect(page.getByRole('navigation', { name: 'ناوبری مدیریت ارتباط با مشتری' })).toBeVisible();
        const trigger = page.getByRole('button', { name: 'بازکردن منوی اصلی' });
        await trigger.tap();
        await expect(page.locator('[data-drawer-open=true]')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(trigger).toBeFocused();
        await page.getByRole('link', { name: 'مشتری جدید', exact: true }).tap();
        const picker = page.getByRole('combobox', { name: /انتخاب مرحله/ });
        await picker.tap();
        await expect(page.getByRole('option', { name: 'اطلاعات پایه' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(picker).toBeFocused();
        await assertNoHorizontalOverflow(page);
      }
    } finally {
      await browser.close();
    }
  });
}
