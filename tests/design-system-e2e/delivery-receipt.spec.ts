import { expect, test } from '@playwright/test';

test('a driver records delivery on the public page with only the buyer code', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const submitted: unknown[] = [];
  await page.route('**/api/public/delivery-receipts/verify', async route => {
    expect(route.request().method()).toBe('POST');
    submitted.push(route.request().postDataJSON());
    if (submitted.length === 1) return route.fulfill({ status: 400, json: { confirmed: false } });
    return route.fulfill({ json: { confirmed: true } });
  });

  await page.goto('/delivery-receipt');
  await expect(page.getByRole('heading', { name: 'رسید تحویل محموله' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/delivery-receipt');
  await expect(page.getByRole('textbox')).toHaveCount(1);
  const code = page.getByRole('textbox', { name: 'کد تحویل' });
  const submit = page.getByRole('button', { name: 'ثبت رسید' });
  await expect(submit).toBeDisabled();
  await code.fill('۰۱۲۳۴');
  await expect(submit).toBeDisabled();
  await code.fill('۰۱۲۳۴۵۶۷');
  await submit.click();
  await expect(page.getByText('کد معتبر نیست. کد تحویل را بررسی کنید.')).toBeVisible();
  await code.fill('٠١٢٣٤٥');
  await code.press('Enter');
  await expect(page.getByText('رسید تحویل ثبت شد.')).toBeVisible();
  expect(submitted).toEqual([{ code: '01234567' }, { code: '012345' }]);
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByText(/فاکتور|نام خریدار|شماره موبایل/)).toHaveCount(0);
});
