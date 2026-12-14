import { expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, loginAsAdmin, setTheme, setViewportAndZoom } from './support/design-system';

test('admin can filter logistics reports and download both PDF views', async ({ page, request }, testInfo) => {
  const anonymous = await request.get('/api/logistics/reports/export.pdf');
  expect(anonymous.status()).toBe(401);

  await loginAsAdmin(page);
  await page.goto('/dashboard/logistics');
  await page.getByRole('link', { name: 'گزارش‌های لجستیک' }).click();
  await expect(page.getByRole('heading', { name: 'خلاصه تعهدها' })).toBeVisible();

  const response = await page.request.get('/api/logistics/reports');
  expect(response.ok()).toBe(true);
  const { data } = await response.json();
  expect(data.rows.length).toBeGreaterThan(0);

  const verifyReportLayout = async (label: string) => {
    for (const width of [1440, 390]) {
      await setViewportAndZoom(page, { width, height: 900 });
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        await expect(page.locator('[data-dashboard-main] .sds-glass-workflow')).toBeVisible();
        await assertNoHorizontalOverflow(page);
        await page.screenshot({ path: testInfo.outputPath(`${label}-${width}-${theme}.png`) });
      }
    }
  };
  await verifyReportLayout('report-register');
  await setTheme(page, 'dark');
  await page.getByRole('button', { name: 'فیلترها', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'فیلترهای گزارش' });
  await expect(panel).toBeVisible();
  await panel.getByRole('textbox', { name: 'معدن', exact: true }).fill('logistics-no-matching-mine');
  await panel.getByRole('button', { name: 'اعمال فیلترها', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByText('قلم منطبق پیدا نشد.')).toBeVisible();
  await page.getByRole('button', { name: /حذف معدن/ }).click();
  await expect(page.getByText('قلم منطبق پیدا نشد.')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);

  const shipped = await page.request.get('/api/logistics/reports?sort=shipped');
  expect(shipped.ok()).toBe(true);
  const shippedRows = (await shipped.json()).data.rows;
  const row = shippedRows.find((candidate: { shipped: string | null }) => Number(candidate.shipped) > 0) || data.rows[0];
  await page.getByRole('textbox', { name: 'جست‌وجو', exact: true }).fill(row.contract.number);
  await page.getByRole('button', { name: 'جست‌وجو', exact: true }).click();
  await page.getByText('قراردادها', { exact: true }).filter({ visible: true }).click();
  const contract = page.getByRole('button', { name: row.contract.number, exact: true }).first();
  await expect(contract).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'PDF گزارش' }).click();
  const summaryPdf = await download;
  expect(summaryPdf.suggestedFilename()).toBe('logistics-report.pdf');
  await summaryPdf.saveAs(testInfo.outputPath('logistics-report.pdf'));

  await contract.click();
  await expect(page.getByRole('heading', { name: 'اقلام قرارداد', exact: true })).toBeVisible();
  await page.getByText('سوابق خروج و اصلاحات', { exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole('heading', { name: 'سوابق خروج و اصلاحات', exact: true })).toBeVisible();
  await verifyReportLayout('report-contract');
  const detailDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'PDF قرارداد' }).click();
  const detailPdf = await detailDownload;
  expect(detailPdf.suggestedFilename()).toBe('logistics-contract.pdf');
  await detailPdf.saveAs(testInfo.outputPath('logistics-contract.pdf'));
});
