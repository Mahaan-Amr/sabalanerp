import { expect, test, type Locator, type Page } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test.beforeEach(async ({ page }) => {
  await loginAsAdmin(page);
  await page.setViewportSize({ width: 390, height: 844 });
});

async function zoom(page: Page, scale = 2) {
  await page.evaluate(async value => {
    document.documentElement.style.zoom = String(value);
    await document.fonts.ready;
  }, scale);
}

async function insideCard(controls: Locator, count: number) {
  await expect(controls).toHaveCount(count);
  await expect.poll(() => controls.evaluateAll(items => items.flatMap(item => {
    const rect = item.getBoundingClientRect();
    const card = item.closest('.sds-card')?.getBoundingClientRect();
    const outside = rect.left < Math.max(card?.left ?? 0, 0) - 1 ||
      rect.right > Math.min(card?.right ?? innerWidth, innerWidth) + 1;
    const clipped = [item, ...item.querySelectorAll('span, strong, svg')].some(child => {
      const box = child.getBoundingClientRect();
      return box.width > 0 && (box.left < rect.left - 1 || box.right > rect.right + 1 ||
        box.bottom > rect.bottom + 1 || box.top < rect.top - 1 ||
        (child.clientWidth > 0 && child.scrollWidth > child.clientWidth + 1));
    });
    return outside || clipped || (item as HTMLElement).offsetWidth < 44 || (item as HTMLElement).offsetHeight < 44
      ? [item.textContent] : [];
  }))).toEqual([]);
}

const names = ['سارا', 'محمدرضا', 'نیلوفر'];
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

for (const partner of [false, true]) {
  const path = partner ? 'sales/partner-customers' : 'crm/customers';
  test(`${path} keeps save, access and contact actions attached to their records`, async ({ page }) => {
    const writes: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
    const api = partner ? '/crm/partner/customers/sample/full-card' : '/crm/customers/sample';
    await page.route(`**/api${api}**`, route => {
      const req = route.request();
      if (req.method() !== 'GET') {
        writes.push({ method: req.method(), path: new URL(req.url()).pathname, body: req.postDataJSON() });
        return route.fulfill({ json: { success: true, data: { id: 'sample' } } });
      }
      return route.fulfill({ json: { success: true, data: {
        id: 'sample', firstName: 'سارا', lastName: 'نمونه', customerType: 'Individual', status: 'Active',
        activityCategory: 'BUILDER', phoneNumbers: [{ id: 'ph', number: '09120000000', isActive: true, isPrimary: true }],
        contacts: names.map((firstName, index) => ({
          id: `c${index}`, firstName, lastName: 'نمونه', isActive: true, isPrimary: index === 0,
        })),
        ...(partner ? { partnerOwnerProfileId: 'owner', partnerRevision: 7, cardVersion: 'card',
          canManageCustomerCard: true, crmCapabilities: { contacts_view: true } } : {}),
      } } });
    });
    await page.goto(`/dashboard/${path}/sample/edit`);
    if (!partner) await page.getByRole('button', { name: /کنترل دسترسی/ }).click();
    await zoom(page);
    const save = button(page, 'ذخیره تغییرات').last();
    const lock = button(page, 'باز');
    const blacklist = button(page, 'خارج از لیست سیاه');
    const remove = button(page, 'حذف مخاطب 2');
    for (const control of [save, button(page, 'انصراف'), lock, blacklist, remove]) await insideCard(control, 1);
    const primary = page.getByRole('checkbox', { name: 'مخاطب اصلی 2' });
    const row = (await primary.locator('xpath=ancestor::label').boundingBox())!;
    expect(row.y + row.height).toBeLessThan((await remove.boundingBox())!.y);
    if (partner) {
      for (const control of [lock, blacklist, remove, primary]) await expect(control).toBeDisabled();
    } else {
      await lock.click();
      await expect(button(page, 'قفل‌شده')).toHaveAttribute('aria-pressed', 'true');
      await blacklist.click();
      await expect(button(page, 'در لیست سیاه')).toHaveAttribute('aria-pressed', 'true');
      await remove.click();
      const dialog = page.getByRole('dialog', { name: 'حذف مخاطب' });
      await dialog.getByRole('button', { name: 'انصراف' }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByLabel('نام مخاطب 2', { exact: true })).toHaveValue(names[1]);
      await remove.click();
      await dialog.getByRole('button', { name: 'حذف', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByLabel('نام مخاطب 2', { exact: true })).toHaveValue(names[2]);
      await primary.check();
      await expect(primary).toBeChecked();
    }
    expect(writes).toEqual([]);
    await save.click();
    await expect.poll(() => writes.length).toBe(partner ? 1 : 5);
    expect(writes[0]).toMatchObject({ method: 'PUT', path: `/api${api}`, body: partner
      ? { expectedRevision: 7, expectedCardVersion: 'card', isLocked: false, isBlacklisted: false }
      : { isLocked: true, isBlacklisted: true } });
    if (!partner) {
      expect(writes.filter(w => w.method === 'DELETE').map(w => w.path)).toEqual([`/api${api}/contacts/c1`]);
      expect(writes.find(w => w.path.endsWith('/contacts/c2'))?.body).toMatchObject({ isPrimary: true, firstName: names[2] });
    }
  });
}

test('guard actions and the confirmation identify the selected person', async ({ page }) => {
  const people = names.map((firstName, i) => ({
    id: `p${i}`, isActive: i !== 2, position: 'مسئول کنترل و نظارت بر ورودی انبار',
    shift: { id: 'day', namePersian: 'صبح' }, user: { firstName, lastName: 'آزمایشی اردبیلی', username: `person${i}` },
  }));
  const writes: string[] = [];
  await page.route('**/api/security/**', route => {
    const req = route.request();
    if (req.method() === 'PUT') writes.push(`${new URL(req.url()).pathname} ${req.postDataJSON().isActive}`);
    return route.fulfill({ json: { success: true, data: req.url().endsWith('/personnel') ? people : [] } });
  });
  await page.goto('/dashboard/security/personnel');
  await zoom(page);
  const articles = page.locator('main article');
  await insideCard(articles.getByRole('button'), 6);
  for (const article of await articles.all()) {
    for (const field of ['h2', 'p']) {
      expect(await article.locator(field).evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
  }
  const group = page.getByRole('group', { name: 'عملیات محمدرضا آزمایشی اردبیلی' });
  await group.getByRole('button', { name: 'جزئیات' }).click();
  await expect(page.getByRole('dialog')).toContainText('محمدرضا آزمایشی اردبیلی');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  const disable = group.getByRole('button', { name: 'غیرفعال‌کردن' });
  await disable.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('محمدرضا آزمایشی اردبیلی');
  await dialog.getByRole('button', { name: 'انصراف' }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toEqual([]);
  await disable.click();
  await dialog.getByRole('button', { name: 'تأیید' }).click();
  await expect.poll(() => writes).toEqual(['/api/security/personnel/p1/status false']);
});

const dates = (page: Page) => page.locator('main button.sds-field[aria-haspopup="dialog"]');

test('attendance range stays legible and restores the current preview dates', async ({ page }) => {
  const ranges: { startDate: string; endDate: string }[] = [];
  await page.route('**/api/security/reports/personnel-attendance-preview', route => {
    ranges.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: true, data: { people: [], availablePeople: [], records: 0,
      openIntervals: 0, validIntervals: 0, hasWindowPolicy: true, hasLegacyPolicy: false } } });
  });
  await page.goto('/dashboard/security/reports/personnel-attendance');
  await expect.poll(() => ranges.length).toBeGreaterThan(0);
  await zoom(page);
  await insideCard(dates(page), 2);
  const original = await dates(page).allTextContents();
  for (const field of await dates(page).all()) {
    await expect(field).toHaveText(/\d{4}\/\d{2}\/\d{2}/);
    await expect(field.locator('svg')).toHaveCount(2);
    await field.click();
    await expect(page.getByRole('dialog', { name: 'انتخاب تاریخ شمسی' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(field).toHaveAttribute('aria-expanded', 'false');
  }
  await button(page, 'ماه گذشته').click();
  await expect.poll(() => ranges.at(-1)!.endDate < ranges[0].startDate).toBe(true);
  await button(page, 'ماه جاری تا امروز').click();
  await expect.poll(() => ranges.at(-1)).toEqual(ranges[0]);
  await expect(dates(page)).toHaveText(original);
});

for (const workspace of ['sales', 'logistics']) {
  test(`${workspace} keeps the seller menu stable and submits the visible filters`, async ({ page }) => {
    const seller = 'محمدرضا کریمی نمایندهٔ فروش منطقهٔ شمال‌غرب مجموعهٔ آزمایشی سبلان';
    const queries: URLSearchParams[] = [];
    const filters = { mode: 'exit', from: '2026-12-19', to: '2026-12-27' };
    await page.route(`**/api/${workspace}/reports/seller-loadings**`, route => {
      queries.push(new URL(route.request().url()).searchParams);
      return route.fulfill({ json: { success: true, data: {
        filters, options: [{ id: 'long', name: seller }], sellers: [],
        totals: { loadingCount: 0, reviewCount: 0, returnCount: 0, exitCount: 0, amounts: [] },
      } } });
    });
    await page.goto(`/dashboard/${workspace}/reports/seller-loadings`);
    const field = page.getByRole('combobox', { name: 'فروشنده', exact: true });
    await field.click();
    await page.getByRole('option', { name: seller }).click();
    await zoom(page);
    await insideCard(dates(page), 2);
    await insideCard(page.locator('main form [role="combobox"]'), 4);
    await expect(field).toHaveText(seller);
    const layout = () => page.locator('main form').evaluate(form => {
      const parent = form.getBoundingClientRect();
      return Array.from(form.querySelectorAll('input:not([type=hidden]), button'), item => {
        const box = item.getBoundingClientRect();
        return [box.x - parent.x, box.y - parent.y, box.width, box.height].map(Math.round);
      });
    });
    const initial = await layout();
    await field.click();
    await expect(page.getByRole('listbox')).toBeVisible();
    expect(await layout()).toEqual(initial);
    await page.keyboard.press('Escape');
    await expect(field).toHaveAttribute('aria-expanded', 'false');
    await page.getByRole('combobox', { name: 'مسیر فروش' }).click();
    await page.getByRole('option', { name: 'فروش همکار' }).click();
    await button(page, 'اعمال فیلتر').click();
    await expect.poll(() => Object.fromEntries(queries.at(-1)!)).toMatchObject({ ...filters, seller: 'long', source: 'partner' });
    await button(page, 'پاک کردن فیلترها').click();
    await expect.poll(() => Object.fromEntries(queries.at(-1)!)).toEqual({ mode: 'exit' });
  });
}

test('deadline counts stay paired with the right due links and details', async ({ page }) => {
  const values = { overdue: 0, next7: 12345, days8to30: 456789, later30: 12345678 };
  const counts = (all: number) => ({ all, receivable: all, check: 0 });
  const total = Object.values(values).reduce((sum, value) => sum + value, 0);
  const deadlines = {
    total, items: [], typeCounts: counts(total), selection: { due: '', deadlineType: 'all' },
    bucketCounts: Object.fromEntries(Object.entries(values).map(([key, n]) => [key, counts(n)])),
  };
  await page.route('**/api/accounting/dashboard?*', route => route.fulfill({ json: {
    success: true, data: { workspace: { deadlines }, revisions: {} },
  } }));
  await page.goto('/dashboard/accounting');
  await zoom(page);
  await page.setViewportSize({ width: 320, height: 844 });
  const links = page.locator('[aria-label="تعداد اقلام به تفکیک سررسید"] a');
  await insideCard(links, 4);
  for (const [i, [key, n]] of Object.entries(values).entries()) {
    await expect(links.nth(i).locator('strong')).toHaveText(n.toLocaleString('fa-IR'));
    expect(new URL((await links.nth(i).getAttribute('href'))!, page.url()).searchParams.get('due')).toBe(key);
  }
  const details = page.getByRole('button', { name: /جزئیات سررسیدها/ });
  await insideCard(details, 1);
  await details.click();
  await insideCard(page.getByRole('link', { name: /^دفتر (چک‌ها|دریافتنی‌ها)$/ }), 2);
  await details.click();
  await expect(details).toHaveAttribute('aria-expanded', 'false');
});

test('each report category opens its own edit and new type forms', async ({ page }) => {
  const categories = ['رویدادهای روزانه', 'گزارش ورود و خروج وسایل نقلیه', 'بررسی محوطه']
    .map((name, i) => ({ id: `category-${i}`, name, displayOrder: i, isActive: true, useReportTypes: true }));
  const types = categories.map(({ id, name }) => ({
    id: `type-${id}`, categoryId: id, name: `ثبت ${name}`, isActive: true, displayOrder: 1,
  }));
  await page.route('**/api/security/instant-report-**', route => route.fulfill({ json: {
    success: true, data: route.request().url().includes('categories') ? categories : types,
  } }));
  await page.goto('/dashboard/security/settings/report-structure');
  await zoom(page);
  await insideCard(page.getByRole('button', { name: /^(ویرایش|نوع جدید)$/ }), 9);
  const dialog = page.getByRole('dialog');
  for (const { id, name } of categories) {
    const group = page.getByRole('group', { name: `عملیات دستهٔ ${name}` });
    await group.getByRole('button', { name: 'ویرایش' }).click();
    await expect(dialog.locator('input').first()).toHaveValue(name);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await group.getByRole('button', { name: 'نوع جدید' }).click();
    await expect(dialog.locator('select')).toHaveValue(id);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByRole('group', { name: `نوع گزارش ثبت ${name}` }).getByRole('button').click();
    await expect(dialog.locator('input').first()).toHaveValue(`ثبت ${name}`);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

test('overnight shift dates and actual end remain separate from status when collapsed', async ({ page }) => {
  const shifts = ['COMPLETED', 'FORCE_CLOSED'].map(status => ({
    id: status, startsAt: '2026-12-27T09:00:00Z', endsAt: '2026-12-28T02:00:00Z',
    session: { status, endedAt: '2026-12-28T02:09:00Z', logEntries: [] },
  }));
  await page.route('**/api/security/reports/security-personnel/sample/shift-history**', route =>
    route.fulfill({ json: { success: true, data: { shifts } } }));
  await page.goto('/dashboard/security/reports/sample');
  await zoom(page);
  const rows = page.getByRole('button', { name: /پایان واقعی/ });
  await insideCard(rows, 2);
  for (const row of await rows.all()) {
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    await expect(row).toContainText(/1405\/10\/06.*12:30.*تا.*1405\/10\/07.*05:30.*پایان واقعی.*05:39/);
    expect(await row.evaluate(item => {
      const [range, status] = Array.from(item.children, child => child.getBoundingClientRect());
      return range.bottom <= status.top || status.right <= range.left;
    })).toBe(true);
    await row.press('Enter');
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('خط زمانی', { exact: true })).toBeVisible();
    await row.press('Space');
    await expect(row).toHaveAttribute('aria-expanded', 'false');
  }
});
