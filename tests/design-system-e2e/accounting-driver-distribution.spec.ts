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

test('Accounting dispatch keeps every section tab visible and usable on a narrow phone', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 373, height: 854 }, isMobile: true, hasTouch: true });
  try {
    await loginAsAdmin(page);
    await page.goto('/dashboard/accounting/dispatch');
    const tabs = page.getByRole('group', { name: 'گزینه‌ها', exact: true })
      .filter({ has: page.getByRole('button', { name: 'توزیع رانندگان', exact: true }) });
    await expect(tabs).toHaveCSS('display', 'grid');
    await expect(tabs.getByRole('button')).toHaveCount(5);
    expect(await tabs.evaluate(track => {
      const rail = track.getBoundingClientRect();
      return Array.from(track.querySelectorAll('button')).every(button => {
        const rect = button.getBoundingClientRect();
        return rect.left >= rail.left && rect.right <= rail.right && button.scrollWidth <= button.clientWidth;
      });
    })).toBe(true);
    for (const label of ['ثبت مالی معوق', 'توزیع رانندگان']) {
      const button = tabs.getByRole('button', { name: label, exact: true });
      await button.tap();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
    }
  } finally { await page.close(); }
});

test('Accounting searches and filters departures from the first page', async ({ page }) => {
  await loginAsAdmin(page);
  await page.route('**/api/accounting/driver-distribution**', async route => {
    const params = new URL(route.request().url()).searchParams;
    const id = params.get('before') ? 'older' : 'newer';
    return route.fulfill({ json: { data: {
      nextCursor: params.size ? null : 'older-page',
      rows: [{ id, driverName: params.get('q') ?? 'راننده نمونه', occurredAt: '2026-12-10T09:00:00.000Z',
        buyerConfirmed: params.get('status') === 'CONFIRMED', returned: params.get('status') === 'RETURNED' }],
    } } });
  });
  const resultFor = (query: Record<string, string>) => page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/accounting/driver-distribution'
      && !url.searchParams.has('before')
      && Object.entries(query).every(([key, value]) => url.searchParams.get(key) === value);
  });

  await page.goto('/dashboard/accounting/dispatch');
  await page.getByRole('button', { name: 'توزیع رانندگان', exact: true }).click();
  await page.getByRole('button', { name: 'صفحهٔ بعد' }).click();
  await expect(page.getByRole('button', { name: 'صفحهٔ قبل' })).toBeEnabled();

  const searched = resultFor({ q: 'راننده دوم' });
  await page.getByRole('searchbox', { name: 'جست‌وجو در توزیع رانندگان' }).fill('راننده دوم');
  await searched;
  await expect(page.getByRole('row', { name: /راننده دوم/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'صفحهٔ قبل' })).toHaveCount(0);

  const search = page.getByRole('searchbox', { name: 'جست‌وجو در توزیع رانندگان' });
  const statusFilter = page.getByRole('combobox', { name: 'وضعیت تحویل', exact: true });
  for (const [status, label] of [['CONFIRMED', 'تأیید شده'], ['UNCONFIRMED', 'تأیید نشده'], ['RETURNED', 'برگشت خورده']]) {
    const filtered = resultFor({ q: 'راننده دوم', status });
    await statusFilter.click();
    await page.getByRole('option', { name: label, exact: true }).click();
    await filtered;
    await expect(search).toHaveValue('راننده دوم');
    await expect(statusFilter).toContainText(label);
  }
});
