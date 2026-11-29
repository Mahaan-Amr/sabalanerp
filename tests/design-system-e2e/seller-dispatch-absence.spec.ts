import { expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, loginAsAdmin } from './support/design-system';

for (const driver of ['PERSONAL_PICKUP', 'EXTERNAL'] as const) {
  test(`seller confirms a loading and retains invoice access after ${driver} authorization`, async ({ page }) => {
    await loginAsAdmin(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const now = new Date();
    await page.clock.install({ time: now });
    const resendAvailableAt = new Date(now.getTime() + 60_000).toISOString();
    let issued = false;
    let permitted = false;
    let resent = false;
    const loadingId = `qa-seller-${driver}`;
    const contractId = `qa-contract-${driver}`;
    const base = `**/api/accounting/seller-loadings/${loadingId}`;
    await page.route(base, route => route.fulfill({ json: { data: {
      loadingNumber: 'L-20261129-0001', contractId,
      context: { title: 'رسیدگی به بارگیری · قرارداد ۱۰۰۳۱۸ · خریدار نمونه', customerName: 'خریدار نمونه',
        projectName: driver === 'PERSONAL_PICKUP' ? 'پروژه نمونه' : null, projectAddress: 'نشانی تحویل نمونه', contractNumbers: ['100318'] }, canAct: !permitted, invoice: issued ? { id: 'qa-invoice', number: '۱۲۳',
        buyer: permitted ? { status: 'PENDING', smsStatus: resent ? 'PENDING' : 'SENT', resendAvailableAt } : null } : null,
      parts: [{ id: 'qa-candidate', source: driver, pickupVerified: false, driverName: 'راننده نمونه', plate: 'پلاک نمونه', vehicleType: 'کامیون',
        lines: [{ id: 'qa-line', productName: 'سنگ نمونه', contractNumber: '100318', quantity: '4.2', unit: 'meter' }], waybills: issued
        ? [{ id: 'qa-waybill', number: '۴۲', closed: permitted }] : [] }],
    } } }));
    await page.route(`${base}/issue-dispatch-documents`, route => {
      expect(route.request().postDataJSON().commandId).toBeTruthy();
      issued = true;
      return route.fulfill({ json: { success: true, data: { id: 'qa-invoice' } } });
    });
    await page.route('**/api/dispatch-confirmation/seller/waybills/qa-waybill/sessions', route => {
      if (driver === 'PERSONAL_PICKUP') permitted = true;
      return route.fulfill({ json: { data: permitted ? { authorization: { id: 'qa-permit' } } : { id: 'qa-session' } } });
    });
    await page.route('**/api/dispatch-confirmation/seller/sessions/qa-session/otp/verify', route => {
      expect(route.request().postDataJSON()).toEqual({ code: '123456' });
      permitted = true;
      return route.fulfill({ json: { data: { id: 'qa-permit' } } });
    });
    await page.route(`${base}/invoices/qa-invoice/pdf`, route => route.fulfill({
      contentType: 'application/pdf', headers: { 'content-disposition': 'attachment; filename="seller-invoice.pdf"' }, body: '%PDF-1.4\n%%EOF',
    }));
    await page.route(`${base}/invoices/qa-invoice/buyer-code/resend`, route => {
      resent = true;
      return route.fulfill({ json: { data: { queued: true } } });
    });

    await page.goto(`/dashboard/sales/duties/dispatch/${loadingId}`);
    await expect(page.getByRole('heading', { name: 'رسیدگی به بارگیری · قرارداد ۱۰۰۳۱۸ · خریدار نمونه' })).toBeVisible();
    await expect(page.getByText(/بارگیری شماره ۱/)).toBeVisible();
    await expect(page.getByText('L-20261129-0001')).toHaveCount(0);
    await expect(page.getByText('نشانی تحویل نمونه', { exact: true })).toBeVisible();
    await expect(page.getByText('سنگ نمونه', { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(page.getByText('۴٫۲ متر طول', { exact: true }).filter({ visible: true })).toBeVisible();
    if (driver === 'EXTERNAL') {
      await expect(page.getByText('راننده نمونه', { exact: true })).toBeVisible();
      await expect(page.getByText('پلاک نمونه', { exact: true })).toBeVisible();
      await expect(page.getByText('کامیون', { exact: true })).toBeVisible();
    } else {
      await expect(page.getByText('پروژه نمونه', { exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: 'تأیید بارگیری و صدور فاکتور' }).click();
    if (driver === 'EXTERNAL') {
      await page.getByRole('button', { name: 'ارسال کد راننده', exact: true }).click();
      await page.getByRole('textbox', { name: 'کد پیامکی راننده' }).fill('۱۲۳۴۵۶');
      await page.getByRole('button', { name: 'تأیید کد و صدور مجوز خروج' }).click();
    } else {
      await page.getByRole('button', { name: 'صدور مجوز خروج', exact: true }).click();
    }
    await expect(page.getByText('مجوز خروج صادر شده است.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'مشاهده فاکتور' })).toBeEnabled();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'دانلود فاکتور' }).click();
    expect((await download).suggestedFilename()).toBe('seller-invoice.pdf');
    const resend = page.getByRole('button', { name: 'ارسال مجدد پیامک تأیید خریدار' });
    await expect(resend).toBeDisabled();
    await expect(page.getByText('ارسال مجدد یک دقیقه بعد از آخرین درخواست فعال می‌شود.')).toBeVisible();
    await page.clock.fastForward(61_000);
    await expect(resend).toBeEnabled();
    await resend.click();
    await expect(page.getByText('پیامک تأیید خریدار در صف ارسال قرار گرفت.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'ارسال مجدد پیامک تأیید خریدار' })).toBeDisabled();
    await assertNoHorizontalOverflow(page);
  });
}

test('Accounting follow-up links to the financial record workflow and shows discrepancies', async ({ page }) => {
  await loginAsAdmin(page);
  await page.route('**/api/accounting/dispatch-financial-followups', route => route.fulfill({ json: { data: [
    { contractId: 'qa-standard', contractNumber: '۹۰۱', href: '/dashboard/accounting/contracts/qa-standard',
      loadings: [{ id: 'qa-loading', number: '۸۰۱' }], discrepancy: false },
    { contractId: 'qa-partner', contractNumber: '۹۰۲', href: '/dashboard/accounting/contracts/partner/qa-case',
      loadings: [{ id: 'qa-partner-loading', number: '۸۰۲' }], discrepancy: true },
  ] } }));
  await page.goto('/dashboard/accounting/dispatch');
  await page.getByText('ثبت مالی معوق', { exact: true }).click();
  await expect(page.getByRole('link', { name: 'پیگیری ثبت مالی' })).toHaveAttribute('href', '/dashboard/accounting/contracts/qa-standard');
  await expect(page.getByRole('link', { name: 'بررسی مغایرت مالی' })).toHaveAttribute('href', '/dashboard/accounting/contracts/partner/qa-case');
  await expect(page.getByText(/مبلغ یا ارز ثبت مالی/)).toBeVisible();
});
