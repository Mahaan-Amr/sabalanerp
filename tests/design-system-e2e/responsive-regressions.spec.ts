import { expect, test, type Page } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

async function resize(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

test.beforeEach(async ({ page }) => {
  await loginAsAdmin(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await resize(page, 390);
});

test('support fields stay usable with their values across breakpoint changes', async ({ page }) => {
  await page.route('**/api/support-tickets/context', route => route.fulfill({
    json: { success: true, data: { workspaces: [], features: [] } },
  }));
  await page.goto('/dashboard/support/new');
  const title = page.getByRole('textbox', { name: 'عنوان', exact: true });
  const description = page.getByRole('textbox', { name: 'شرح مشکل', exact: true });
  const type = page.getByRole('combobox', { name: 'نوع مشکل' });
  await title.fill('پیگیری آزمایشی');
  await description.fill('بررسی نمایش فیلدها');
  for (const width of [320, 768, 1440, 390, 640, 320]) {
    await resize(page, width);
    await expect(title).toBeVisible();
    await expect(title).toHaveValue('پیگیری آزمایشی');
    await expect(description).toBeVisible();
    await expect(description).toHaveValue('بررسی نمایش فیلدها');
    await expect(page.getByRole('combobox', { name: 'اثر مشکل' })).toBeVisible();
    await type.click();
    const search = page.getByRole('textbox', { name: 'جستجوی گزینه‌ها' });
    await search.fill('هیچ‌گزینه‌ای‌نیست');
    await expect(page.getByRole('option')).toHaveCount(0);
    await expect(search).not.toHaveAttribute('aria-activedescendant', /.+/);
    await search.press('Escape');
    await expect(type).toBeFocused();
  }
  await type.click();
  await page.getByRole('option', { name: 'مشکل دسترسی' }).click();
  await expect(type).toContainText('مشکل دسترسی');
});

test('zoomed support list exposes the entire active row, including the last option', async ({ page }) => {
  await page.goto('/dashboard/support/new');
  await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
  const type = page.getByRole('combobox', { name: 'نوع مشکل' });
  for (const key of ['ArrowDown', 'ArrowUp']) {
    await type.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await type.press('Enter');
    const input = page.getByRole('textbox', { name: 'جستجوی گزینه‌ها' });
    await input.press(key);
    if (key === 'ArrowDown') await input.press(key);
    const row = page.locator('[role="option"][data-highlighted]');
    await expect(input).toHaveAttribute('aria-activedescendant', await row.getAttribute('id') as string);
    await expect.poll(() => row.evaluate(el => {
      const option = el.getBoundingClientRect();
      const list = el.closest('[role="listbox"]')!.getBoundingClientRect();
      return Math.max(list.top - option.top, option.bottom - list.bottom);
    })).toBeLessThanOrEqual(1);
    await input.press('Escape');
  }
});

test('support history wraps the selector without a resize loop', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/support-tickets?*', route => route.fulfill({
    json: { success: true, data: [{ id: 'one', title: 'درخواست نمونه', referenceCode: 'TEST-1',
      status: 'NEW', suggestedPriority: 'NORMAL', reportedWorkspace: 'crm', createdAt: '2026-01-01' }] },
  }));
  await page.goto('/dashboard/support/history');
  await expect(page.getByText('درخواست نمونه', { exact: true })).toBeVisible();
  for (const width of [320, 768, 1440, 390]) {
    await resize(page, width);
    await expect(page.getByRole('button', { name: 'درخواست‌های من' })).toBeVisible();
  }
  const handling = page.getByRole('button', { name: 'در حال رسیدگی' });
  await handling.click();
  await expect(handling).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

test('an overview failure ends loading and retries only the overview', async ({ page }) => {
  let cases = 0;
  let attempts = 0;
  const application = { id: 'sample', stage: 'RECEIVED', position: { title: 'جایگاه آزمون' },
    candidate: { firstName: 'متقاضی', lastName: 'آزمایشی' }, hiringDecisions: [] };
  await page.route('**/api/hr-hiring/me/action-permissions', route =>
    route.fulfill({ json: { success: true, data: [] } }));
  await page.route('**/api/hr-hiring/applications/sample', route => {
    cases++;
    return route.fulfill({ json: { success: true, data: application } });
  });
  await page.route('**/api/hr-hiring/applications/sample/overview*', route => {
    if (++attempts === 1) return route.fulfill({ status: 503, json: { success: false } });
    return route.fulfill({ json: { success: true, data: { ...application, candidateName: 'ندا آزمایشی',
      contact: { restricted: true }, informationGroups: [{ key: 'IDENTITY_CONTACT', status: 'RESTRICTED' }] } } });
  });
  await page.goto('/dashboard/hr/hiring/sample');
  const card = page.locator('.sds-card').filter({ hasText: 'نمای کلی پرونده متقاضی' }).last();
  await expect(card.getByRole('alert')).toBeVisible();
  await expect(card).not.toContainText('در حال بارگذاری');
  await card.getByRole('button', { name: 'دریافت دوبارهٔ نمای کلی' }).click();
  await expect(card.getByRole('heading', { name: 'ندا آزمایشی' })).toBeVisible();
  await expect(card).toContainText('محدود به مجوز گروه اطلاعات');
  await expect(card).toContainText('اطلاعات هویتی و تماس');
  await expect(card.getByRole('alert')).toHaveCount(0);
  expect([cases, attempts]).toEqual([1, 2]);
});
