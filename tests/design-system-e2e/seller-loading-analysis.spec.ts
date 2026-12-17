import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { loginAsAdmin } from './support/design-system';

test('seller loading analysis uses the same quantities and PDF on Logistics and Sales', async ({ page }) => {
  await loginAsAdmin(page);
  const routes = ['logistics', 'sales'] as const;
  const reports = [];
  for (const workspace of routes) {
    await page.goto(`/dashboard/${workspace}/reports`);
    if (workspace === 'sales') await page.getByRole('button', { name: 'اقدامات بیشتر', exact: true }).click();
    await page.getByRole('link', { name: 'تحلیل بارگیری فروشندگان', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'تحلیل بارگیری فروشندگان' })).toBeVisible();
    await expect(page.getByText('جمع یکتای کل', { exact: true }).filter({ visible: true })).toBeVisible();
    const response = await page.request.get(`/api/${workspace}/reports/seller-loadings?from=2026-10-01&to=2026-12-15`);
    expect(response.ok()).toBe(true);
    reports.push((await response.json()).data.totals);
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'PDF تحلیل', exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('seller-loading-analysis.pdf');
    const file = await download.path();
    expect((await readFile(file)).subarray(0, 5).toString()).toBe('%PDF-');
  }
  expect(reports[0]).toEqual(reports[1]);
});

test('seller details open in a bottom sheet and return focus to the report', async ({ page }) => {
  await loginAsAdmin(page);
  await page.route('**/api/logistics/reports/seller-loadings?*', async route => {
    const url = new URL(route.request().url());
    url.searchParams.set('from', '2026-10-01');
    url.searchParams.set('to', '2026-12-15');
    await route.continue({ url: url.href });
  });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/dashboard/logistics/reports/seller-loadings');
    const section = page.locator('.sds-card').filter({
      has: page.getByRole('heading', { name: 'فروشنده‌ها', exact: true }),
    }).last();
    const seller = section.locator('button[aria-haspopup="dialog"]').filter({ visible: true }).first();
    await expect(seller).toBeVisible();
    await seller.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    await seller.click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('button', { name: 'نوع سنگ', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => {
      const bounds = await sheet.boundingBox();
      return bounds ? Math.abs(844 - bounds.y - bounds.height) : Infinity;
    }).toBeLessThan(24);
    const activeRecord = () => sheet.locator('table button, [role="listitem"] button').filter({ visible: true }).first();
    await activeRecord().click();
    await expect(sheet.getByRole('button', { name: 'محصولات', exact: true })).toBeFocused();
    await activeRecord().click();
    await expect(sheet.getByRole('button', { name: 'سوابق خروج', exact: true })).toBeFocused();
    await expect(sheet.getByText('شماره بارگیری', { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(seller).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
  }
});
