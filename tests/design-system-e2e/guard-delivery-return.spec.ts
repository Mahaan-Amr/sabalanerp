import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test('Guard history confirms full return and reopens its exact departure at mobile width', async ({ page }) => {
  let status: 'PENDING' | 'RETURNED' | 'CONFIRMED' = 'PENDING';
  let outcomeVersion = 0;
  let conflict = false;
  const commands: string[] = [];
  await page.route('**/api/security/canonical-driver-queue**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/admission-options')) {
      return route.fulfill({ json: { success: true, data: { internalAssignments: [], externalDrivers: [], externalVehicles: [] } } });
    }
    const history = url.searchParams.get('history') === 'true';
    return route.fulfill({ json: {
      success: true,
      data: history ? [{
        id: 'manager-past-turn', status: 'VOIDED', driverSource: 'EXTERNAL', admittedAt: '2026-12-13T08:00:00Z',
        admissionSnapshot: { driver: { firstName: 'راننده', lastName: 'آزمون' }, plate: { plate: '12 ب 345 ایران 67' } },
        deliveryReceipts: [{
          receiptId: 'target-receipt', source: 'PHYSICAL', exitId: 'recorded-exit', occurredAt: '2026-12-13T09:00:00Z',
          status, outcomeVersion, canReturn: status === 'PENDING', canReopen: status === 'RETURNED', canRecover: status === 'PENDING',
        }],
      }] : [],
      pagination: { page: 1, total: history ? 1 : 0, pageSize: 10 },
    } });
  });
  await page.route('**/api/security/vehicle-movements**', route => route.fulfill({ json: { success: true, data: [] } }));
  await page.route('**/api/security/delivery-receipts/target-receipt/*', async route => {
    const action = new URL(route.request().url()).pathname.split('/').at(-1)!;
    if (action === 'resend') {
      expect(route.request().postDataJSON()).toEqual({});
      return route.fulfill({ json: { data: { status: 'PENDING' } } });
    }
    if (action === 'verify') {
      expect(route.request().postDataJSON()).toEqual({ code: '۱۲۳۴۵۶۷۸' });
      status = 'CONFIRMED';
      return route.fulfill({ json: { success: true } });
    }
    expect(route.request().postDataJSON()).toEqual({ outcomeVersion });
    commands.push(action);
    if (conflict) return route.fulfill({ status: 409, json: { error: 'نتیجهٔ این خروج تغییر کرده است.' } });
    status = action === 'return' ? 'RETURNED' : 'PENDING';
    outcomeVersion += 1;
    return route.fulfill({ json: { success: true, data: { status, outcomeVersion } } });
  });

  await loginAsAdmin(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard/security/vehicles');
  await page.getByRole('button', { name: 'سوابق تردد', exact: true }).click();
  const openReturn = page.getByRole('button', { name: 'برگشت بار', exact: true });
  await openReturn.click();
  const returnSheet = page.getByRole('dialog', { name: 'ثبت برگشت کامل بار' });
  await expect(returnSheet.getByText(/همهٔ بار این خروج/)).toBeVisible();
  expect(commands).toEqual([]);
  await returnSheet.getByRole('button', { name: 'برگشت بار', exact: true }).click();
  await expect(page.getByText('برگشت خورده', { exact: true })).toBeVisible();
  await expect(openReturn).toHaveCount(0);

  await page.getByRole('button', { name: 'اصلاح برگشت بار', exact: true }).click();
  const reopenSheet = page.getByRole('dialog', { name: 'اصلاح برگشت بار' });
  await expect(reopenSheet.getByText(/پذیرش‌های قبلی/)).toBeVisible();
  await reopenSheet.getByRole('button', { name: 'بازگشایی خروج', exact: true }).click();
  await expect(openReturn).toBeVisible();
  expect(commands).toEqual(['return', 'reopen']);

  conflict = true;
  await openReturn.click();
  const submitReturn = returnSheet.getByRole('button', { name: 'برگشت بار', exact: true });
  await submitReturn.click();
  await expect(returnSheet.getByText('نتیجهٔ این خروج تغییر کرده است.')).toBeVisible();
  await expect(submitReturn).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'ارسال کد تازه', exact: true }).click();
  const resendSheet = page.getByRole('dialog', { name: 'ارسال کد تازه' });
  await resendSheet.getByRole('button', { name: 'ارسال کد', exact: true }).click();
  await expect(resendSheet.getByText('پیامک در صف ارسال قرار گرفت.')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'ثبت رسید تحویل', exact: true }).click();
  const confirmSheet = page.getByRole('dialog', { name: 'ثبت رسید تحویل' });
  const confirm = confirmSheet.getByRole('button', { name: 'ثبت رسید', exact: true });
  await expect(confirm).toBeDisabled();
  await confirmSheet.getByLabel('کد تحویل').fill('۱۲۳۴۵۶۷۸');
  await confirm.click();
  await expect(page.getByText('تأیید خریدار', { exact: true })).toBeVisible();
});
