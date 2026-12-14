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
