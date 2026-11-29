import { expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, loginAsAdmin } from './support/design-system';

test('the local SMS inbox requires a session and presents both dispatch messages', async ({ page, request }) => {
  const path = '/api/dispatch-confirmation/sandbox/sms-inbox';
  expect((await request.get(path)).status()).toBe(401);
  await loginAsAdmin(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const inbox = page.waitForResponse(response => new URL(response.url()).pathname === path);
  await page.goto('/dashboard/admin/sandbox-sms');
  expect((await inbox).status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'صندوق پیامک آزمایشی' })).toBeVisible();

  await page.route(`**${path}`, route => {
    const receivedAt = Date.now();
    const common = { recipient: '0912••••00', receivedAt, expiresAt: receivedAt + 60_000 };
    return route.fulfill({ json: { data: [
      { ...common, id: 'fixture-driver', kind: 'DRIVER', reference: '17', code: '123456' },
      { ...common, id: 'fixture-buyer', kind: 'BUYER', reference: '9', code: '082731', buyerPath: '/f/7hP2mN8qL4vR9xT6cK3sWQ' },
    ] } });
  });
  await page.getByRole('button', { name: 'به‌روزرسانی' }).click();
  await expect(page.getByText('123456', { exact: true })).toBeVisible();
  await expect(page.getByText('082731', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'باز کردن لینک تأیید فاکتور' }))
    .toHaveAttribute('href', '/f/7hP2mN8qL4vR9xT6cK3sWQ');
  await assertNoHorizontalOverflow(page);
});
