import { expect, test, type Locator, type Page } from '@playwright/test';
import { loginAsAdmin, setViewportAndZoom } from './support/design-system';

test.beforeEach(async ({ page }) => {
  await loginAsAdmin(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
});

async function narrow(page: Page) {
  await setViewportAndZoom(page, { width: 320, height: 844 }, 2);
  await page.evaluate(() => document.fonts.ready);
}

async function checkTargets(controls: Locator) {
  await expect(controls.first()).toBeVisible();
  await expect.poll(() => controls.evaluateAll(items => items.flatMap(item => {
    const rect = item.getBoundingClientRect();
    const card = item.closest('.sds-card, [role=dialog]')?.getBoundingClientRect();
    const inside = rect.left >= Math.max(0, card?.left ?? 0) - 1 &&
      rect.right <= Math.min(innerWidth, card?.right ?? innerWidth) + 1;
    return inside && (item as HTMLElement).offsetWidth >= 44 && (item as HTMLElement).offsetHeight >= 44 &&
      (item.matches('input[type=file]') || item.scrollWidth <= item.clientWidth + 1)
      ? [] : [item.getAttribute('aria-label') || item.textContent];
  }))).toEqual([]);
}

test('project pagination keeps one visibly marked page and preserves focus during reads', async ({ page }) => {
  await page.route('**/api/crm/potential-projects**', route => {
    const n = Number(new URL(route.request().url()).searchParams.get('page')) || 1;
    return route.fulfill({ json: { success: true, pagination: { page: n, pages: 11, total: 203, limit: 20 },
      data: [{ id: 'preview', title: `پروژه ${n}`, status: 'OPEN', updatedAt: '2026-12-27T09:00:00Z' }] } });
  });
  await page.goto('/dashboard/crm/potential-projects');
  const nav = page.getByRole('navigation', { name: /صفحه‌بندی/ });
  const current = nav.locator('[aria-current=page]');
  const back = nav.getByRole('button', { name: 'قبلی' });
  const next = nav.getByRole('button', { name: 'بعدی' });
  await expect(back).toBeDisabled();
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkTargets(nav.getByRole('button'));
  await nav.getByRole('button', { name: '۱۱', exact: true }).click();
  await expect(current).toHaveText('۱۱');
  await expect(next).toBeDisabled();
  await narrow(page);
  for (let n = 10; n >= 6; n--) {
    await back.press('Enter');
    await expect(current).toHaveText(n.toLocaleString('fa-IR'));
  }
  await expect(current).toHaveCount(1);
  await expect(current).toHaveCSS('text-decoration-line', 'underline');
  await expect(nav.getByRole('button')).toHaveCount(3);
  await checkTargets(nav.getByRole('button'));
  await expect(page.getByRole('group', { name: 'نتایج', exact: true })).toBeFocused();
  await next.click();
  await expect(current).toHaveText('۷');
});

test('invoice pages honor reduced motion and focus the results before navigation', async ({ page }) => {
  await page.route('**/api/accounting/financial-records**', route => {
    const n = Number(new URL(route.request().url()).searchParams.get('page')) || 1;
    return route.fulfill({ json: { success: true, data: { page: n, total: 518, pageSize: 50,
      items: [{ id: 'invoice-example', amount: 1200, currency: 'IRR', status: 'DRAFT', createdAt: '2026-12-27T09:00:00Z' }] } } });
  });
  await page.goto('/dashboard/accounting/invoice-candidates?page=6');
  const nav = page.getByRole('navigation', { name: /صفحه‌بندی/ });
  await expect(nav.locator('[aria-current=page]')).toHaveText('۶');
  await page.evaluate(() => {
    const scroll = window.scrollTo.bind(window);
    window.scrollTo = ((options: ScrollToOptions | number, y?: number) => {
      if (typeof options === 'number') return scroll(options, y!);
      if (options.top === 0 && options.behavior) document.body.dataset.pageScroll = options.behavior;
      scroll(options);
    }) as typeof window.scrollTo;
  });
  await nav.getByRole('button', { name: 'بعدی' }).press('Enter');
  await expect(page.locator('body')).toHaveAttribute('data-page-scroll', 'instant');
  await expect(page.getByRole('group', { name: 'نتایج', exact: true }).filter({ has: nav })).toBeFocused();
});

for (const hiring of [true, false]) {
  const name = hiring ? 'hiring' : 'personnel';
  test(`${name} contains the page counter and both controls, and omits the pager when empty`, async ({ page }) => {
    let empty = false;
    const person = { id: 'person-preview', firstName: 'سارا', lastName: 'آزمایشی', mobile: '09120000000' };
    const row = hiring ? { id: 'application-preview', position: { title: 'همکار' }, candidate: person,
      stage: 'REGISTERED', updatedAt: '2026-12-27T09:00:00Z' } : person;
    await page.route(hiring ? '**/api/hr-hiring/applications**' : '**/api/hr/personnel?*', route =>
      route.fulfill({ json: { success: true, data: empty ? [] : [row], meta: empty
        ? { page: 1, total: 0, totalPages: 0 } : { page: 6, total: 214, totalPages: 11 } } }));
    const path = `/dashboard/hr/${name}`;
    await page.goto(path + '?page=6');
    await narrow(page);
    const nav = page.getByRole('navigation', { name: /صفحه‌بندی/ });
    await expect(nav).toContainText('صفحه ۶ از ۱۱');
    await expect(nav.getByRole('button')).toHaveCount(2);
    await checkTargets(nav.getByRole('button'));
    expect(await nav.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    empty = true;
    await page.goto(path);
    await narrow(page);
    await expect(page.getByText(hiring ? 'پرونده‌ای مطابق فیلترها وجود ندارد' : 'پرسنلی برای نمایش وجود ندارد')).toBeVisible();
    await expect(nav).toHaveCount(0);
  });
}

for (const kind of ['cutting-types', 'services', 'stone-finishings', 'sub-services']) {
  for (const action of ['create', 'edit/sample']) {
    test(`${kind} ${action} has a named dialog with an independent close target and one page banner`, async ({ page }) => {
      await page.route(`**/api/${kind}/sample**`, route => route.fulfill({ json: { success: true, data: {
        id: 'sample', code: 'QA', namePersian: 'آزمایشی', name: 'Sample', pricePerMeter: 5000, images: [], isActive: true,
      } } }));
      await page.goto(`/dashboard/inventory/services/${kind}/${action}`);
      const dialog = page.getByRole('dialog');
      const close = dialog.getByRole('button', { name: 'بستن', exact: true });
      await expect(close).toBeFocused();
      await narrow(page);
      await expect(page.getByRole('banner')).toHaveCount(1);
      const heading = dialog.getByRole('heading', { level: 2 }).first();
      await expect(heading).toBeVisible();
      await expect(dialog).toHaveAccessibleName((await heading.innerText()).replace(/\s+/g, ' '));
      await checkTargets(close);
      expect(await heading.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await page.keyboard.press('Shift+Tab');
      await expect.poll(() => dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
      await page.keyboard.press('Tab');
      await expect(close).toBeFocused();
    });
  }
}

test('recovery shows the full selected file name without uploading it', async ({ page }) => {
  const mutations: string[] = [];
  await page.route('**/api/system-recovery**', route => {
    if (route.request().method() !== 'GET') {
      mutations.push(route.request().method());
      return route.abort();
    }
    if (new URL(route.request().url()).pathname.endsWith('/environment')) return route.fallback();
    return route.fulfill({ json: { success: true, data: { operations: [], runtime: { mode: 'NORMAL' } } } });
  });
  await page.goto('/dashboard/admin/system-recovery');
  await narrow(page);
  const input = page.locator('input[type=file]');
  await checkTargets(input);
  await expect(input).toHaveAttribute('accept', '.sabrec,application/octet-stream');
  await expect(input).toHaveAttribute('required', '');
  const submit = page.getByRole('button', { name: 'بارگذاری امن' });
  await expect(submit).toBeDisabled();
  const file = 'نسخه-آزمایشی-123456789012345678901234567890123456789.sabrec';
  await input.setInputFiles({ name: file, mimeType: 'application/octet-stream', buffer: Buffer.from('mock') });
  const status = page.getByRole('status').filter({ hasText: file });
  await expect(status).toBeVisible();
  expect(await status.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(submit).toBeEnabled();
  await input.setInputFiles([]);
  await expect(input).toHaveAccessibleDescription('فایلی انتخاب نشده است.');
  await expect(submit).toBeDisabled();
  expect(mutations).toEqual([]);
});
