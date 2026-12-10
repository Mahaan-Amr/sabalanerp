import { expect, test } from '@playwright/test';
import { installAccountingSessionFixture } from '../accounting-ledger-e2e/support/accountingSessionFixture';

test('settings preserve the uncertain edit until refresh and clear private fields on access denial', async ({ page }) => {
  await installAccountingSessionFixture(page);
  let denied = false;
  let writes = 0;
  await page.route('**/api/accounting/settings', route => {
    if (denied) return route.fulfill({ status: 403, json: { success: false } });
    if (route.request().method() === 'PUT') {
      writes++;
      return route.fulfill({ status: 503, json: { success: false } });
    }
    return route.fulfill({ json: { success: true, data: {
      branchCode: '123', actionAvailability: { edit: { enabled: true } },
    } } });
  });
  await page.goto('/dashboard/accounting/settings');
  const code = page.getByRole('textbox', { name: 'کد شعبه' });
  await expect(code).toHaveValue('123');
  await code.fill('456');
  await page.getByRole('button', { name: 'ذخیره', exact: true }).click();
  await expect(page.getByText(/ذخیره تنظیمات تأیید نشد/)).toBeVisible();
  await expect(code).toHaveValue('456');
  await expect(code).toBeDisabled();
  expect(writes).toBe(1);
  denied = true;
  await page.getByRole('button', { name: 'به‌روزرسانی', exact: true }).click();
  await expect(page.getByText(/دریافت تنظیمات حسابداری ناموفق بود/)).toBeVisible();
  await expect(code).toHaveCount(0);
});
