import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test('an exited loading shows the corrected length after saving the reason', async ({ page }) => {
  await loginAsAdmin(page);
  const id = 'measurement-fixture';
  const reason = 'اصلاح واحد مطابق برگه بارگیری';
  let corrected = false;
  await page.route('**/api/dashboard/action-availability**', route =>
    route.fulfill({ json: { success: true, data: { CREATE_CORRECTION: { enabled: true } } } }));
  await page.route(`**/api/logistics/loadings/${id}`, route => route.fulfill({ json: {
    success: true, data: {
      id, loadingNumber: 'L-20261130-0088', status: 'FINALIZED',
      lines: [{ id: 'line', productRowId: 'stone', quantity: '95.8', unit: 'squareMeter',
        productSnapshot: { name: 'سنگ گرانیت' }, sourceContract: { contractNumber: '101200' } }],
      measurementCorrections: corrected ? [{ productRowId: 'stone', quantity: '95.8', unit: 'meter', reason }] : [],
      measurementCorrectableRows: ['stone'],
    },
  } }));
  await page.route(`**/api/logistics/loadings/${id}/sales-invoices`, route =>
    route.fulfill({ json: { success: true, data: { invoices: [], ready: false } } }));
  await page.route(`**/api/logistics/loadings/${id}/measurement-corrections`, route => {
    expect(route.request().postDataJSON()).toEqual({ productRowId: 'stone', expectedQuantity: '95.8', reason });
    corrected = true;
    return route.fulfill({ json: { success: true } });
  });

  await page.goto(`/dashboard/logistics/loadings/${id}`);
  await page.getByRole('button', { name: 'اقلام بارگیری', exact: true }).click();
  await expect(page.getByText(/متر مربع/)).toBeVisible();
  await page.getByRole('button', { name: 'اصلاح مدیریتی واحد' }).click();
  const dialog = page.getByRole('dialog', { name: 'اصلاح مدیریتی واحد' });
  await expect(dialog.getByRole('button', { name: 'ثبت اصلاح واحد' })).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'دلیل اصلاح' }).fill(reason);
  await dialog.getByRole('button', { name: 'ثبت اصلاح واحد' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/متر طول/)).toBeVisible();
  await expect(page.getByText(reason, { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'اصلاح مدیریتی واحد' })).toHaveCount(0);
});
