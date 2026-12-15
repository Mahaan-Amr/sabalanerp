import { expect, test } from '@playwright/test';
import type { BuyerInvoicePresentation } from '../../frontend/src/lib/api';

test('The public details endpoint requires a valid review ticket', async ({ request }) => {
  const response = await request.post(`/api/public/sales-invoices/confirm/${'z'.repeat(22)}/details`, {
    data: { ticket: 'y'.repeat(43) },
  });
  expect(response.status()).toBe(403);
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(await response.json()).toEqual({ error: 'برای مشاهدهٔ فاکتور کد ورود معتبر لازم است.' });
});

for (const variant of ['ordinary', 'partner'] as const) {
  test(`Buyer reviews the ${variant} invoice as a standalone web page`, async ({ page }, testInfo) => {
    const ordinary = variant === 'ordinary';
    await page.setViewportSize(ordinary ? { width: 390, height: 844 } : { width: 1280, height: 850 });
    const token = 'a'.repeat(22);
    const ticket = 'b'.repeat(43);
    const heading = 'فاکتور فروش ۹';
    const product = 'سنگ تراورتن یزد';
    const invoice: BuyerInvoicePresentation = {
      invoiceNumber: '9', loadingNumber: 'L-20261129-0001', date: '۱۴۰۵/۹/۸',
      parties: [
        { title: 'مشخصات فروشنده', fields: [['نام', ordinary ? 'سنگ سبلان' : 'فروشگاه همکار']] },
        { title: 'مشخصات خریدار', fields: [['نام', 'خریدار آزمایشی']] },
        { title: 'مشخصات پروژه', fields: [['پروژه', 'پروژهٔ آزمایشی'], ['نشانی', 'نشانی آزمایشی']] },
      ],
      groups: [{ reference: 'قرارداد ۱۰۰۳۱۸', rows: [
        { title: product, fields: [['مقدار بارگیری', '۴٫۲ متر طول'], ['متر مربع', '۱٫۶۸'], ['مبلغ کل (ریال)', '۳۹٬۸۱۶٬۰۰۰']] },
        ...(ordinary ? [{ title: 'ساب لبه', fields: [['نرخ (ریال)', '۲۰٬۰۰۰']] as [string, string][] }] : []),
      ] }],
      totals: [['مبلغ پرداختنی', '۳۹٬۸۱۶٬۰۰۰']],
      transport: ordinary ? [{ title: 'راننده آزمایشی', fields: [['شماره بارنامه', '۱۷']] }] : undefined,
      terms: ordinary ? ['هزینهٔ ارسال بار بر عهدهٔ خریدار می‌باشد.'] : undefined,
    };
    let verified = false;
    let requestedPdf = false;
    let decision: Record<string, unknown> | undefined;
    await page.route(`**/api/public/sales-invoices/confirm/${token}**`, async route => {
      const request = route.request();
      const action = new URL(request.url()).pathname.split('/').at(-1);
      if (action === token) return route.fulfill({ json: {
        invoiceNumber: '9', maskedPhone: '۰۹۱۲••••۸۵', resendAt: '2026-01-01T00:00:00Z', status: 'PENDING',
      } });
      if (action === 'verify') {
        expect(request.postDataJSON()).toEqual({ code: '123456' });
        verified = true;
        return route.fulfill({ json: { ticket } });
      }
      if (action === 'details') {
        expect(verified).toBe(true);
        expect(request.postDataJSON()).toEqual({ ticket });
        return route.fulfill({ json: invoice });
      }
      if (action === 'decision') {
        decision = request.postDataJSON();
        return route.fulfill({ json: { saved: true } });
      }
      if (action === 'pdf') {
        requestedPdf = true;
        expect(request.postDataJSON()).toEqual({ ticket });
        return route.fulfill({ contentType: 'application/pdf',
          headers: { 'content-disposition': 'attachment; filename="buyer-invoice.pdf"' }, body: '%PDF-1.4\n%%EOF' });
      }
      await route.abort();
    });
    await page.goto(`/f/${token}`);
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    await expect(page.getByText(product, { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'دانلود PDF فاکتور' })).toHaveCount(0);
    await page.getByRole('textbox', { name: 'کد پیامکی' }).fill('۱۲۳۴۵۶');
    await page.getByRole('button', { name: 'مشاهده فاکتور' }).click();
    await expect(page.getByRole('heading', { name: 'مشخصات کالا و خدمات' })).toBeVisible();
    await expect(page.getByRole('heading', { name: product })).toBeVisible();
    await expect(page.getByText('۱٫۶۸', { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(page.getByText('مبلغ پرداختنی', { exact: true })).toBeVisible();
    await expect(page.getByText('نشانی آزمایشی', { exact: true })).toBeVisible();
    await expect(page.getByText('در انتظار تأیید', { exact: true })).toBeVisible();
    const summaryRows = [
      ['اطلاعات فاکتور', 'جمع‌بندی مالی (ریال)'],
      ['مشخصات خریدار', 'وضعیت تأیید خریدار'],
      ['مشخصات فروشنده', 'مشخصات پروژه'],
    ];
    for (const [firstTitle, secondTitle] of summaryRows) {
      const first = await page.getByRole('heading', { name: firstTitle }).boundingBox();
      const second = await page.getByRole('heading', { name: secondTitle }).boundingBox();
      expect(first).toBeTruthy();
      expect(second).toBeTruthy();
      if (first && second) {
        if (ordinary) {
          expect(first.x).toBeCloseTo(second.x);
          expect(second.y).toBeGreaterThan(first.y);
        } else {
          expect(first.x).toBeGreaterThan(second.x);
          expect(first.y).toBeCloseTo(second.y);
        }
      }
    }
    await expect(page.locator('iframe, object, embed')).toHaveCount(0);
    expect(requestedPdf).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('invoice-layout.png'), fullPage: true });
    if (ordinary) {
      await page.getByRole('button', { name: 'مشخصات راننده و سهم بار' }).click();
      await expect(page.getByText('راننده آزمایشی')).toBeVisible();
      await page.getByRole('button', { name: 'تأیید فاکتور', exact: true }).click();
      await expect(page.getByText('تأیید فاکتور ثبت شد.')).toBeVisible();
      await expect(page.getByText('تأیید شده', { exact: true })).toBeVisible();
      expect(decision).toMatchObject({ ticket, decision: 'CONFIRM' });
    } else {
      await expect(page.getByText('فروشگاه همکار', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'اعلام مغایرت' }).click();
      await page.getByRole('textbox', { name: /شرح مغایرت/ }).fill('مقدار بارگیری نیاز به بررسی دارد.');
      await page.getByRole('button', { name: 'ثبت مغایرت' }).click();
      await expect(page.getByText('مغایرت فاکتور ثبت شد.')).toBeVisible();
      await expect(page.getByText('مغایرت ثبت شده', { exact: true })).toBeVisible();
      expect(decision).toEqual({ ticket, decision: 'DISCREPANCY', discrepancy: 'مقدار بارگیری نیاز به بررسی دارد.' });
    }
    await expect(page.getByRole('heading', { name: product })).toBeVisible();
    await expect(page.getByRole('button', { name: 'تأیید فاکتور', exact: true })).toHaveCount(0);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'دانلود PDF فاکتور' }).click();
    expect((await download).suggestedFilename()).toBe('buyer-invoice.pdf');
    expect(requestedPdf).toBe(true);
  });
}
