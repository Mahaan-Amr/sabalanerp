import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

for (const scenario of [
  { title: 'offers managerial past-exit registration before delivery receipts activate', effectiveAt: null, seconds: '۰۷', issuedAt: '2026-12-08T13:29:40Z', expectedAt: '2026-12-09T05:30:07.000Z', notifyBuyer: false },
  { title: 'lets the manager opt in to a delivery code for an eligible past exit', effectiveAt: '2026-12-09T05:30:07.125Z', seconds: '۰۷٫۱۲۵', issuedAt: '2026-12-09T05:30:07.125Z', expectedAt: '2026-12-09T05:30:07.125Z', notifyBuyer: true },
]) test(`a cancelled loading shows its canonical driver and ${scenario.title}`, async ({ page }) => {
  await loginAsAdmin(page);
  await page.clock.setFixedTime(new Date('2026-12-09T06:00:00Z'));
  const loading = {
    id: 'manager-past-exit-loading', loadingNumber: 'L-20261208-0011', status: 'CANCELLED', sourceKind: 'SALES_CONTRACT',
    customerName: 'مشتری آزمون', projectName: 'پروژه آزمون', loadingDate: '2026-12-08T13:29:00Z',
    lineCount: 1, correctionCount: 0, driverSnapshot: null, drivers: [], lines: [],
    customer: { firstName: 'مشتری', lastName: 'آزمون' },
    canonicalAllocationRevisions: [{
      queueTurnId: 'original-guard-turn', revisionNumber: 1,
      queueTurn: { admissionSnapshot: { driver: { firstName: 'شهرام', lastName: 'قاسمی' } } },
    }],
  };
  await page.route('**/api/logistics/loadings', route => route.fulfill({ json: { success: true, data: [loading] } }));
  await page.route(`**/api/logistics/loadings/${loading.id}`, route => route.fulfill({ json: { success: true, data: loading } }));
  const pastExitRoute = `**/api/logistics/loadings/${loading.id}/past-exit`;
  await page.route(pastExitRoute, route => route.fulfill({
    json: route.request().method() === 'POST' ? { success: true, data: { id: 'managerial-exit' } } : { success: true, data: [
      { id: 'original-waybill', number: '144', issuedAt: scenario.issuedAt, voidedAt: '2026-12-09T05:55:12Z', driverName: 'شهرام قاسمی',
        pickup: false, deliveryReceiptsEffectiveAt: scenario.effectiveAt },
    ] },
  }));
  await page.goto('/dashboard/logistics/loadings');
  const row = page.locator('tbody tr').filter({ hasText: 'مشتری آزمون' });
  await expect(row.getByText('شهرام قاسمی')).toBeVisible();
  await row.getByRole('link', { name: 'مشاهده', exact: true }).click();
  await page.getByRole('button', { name: 'ثبت خروج انجام‌شده', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'ثبت خروج انجام‌شده' });
  await expect(dialog.getByText('تاریخ و ساعت واقعی خروج (تهران)')).toBeVisible();
  if (!scenario.effectiveAt) {
    await expect(dialog.getByRole('checkbox', { name: 'ارسال پیامک تأیید دریافت به خریدار' })).not.toBeChecked();
  }
  const explanation = dialog.getByRole('textbox', { name: 'توضیح (اختیاری)' });
  await expect(explanation).toBeVisible();
  await expect(explanation).not.toHaveAttribute('required', /.*/);
  await expect(dialog.getByRole('button', { name: 'ثبت خروج', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: /انتخاب تاریخ|تاریخ و ساعت واقعی خروج/ }).click();
  await page.getByRole('button', { name: 'امروز', exact: true }).click();
  await page.getByRole('button', { name: 'انتخاب ساعت', exact: true }).click();
  await page.getByRole('button', { name: 'AM · قبل‌ازظهر', exact: true }).click();
  await page.getByRole('button', { name: 'ساعت 9', exact: true }).click();
  await page.getByRole('button', { name: 'دقیقه 0', exact: true }).click();
  await page.getByRole('button', { name: 'ثبت ساعت', exact: true }).click();
  await page.getByRole('button', { name: 'تأیید', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'ثانیه (اختیاری)' }).fill(scenario.seconds);
  await dialog.getByRole('combobox', { name: 'بارنامهٔ معتبر در زمان خروج' }).click();
  await page.getByRole('option', { name: /144.*شهرام قاسمی/ }).click();
  if (scenario.effectiveAt) {
    const deliveryCode = dialog.getByRole('checkbox', { name: 'ارسال کد تحویل به خریدار' });
    await expect(deliveryCode).not.toBeChecked();
    await deliveryCode.check();
  }
  const submitted = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/past-exit'));
  await dialog.getByRole('button', { name: 'ثبت خروج', exact: true }).click();
  expect((await submitted).postDataJSON()).toEqual({
    waybillId: 'original-waybill', occurredAt: scenario.expectedAt, explanation: '', notifyBuyer: scenario.notifyBuyer,
  });
  await expect(page.getByText('خروج ثبت شد.', { exact: true })).toBeVisible();
});
