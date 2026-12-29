import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test.beforeEach(async ({ page }) => {
  await loginAsAdmin(page);
  await page.setViewportSize({ width: 390, height: 844 });
});

test('generated files are downloadable only after a successful response', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/dashboard/admin/reports');
  const reports = page.getByRole('article');
  await expect(reports).toHaveCount(4);
  for (const [index, format] of ['pdf', 'xlsx', 'pdf', 'pdf'].entries()) {
    const row = reports.nth(index);
    const download = row.getByRole('button', { name: 'دانلود', exact: true });
    await expect(download).toBeDisabled();
    await row.getByRole('button', { name: 'تولید گزارش' }).click();
    await expect(download).toBeEnabled({ timeout: 45_000 });
    const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
    expect(file.suggestedFilename()).toMatch(new RegExp(`\\.${format}$`));
    const bytes = await readFile(await file.path());
    expect(bytes.subarray(0, format === 'pdf' ? 5 : 4).toString()).toBe(format === 'pdf' ? '%PDF-' : 'PK\x03\x04');
  }

  await page.route('**/api/dashboard/admin/reports/activity.pdf', route =>
    route.fulfill({ contentType: 'application/pdf', body: 'invalid' }));
  const activity = reports.first();
  await activity.getByRole('button', { name: 'تولید گزارش' }).click();
  await expect(activity.getByRole('alert')).toBeVisible();
  await expect(activity.getByRole('button', { name: 'دانلود' })).toBeDisabled();
  await expect(activity).not.toContainText('بایت');
});

test('all six quick options invoke the matching report with the right period', async ({ page }) => {
  await page.goto('/dashboard/admin/reports');
  const jobs = [
    ['گزارش فعالیت کاربران', '/dashboard/admin/reports/activity.pdf', ''],
    ['گزارش خلاصه قراردادها', '/sales/reports/export.xlsx', 'month'],
    ['گزارش مالی', '/sales/reports/export.pdf', 'month'],
    ['گزارش روزانه', '/sales/reports/export.pdf', 'today'],
    ['گزارش هفتگی', '/sales/reports/export.pdf', 'week'],
    ['گزارش ماهانه', '/sales/reports/export.pdf', 'month'],
  ];
  for (const [label, path, period] of jobs) {
    await page.route(`**/api${path}`, route => route.fulfill({ status: 503 }), { times: 1 });
    const [request] = await Promise.all([
      page.waitForRequest(`**/api${path}`),
      page.getByRole('button', { name: new RegExp(`^${label}`) }).click(),
    ]);
    if (period) expect(request.postDataJSON().filters.period).toBe(period);
    const result = page.getByRole('region', { name: 'خروجی سریع' });
    await expect(result.getByRole('alert')).toBeVisible();
    await expect(result.getByRole('button', { name: 'دانلود' })).toBeDisabled();
  }
});

test('settings preview cannot claim to save or keep edits after reset', async ({ page }) => {
  await page.goto('/dashboard/admin/settings');
  await expect(page.getByText(/تغییرات ذخیره نمی‌شوند/)).toBeVisible();
  const field = page.getByRole('textbox').first();
  const initial = await field.inputValue();
  await field.fill('Temporary preview');
  await expect(page.getByRole('button', { name: /ذخیره/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'بازنشانی مقادیر نمونه' }).click();
  await expect(field).toHaveValue(initial);
  await expect(page.getByText(/با موفقیت ذخیره شد/)).toHaveCount(0);
});

test('security distinguishes missing data from a successful empty snapshot', async ({ page }) => {
  const endpoint = '**/api/dashboard/admin/security';
  await page.route(endpoint, route => route.fulfill({ status: 503 }), { times: 1 });
  await page.goto('/dashboard/admin/security');
  await expect(page.getByText('اطلاعات امنیتی در دسترس نیست.')).toBeVisible();
  await expect(page.getByText('ورودهای موفق', { exact: true })).toHaveCount(0);
  await page.route(endpoint, route => route.fulfill({ json: { success: true, data: {
    asOf: new Date().toISOString(), total: 0, logs: [],
    stats: { successfulLogins: 0, failedLogins: 0, alerts: 0, activeUsers: 1 },
  } } }), { times: 1 });
  await page.getByRole('button', { name: 'تلاش مجدد' }).click();
  await expect(page.getByText('در ۲۴ ساعت گذشته رخدادی ثبت نشده است.')).toBeVisible();
  await expect(page.getByText('ورودهای موفق', { exact: true })).toBeVisible();
});
