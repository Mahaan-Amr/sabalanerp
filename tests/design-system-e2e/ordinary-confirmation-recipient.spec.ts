import { expect, test, type Route } from '@playwright/test';
import { loginAsAdmin, setViewportAndZoom, setTheme, assertNoHorizontalOverflow } from './support/design-system';

const id = 'qa-ordinary-confirmation-recipient';
const reply = (route: Route, data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data }) });
for (const width of [1280, 390]) test(`recipient selection, failed-send retry and pending protection at ${width}px`, async ({ page }, info) => {
  await loginAsAdmin(page);
  await setViewportAndZoom(page, { width, height: 900 });
  let canApproveSales = true;
  await page.route(`**/api/sales/contracts/${id}`, route => reply(route, {
    id, contractNumber: 'QA-RECIPIENT', titlePersian: 'قرارداد فروش سنگ', status: 'PENDING_APPROVAL',
    commercialFlowVersion: 1, commercialRevision: 1, totalAmount: 100000, currency: 'ریال',
    createdAt: '2026-10-12T00:00:00.000Z', updatedAt: '2026-10-12T00:00:00.000Z',
    customer: { id: 'qa-customer', firstName: 'مشتری', lastName: 'آزمون', customerType: 'INDIVIDUAL' },
    department: { id: 'sales', namePersian: 'فروش' },
    createdByUser: { id: 'admin', firstName: 'مدیر', lastName: 'آزمون', username: 'admin' },
    responsibleSeller: { id: 'admin', firstName: 'مدیر', lastName: 'آزمون', username: 'admin' },
    items: [], deliveries: [], payments: [],
    commercialActions: { canRenew: false, canEdit: true, canApproveSales, canSendConfirmation: true },
  }));
  await page.route(`**/api/sales/contracts/${id}/approve`, route => {
    expect(route.request().method()).toBe('PUT');
    expect(route.request().postDataJSON()).toEqual({ commercialRevision: 1 });
    canApproveSales = false;
    return reply(route, {});
  });
  await page.route('**/api/sales/reports/sellers*', route => reply(route, []));
  await page.route(`**/api/sales/contracts/${id}/cancellation-notice`, route => reply(route, null));
  let numbers = ['09120000002', '09120000004'];
  await page.route(`**/api/sales/contracts/${id}/confirmation-recipients`, route => reply(route, {
    availablePhoneNumbers: numbers, defaultPhoneNumber: numbers[0], phoneNumber: '09120000001', sessionStatus: 'PENDING',
  }));
  let attempts = 0;
  let release: (() => void) | undefined;
  await page.route(`**/api/sales/contracts/${id}/resend-confirmation`, async route => {
    expect(route.request().postDataJSON()).toEqual({ phoneNumber: '09120000004' });
    attempts++;
    if (attempts === 1) return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ success: false, error: 'ارسال پیامک تایید انجام نشد' }) });
    await new Promise<void>(resolve => { release = resolve; });
    await reply(route, { phoneNumber: '09120000004' });
  });
  await page.goto(`/dashboard/sales/contracts/${id}`);
  const topbar = page.locator('[data-dashboard-topbar]');
  await expect(topbar.getByRole('heading', { level: 1, name: /QA-RECIPIENT/ })).toBeVisible();
  await expect(topbar.getByRole('button', { name: 'بازگشت', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  const approval = page.locator('section.sds-workspace[aria-labelledby] > header').getByRole('button', { name: 'تأیید قرارداد', exact: true });
  await expect(approval).toBeVisible();
  const openResend = async () => {
    const resend = page.getByRole('button', { name: 'ارسال دوباره کد تایید', exact: true });
    const direct = page.locator('section.sds-workspace[aria-labelledby] > header').getByRole('button', { name: 'ارسال دوباره کد تایید', exact: true });
    await expect(direct.or(page.getByRole('button', { name: 'اقدامات بیشتر', exact: true })).first()).toBeVisible();
    if (!await direct.isVisible()) {
      await page.getByRole('button', { name: 'اقدامات بیشتر', exact: true }).click();
      await expect(page.getByRole('button', { name: 'تأیید قرارداد', exact: true })).toHaveCount(1);
    }
    await resend.click();
  };
  await openResend();
  const dialog = page.getByRole('dialog', { name: 'ارسال دوباره کد تأیید', exact: true });
  await expect(dialog).toHaveAttribute('data-erp-sheet-appearance', 'form');
  const recipient = dialog.getByRole('combobox', { name: 'شماره گیرنده' });
  await expect(recipient).toContainText('09120000002');
  await recipient.click();
  await page.getByRole('option', { name: '09120000004', exact: true }).click();
  await expect(dialog).toContainText('کد و لینک قبلی بی‌اعتبار می‌شوند');
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await assertNoHorizontalOverflow(page);
    await page.screenshot({ path: info.outputPath(`recipient-${width}-${theme}.png`), fullPage: true });
  }
  const submit = dialog.getByRole('button', { name: 'ارسال کد تأیید', exact: true });
  await submit.click();
  await expect(dialog).toContainText('ارسال پیامک تایید انجام نشد');
  await expect(page.getByText('پیامک با موفقیت ارسال شد ✨', { exact: true })).toHaveCount(0);
  await expect(recipient).toContainText('09120000004');
  await submit.click();
  await expect.poll(() => attempts).toBe(2);
  await expect(submit).toBeDisabled();
  await expect(recipient).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'دریافت دوباره شماره‌ها' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  release!();
  await expect(dialog).toHaveCount(0);
  const success = page.getByText('پیامک با موفقیت ارسال شد ✨', { exact: true });
  await expect(success).toBeVisible();
  const box = await success.boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(900);
  await page.waitForTimeout(2_000);
  await expect(success).toBeVisible();
  await openResend();
  await recipient.click();
  await page.getByRole('option', { name: '09120000004', exact: true }).click();
  await submit.click();
  await expect.poll(() => attempts).toBe(3);
  const renewedAt = Date.now();
  release!();
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(Math.max(0, renewedAt + 3_000 - Date.now()));
  await expect(success).toBeVisible();
  await expect(success).toHaveCount(0, { timeout: 2_000 });
  expect(Date.now() - renewedAt).toBeGreaterThanOrEqual(3_800);
  expect(Date.now() - renewedAt).toBeLessThan(5_000);
  numbers = [];
  await openResend();
  await expect(dialog).toContainText('موبایل فعال و معتبر ثبت نشده است');
  await expect(submit).toBeDisabled();
  numbers = ['09120000004'];
  await dialog.getByRole('button', { name: 'دریافت دوباره شماره‌ها' }).click();
  await expect(dialog.getByText('09120000004', { exact: true })).toBeVisible();
  await expect(submit).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await approval.click();
  await expect(approval).toHaveCount(0);
});
