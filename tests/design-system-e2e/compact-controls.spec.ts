import { expect, test, type Locator, type Page } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test.beforeEach(async ({ page }) => {
  await loginAsAdmin(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
});

async function zoom(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    document.documentElement.style.zoom = '2';
  });
}

async function expectUsable(control: Locator) {
  await expect(control).toBeVisible();
  await expect.poll(() => control.evaluate((node: HTMLElement) => {
    const rect = node.getBoundingClientRect();
    return node.offsetWidth >= 44 && node.offsetHeight >= 44 &&
      rect.left >= -1 && rect.right <= innerWidth + 1;
  })).toBe(true);
}

async function openRoster(page: Page) {
  await page.route('**/api/security/attendance-roster?*', route => route.fulfill({
    json: { success: true, data: [
      { personnel: { id: 'one', firstName: 'ندا', lastName: 'آزمایشی', isActive: true }, isInRoster: true },
      { personnel: { id: 'two', firstName: 'نیما', lastName: 'آزمایشی', isActive: true }, isInRoster: false },
    ] },
  }));
  await page.goto('/dashboard/security/settings/attendance-roster');
}

test('native roster filter keeps a full touch target and filters both membership states', async ({ page }) => {
  await openRoster(page);
  const scope = page.getByRole('combobox', { name: 'عضویت' });
  await expectUsable(scope);
  await zoom(page);
  await expectUsable(scope);
  await scope.selectOption('included');
  await expect(page.getByText('ندا آزمایشی')).toBeVisible();
  await expect(page.getByText('نیما آزمایشی')).toHaveCount(0);
  await scope.selectOption('excluded');
  await expect(page.getByText('نیما آزمایشی')).toBeVisible();
  await expect(page.getByText('ندا آزمایشی')).toHaveCount(0);
});

test('roster actions remain large enough beside long status labels', async ({ page }) => {
  await openRoster(page);
  await zoom(page);
  for (const name of ['خارج‌کردن', 'افزودن']) {
    await expectUsable(page.getByRole('button', { name, exact: true }));
  }
});

test('zoomed notification filters stay inside the viewport', async ({ page }) => {
  await page.goto('/dashboard/personal/notifications');
  await zoom(page);
  await expectUsable(page.getByPlaceholder('جست‌وجوی عنوان یا متن'));
  for (const name of ['فضای کاری', 'دسته رویداد']) {
    await expectUsable(page.getByRole('combobox', { name }));
  }
});

test('editing a user keeps save and the active checkbox label usable', async ({ page }) => {
  await page.route('**/api/users/sample', route => route.fulfill({
    json: { success: true, data: { id: 'sample', firstName: 'ندا', lastName: 'آزمایشی', isActive: true, role: 'USER' } },
  }));
  await page.goto('/dashboard/users/sample/edit');
  await zoom(page);
  const active = page.getByRole('checkbox', { name: 'کاربر فعال' });
  const label = page.locator('label').filter({ has: active });
  await expectUsable(page.getByRole('button', { name: 'ذخیره', exact: true }));
  await expectUsable(label);
  await expect(active).toBeChecked();
  await label.click();
  await expect(active).not.toBeChecked();
  await label.click();
  await expect(active).toBeChecked();
});

test('zoomed password fields keep room for typing and toggling visibility', async ({ page }) => {
  await page.goto('/dashboard/users/create');
  await zoom(page);
  for (const name of ['رمز عبور', 'تکرار رمز عبور']) {
    const field = page.getByLabel(name, { exact: true });
    const label = name === 'رمز عبور' ? 'رمز' : 'تکرار رمز';
    await expectUsable(field);
    await field.fill('Demo-Value-18');
    await page.getByRole('button', { name: 'نمایش ' + label, exact: true }).click();
    await expect(field).toHaveAttribute('type', 'text');
    await expectUsable(field);
    await page.getByRole('button', { name: 'پنهان‌کردن ' + label, exact: true }).click();
    await expect(field).toHaveAttribute('type', 'password');
    await expect(field).toHaveValue('Demo-Value-18');
  }
});
