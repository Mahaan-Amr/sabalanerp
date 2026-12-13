import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test('Accounting shows the outcome of each driver departure for a shared invoice', async ({ page }) => {
  await loginAsAdmin(page);
  let phone = '09120000545';
  await page.route('**/api/accounting/driver-distribution/receipt-first', route => route.fulfill({ json: { data: {
    status: 'PENDING', confirmationPhone: phone,
    deliveryStatus: phone === '09120000545' ? 'EXPIRED' : 'PENDING',
    recoveries: [],
  } } }));
  await page.route('**/api/accounting/driver-distribution/receipt-first/correct-phone', route => {
    if (route.request().postDataJSON().phoneNumber === '0912') {
      return route.fulfill({ status: 400, json: { error: 'شمارهٔ همراه خریدار معتبر نیست.' } });
    }
    expect(route.request().postDataJSON()).toEqual({ phoneNumber: '09351110066' });
    phone = '09351110066';
    return route.fulfill({ json: { data: { status: 'PENDING' } } });
  });
  await page.route('**/api/accounting/driver-distribution', route => route.fulfill({ json: { data: {
    nextCursor: null,
    rows: [
      { id: 'exit:1', receiptId: 'receipt-first', driverName: 'راننده اول', customerName: 'مشتری آزمون', projectName: 'پروژه آزمون',
        occurredAt: '2026-12-10T09:00:00.000Z', salesInvoiceNumber: '10152', buyerConfirmed: false, returned: false },
      { id: 'exit:2', driverName: 'راننده دوم', customerName: 'مشتری آزمون', projectName: 'پروژه آزمون',
        occurredAt: '2026-12-10T09:30:00.000Z', salesInvoiceNumber: '10152', buyerConfirmed: true, returned: false },
      { id: 'exit:3', driverName: 'راننده سوم', customerName: 'مشتری آزمون', projectName: 'پروژه آزمون',
        occurredAt: '2026-12-10T10:00:00.000Z', salesInvoiceNumber: '10152', buyerConfirmed: false, returned: true },
    ],
  } } }));
  await page.goto('/dashboard/accounting/dispatch');
  await page.getByRole('button', { name: 'توزیع رانندگان', exact: true }).click({ timeout: 10_000 });

  const row = (name: string) => page.getByRole('row', { name: new RegExp(name) });
  await expect(page.getByRole('columnheader', { name: 'تأیید خریدار' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'برگشت خورده' })).toBeVisible();
  await expect(row('راننده اول').getByText('مشتری آزمون')).toBeVisible();
  await expect(row('راننده دوم').getByText('پروژه آزمون')).toBeVisible();
  for (const name of ['راننده اول', 'راننده دوم', 'راننده سوم']) {
    await expect(row(name).getByText('10152', { exact: true })).toBeVisible();
  }
  await expect(row('راننده اول').locator('time')).toHaveAttribute('datetime', '2026-12-10T09:00:00.000Z');
  await expect(row('راننده دوم').locator('time')).toHaveAttribute('datetime', '2026-12-10T09:30:00.000Z');
  await expect(row('راننده اول').getByRole('img')).toHaveCount(0);
  await expect(row('راننده دوم').getByRole('img', { name: 'تأیید خریدار' })).toBeVisible();
  await expect(row('راننده سوم').getByRole('img', { name: 'برگشت خورده' })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  const card = page.getByRole('listitem').filter({ hasText: 'راننده دوم' });
  await expect(card).toBeVisible();
  await expect(card.getByRole('img', { name: 'تأیید خریدار' })).toBeVisible();
  const firstCard = page.getByRole('listitem').filter({ hasText: 'راننده اول' });
  await firstCard.getByRole('button', { name: 'جزئیات رسید', exact: true }).click();
  const detail = page.getByRole('dialog', { name: 'جزئیات رسید تحویل' });
  await expect(detail.getByText('کد منقضی شده')).toBeVisible();
  const correct = detail.getByRole('button', { name: 'اصلاح شماره و ارسال کد' });
  await expect(correct).toBeDisabled();
  const correctedPhone = detail.getByLabel('شمارهٔ تازهٔ خریدار');
  await correctedPhone.fill('0912');
  await correct.click();
  await expect(correctedPhone).toHaveAttribute('aria-invalid', 'true');
  await expect(correctedPhone).toHaveAccessibleDescription(/شمارهٔ همراه خریدار معتبر نیست/);
  await correctedPhone.fill('09351110066');
  await correct.click();
  await expect(detail.getByText('پیامک در صف ارسال قرار گرفت.')).toBeVisible();
  await expect(detail.getByText('09351110066')).toBeVisible();
});
