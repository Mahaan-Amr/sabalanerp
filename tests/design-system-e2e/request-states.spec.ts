import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test.beforeEach(async ({ page }) => {
  await loginAsAdmin(page);
  await page.setViewportSize({ width: 390, height: 844 });
});

for (const [label, path, endpoint, placeholder] of [
  ['پروژه', 'crm/potential-projects', 'crm/potential-projects', 'نام پروژه، مخاطب یا توضیح'],
  ['درخواست', 'support/history', 'support-tickets', 'جست‌وجوی عنوان یا شناسه'],
]) {
  test(`${path} only shows results for the latest search`, async ({ page }) => {
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    let finish!: () => void;
    const replied = new Promise<void>(resolve => { finish = resolve; });
    const requested: string[] = [];
    await page.route(`**/api/${endpoint}?*`, async route => {
      const term = new URL(route.request().url()).searchParams.get('search') || 'نمونه';
      requested.push(term);
      if (term === 'الف') await slow;
      const row = {
        id: term, title: label + ' ' + term, status: 'NEW', suggestedPriority: 'NORMAL',
        customer: { firstName: 'مشتری', lastName: 'نمونه' }, responsibleSeller: null,
        workType: 'ساخت', createdAt: '2026-01-01', updatedAt: '2026-01-01',
      };
      await route.fulfill({ json: {
        success: true, data: [row], pagination: { page: 1, total: 1, limit: 20, pages: 1 },
      } });
      if (term === 'الف') finish();
    });
    await page.goto('/dashboard/' + path);
    const input = page.getByPlaceholder(placeholder);
    await input.fill('الف');
    await expect.poll(() => requested.includes('الف')).toBe(true);
    await input.fill('ب');
    const latest = page.getByText(label + ' ب', { exact: true }).first();
    await expect(latest).toBeVisible();
    release();
    await replied;
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(page.getByText(label + ' الف', { exact: true })).toHaveCount(0);
    await expect(latest).toBeVisible();
    await input.fill('ج');
    await expect(latest).toHaveCount(0);
    await expect(page.getByText(label + ' ج', { exact: true }).first()).toBeVisible();
  });
}

test('project list errors retry the same query before showing an empty result', async ({ page }) => {
  const calls: string[] = [];
  await page.route('**/api/crm/potential-projects?*', route => {
    calls.push(new URL(route.request().url()).search);
    if (calls.length === 1) return route.fulfill({ status: 503, json: { success: false } });
    return route.fulfill({ json: { success: true, data: [], pagination: { page: 1, pages: 0, total: 0, limit: 20 } } });
  });
  await page.goto('/dashboard/crm/potential-projects');
  await expect(page.getByRole('alert')).toBeVisible();
  const empty = page.getByText('پروژه احتمالی ثبت نشده است');
  await expect(empty).toHaveCount(0);
  await page.getByRole('button', { name: 'تلاش مجدد' }).click();
  await expect(empty).toBeVisible();
  expect(calls).toEqual([calls[0], calls[0]]);
});

test('failed hiring read replaces the accessible reduced-motion loader with retry and back', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route('**/api/hr-hiring/applications/sample', async route => {
    calls++;
    await gate;
    await route.fulfill({ status: 503, json: { success: false } });
  });
  await page.goto('/dashboard/hr/hiring/sample');
  const status = page.getByRole('status', { name: 'در حال بارگذاری' });
  await expect(status).toBeVisible();
  await expect(status.locator('[aria-hidden=true]')).toHaveCSS('animation-name', 'none');
  release();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(status).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'بازگشت', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'فهرست پرونده‌ها' })).toHaveAttribute('href', '/dashboard/hr/hiring');
  await page.getByRole('button', { name: 'تلاش مجدد' }).click();
  await expect.poll(() => calls).toBe(2);
});

test('driver lookup errors can be retried at the customer step', async ({ page }) => {
  const calls: string[] = [];
  await page.route('**/api/logistics/customers**', route => route.fulfill({ json: { success: true, data: [] } }));
  await page.route('**/api/logistics/drivers**', route => {
    calls.push(route.request().url());
    if (calls.length === 1) return route.fulfill({ status: 503, json: { success: false } });
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/dashboard/logistics/loadings/new');
  await expect(page.getByText(/دریافت فهرست رانندگان/)).toBeVisible();
  await expect(page.getByText('راننده آماده بارگیری وجود ندارد')).toHaveCount(0);
  await page.getByRole('button', { name: 'تلاش مجدد' }).click();
  await expect(page.getByText(/دریافت فهرست رانندگان/)).toHaveCount(0);
  expect(calls).toEqual([calls[0], calls[0]]);
});

test('driver refresh distinguishes an old list from a confirmed empty queue', async ({ page }) => {
  const draft = {
    id: 'sample', status: 'DRAFT', projectId: 'prj', customerId: 'cust',
    customer: { firstName: 'مشتری', lastName: 'آزمایشی' }, project: { projectName: 'پروژه نمونه' },
    lines: [{
      id: 'ln', productId: 'example', sourceContractItemId: 'item', sourceContractId: 'sample',
      sourceSnapshot: { contractNumber: 'TEST-101', contractedQuantity: 10 },
      quantity: 1, unit: 'SQUARE_METER', productSnapshot: { name: 'سنگ نمونه' },
    }],
  };
  const driver = {
    id: 'turn1', firstName: 'راننده', lastName: 'نمونه', vehicleType: 'کامیون', source: 'INTERNAL',
    queueStatus: 'ENTERED_LOADING_AREA', canonicalQueueStatus: 'ENTERED_LOADING_AREA',
  };
  for (const [url, data] of Object.entries({
    'customers**': [], 'loadings/sample': draft, 'projects/prj/remaining': { project: draft.project, groups: [] },
  })) {
    await page.route('**/api/logistics/' + url, route => route.fulfill({ json: { success: true, data } }));
  }
  let state = 'ready';
  await page.route('**/api/logistics/drivers**', route => {
    expect(new URL(route.request().url()).searchParams.get('loadingId')).toBe('sample');
    if (state === 'fail') return route.fulfill({ status: 503, json: { success: false } });
    return route.fulfill({ json: { success: true, data: state === 'empty' ? [] : [driver] } });
  });
  await page.goto('/dashboard/logistics/loadings/new?draftId=sample');
  const card = page.getByRole('button', { name: /راننده نمونه/ });
  const empty = page.getByText('راننده آماده بارگیری وجود ندارد');
  await expect(card).toBeEnabled();
  state = 'fail';
  await page.getByRole('button', { name: 'به‌روزرسانی', exact: true }).click();
  await expect(page.getByText(/آخرین دریافت موفق/)).toBeVisible();
  await expect(card).toBeDisabled();
  await expect(empty).toHaveCount(0);
  state = 'empty';
  await page.getByRole('button', { name: 'تلاش مجدد' }).click();
  await expect(empty).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(page.getByText(/آخرین دریافت موفق/)).toHaveCount(0);
});
