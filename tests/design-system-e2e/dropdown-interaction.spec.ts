import { expect, test, type Page } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test.beforeEach(async ({ page }) => {
  await loginAsAdmin(page);
  await page.setViewportSize({ width: 390, height: 844 });
});

const trigger = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true });
const search = (page: Page) => page.getByRole('textbox', { name: 'جستجوی گزینه‌ها' });

test('Tab leaves one currency or language menu open and Escape restores focus', async ({ page }) => {
  await page.goto('/dashboard/admin/settings');
  const currency = trigger(page, 'واحد پول');
  const language = trigger(page, 'زبان پیش‌فرض');
  await currency.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(language).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toHaveCount(1);
  await expect(currency).toHaveAttribute('aria-expanded', 'false');
  await expect(language).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(language).toBeFocused();
  await expect(page.getByRole('listbox')).toHaveCount(0);
});

test('return customer lookup cannot select the hidden previous result during a request', async ({ page }) => {
  const visit = {
    id: 'visit-demo', driverSource: 'PERSONAL_PICKUP', status: 'WAITING_AT_GATE',
    projectReturnStatus: 'AWAITING_RECEIPT', driverName: 'راننده نمونه',
    vehicleType: 'سواری', admittedAt: '2026-11-25T08:00:00.000Z',
  };
  await page.route('**/api/logistics/project-return-visits**', route =>
    route.fulfill({ json: { success: true, data: [visit], capabilities: { canCancel: true } } }));
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/logistics/project-returns/customers**', async route => {
    const url = new URL(route.request().url());
    const filtered = url.searchParams.get('search') === 'نمونه';
    if (filtered) await delayed;
    const customer = filtered ? { id: 'latest', label: 'نمونه دوم' } : { id: 'old', label: 'نمونه اول' };
    const data = url.pathname.endsWith('/projects') ? [] : [customer];
    await route.fulfill({ json: { success: true, data } });
  });
  await page.goto('/dashboard/logistics/returns/new?visitId=visit-demo');
  const customer = trigger(page, 'انتخاب مشتری');
  await customer.click();
  await expect(page.getByRole('option', { name: 'نمونه اول' })).toBeVisible();
  await search(page).fill('نمونه');
  try {
    await expect(page.getByText('در حال دریافت…', { exact: true })).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(customer).toHaveAttribute('aria-expanded', 'true');
    await expect(customer).not.toContainText('نمونه اول');
    await expect(page.locator('[aria-activedescendant]')).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.getByRole('option', { name: 'نمونه دوم' })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(customer).toContainText('نمونه دوم');
});

test('support search owns the active option and tabs out in form order', async ({ page }) => {
  await page.goto('/dashboard/support/new');
  const type = trigger(page, 'نوع مشکل');
  await type.click();
  const field = search(page);
  await expect(field).toBeFocused();
  await expect(page.getByRole('listbox').getByRole('textbox')).toHaveCount(0);
  for (const [key, index] of [['ArrowDown', 0], ['ArrowDown', 1], ['ArrowUp', 0]] as const) {
    await field.press(key);
    const option = page.getByRole('option').nth(index);
    const active = page.locator('[role="option"][data-highlighted]');
    await expect(active).toHaveCount(1);
    await expect(field).toHaveAttribute('aria-activedescendant', (await active.getAttribute('id'))!);
    await expect(type).not.toHaveAttribute('aria-activedescendant');
    await expect(option).toHaveAttribute('data-highlighted', 'true');
  }
  await field.press('Tab');
  await expect(trigger(page, 'اثر مشکل')).toBeFocused();
  await expect(page.getByRole('listbox')).toHaveCount(0);
});

test('empty support search has no active option or Enter action', async ({ page }) => {
  await page.goto('/dashboard/support/new');
  const type = trigger(page, 'نوع مشکل');
  await type.click();
  await search(page).fill('zz-empty-12345');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[aria-activedescendant]')).toHaveCount(0);
  await expect(page.getByRole('option')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'نتیجه‌ای پیدا نشد' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(type).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(type).toBeFocused();
});

test('reduced motion brings the highlighted option into view without smooth scrolling', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/dashboard/support/new');
  await trigger(page, 'نوع مشکل').click();
  await expect(search(page)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  const last = page.getByRole('option').last();
  await expect(last).toHaveAttribute('data-highlighted', 'true');
  const visible = await last.evaluate(async option => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const bounds = option.closest('[role="listbox"]')!.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    return row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1;
  });
  expect(visible).toBe(true);
});

test('reversing direction before the next frame cancels the previous scroll', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/dashboard/security/shifts');
  await trigger(page, 'ماه برنامه').click();
  await expect(search(page)).toBeFocused();
  const stayedVisible = await search(page).evaluate(async field => {
    const list = document.getElementById(field.getAttribute('aria-controls')!)!;
    const first = list.querySelector('[role="option"]')!;
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await frame();
    for (const key of ['ArrowUp', 'ArrowDown']) {
      field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await Promise.resolve();
    }
    for (let i = 0; i < 16; i++) {
      await frame();
      if (first.getBoundingClientRect().top < list.getBoundingClientRect().top - 1) return false;
    }
    return first.id === field.getAttribute('aria-activedescendant');
  });
  expect(stayedVisible).toBe(true);
});

for (const [view, name, count] of [['shifts', 'ماه برنامه', 36], ['reports', 'وضعیت شیفت', 3]] as const) {
  test('guard ' + view + ' uses an anchored glass list without moving the trigger', async ({ page }) => {
    await page.goto('/dashboard/security/' + view);
    const field = trigger(page, name);
    await expect(field).toHaveAttribute('data-erp-dropdown-trigger', 'glass');
    await field.scrollIntoViewIfNeeded();
    const before = await field.boundingBox();
    await field.click();
    const list = page.getByRole('listbox', { name });
    await expect(list).toHaveAttribute('data-erp-dropdown-material', 'glass');
    await expect(list.getByRole('option')).toHaveCount(count);
    expect(await field.boundingBox()).toEqual(before);
    await page.keyboard.press('Escape');
    await expect(field).toBeFocused();

    await page.setViewportSize({ width: 390, height: 540 });
    await field.evaluate(node => node.scrollIntoView({ block: 'end', behavior: 'instant' }));
    await field.press('Enter');
    if (view === 'shifts') {
      const month = await list.getByRole('option').first().innerText();
      await search(page).fill(month);
      await expect(list.getByRole('option')).toHaveCount(1);
    }
    await expect.poll(async () => {
      const button = await field.boundingBox();
      const panel = await page.locator('[data-erp-select-overlay]').boundingBox();
      return button && panel ? Math.round(button.y - panel.y - panel.height) : null;
    }).toBe(8);
    await page.keyboard.press('Escape');
  });
}
