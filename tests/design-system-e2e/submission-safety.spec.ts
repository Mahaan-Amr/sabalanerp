import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test('discount inputs have labels and deleting a range requires an explicit choice', async ({ page }) => {
  await loginAsAdmin(page);
  const rows = [
    { id: 'one', minAmount: 0, maxAmount: 2000000, maxDiscountPercent: 8, isActive: true },
    { id: 'two', minAmount: 2000000, maxAmount: null, maxDiscountPercent: 12, isActive: true },
  ];
  const deleted: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/sales/discount-ranges**', async route => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: { success: true, data: rows } });
    if (req.method() !== 'DELETE') return route.abort();
    deleted.push(new URL(req.url()).pathname);
    await gate;
    rows.pop();
    await route.fulfill({ json: { success: true } });
  });
  await page.goto('/dashboard/admin/discount-settings');
  for (const name of ['از مبلغ (تومان)', 'تا مبلغ (اختیاری)', 'حداکثر درصد تخفیف']) {
    await page.getByText(name, { exact: true }).click();
    await expect(page.getByLabel(name)).toBeFocused();
  }
  const triggers = page.getByRole('button', { name: 'حذف', exact: true });
  const dialog = page.getByRole('dialog');
  await triggers.first().click();
  await dialog.getByRole('button', { name: 'انصراف' }).click();
  await expect(dialog).toHaveCount(0);
  expect(deleted).toEqual([]);
  await triggers.last().click();
  await expect(dialog).toContainText('بدون سقف');
  const confirm = dialog.getByRole('button', { name: 'تأیید حذف' });
  await confirm.evaluate(button => { if (button instanceof HTMLButtonElement) { button.click(); button.click(); } });
  await expect(dialog).toHaveAttribute('aria-busy', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  release();
  await expect(triggers).toHaveCount(1);
  expect(deleted).toEqual(['/api/sales/discount-ranges/two']);
});

test('click and Enter validate the same password form before submitting', async ({ page }) => {
  await loginAsAdmin(page);
  let count = 0;
  await page.route('**/api/auth/change-password', route => {
    count++;
    return route.fulfill({ status: 400, json: { success: false, error: 'Current password is incorrect' } });
  });
  await page.goto('/change-password');
  const fields = page.locator('input[type=password]');
  await fields.nth(1).fill('example-only-2026');
  await fields.last().fill('example-only-2026');
  await page.getByRole('button', { name: 'ثبت رمز جدید' }).click();
  await expect(fields.first()).toHaveAttribute('aria-invalid', 'true');
  await fields.last().press('Enter');
  await expect(fields.first()).toBeFocused();
  expect(count).toBe(0);
  await fields.first().fill('example-current');
  await fields.last().press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();
  expect(count).toBe(1);
});

test('an uncertain receipt is never classified as a rejected code or retried automatically', async ({ page }) => {
  let count = 0;
  await page.route('**/api/public/delivery-receipts/verify', route => {
    count++;
    if (count === 1) return route.abort('failed');
    if (count === 2) return route.fulfill({ status: 503, json: { confirmed: false } });
    return route.fulfill({ json: { confirmed: 'false' } });
  });
  await page.goto('/delivery-receipt');
  const field = page.getByLabel('کد تحویل');
  await field.fill('۰۱۲۳۴۵۶');
  await expect(field).toHaveAccessibleDescription(/۶.*۸/);
  await expect(page.getByRole('button', { name: 'ثبت رسید' })).toBeDisabled();
  for (const [index, code] of ['۰۱۲۳۴۵', '12345678', '۱۲۳۴۵۶'].entries()) {
    await field.fill(code);
    await field.press('Enter');
    await expect(page.getByText(/نتیجهٔ ثبت رسید مشخص نیست/)).toBeVisible();
    await expect(page.getByText(/کد معتبر نیست|رسید تحویل ثبت شد/)).toHaveCount(0);
    expect(count).toBe(index + 1);
  }
});
