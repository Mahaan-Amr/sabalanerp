import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test.use({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNesAAAAASUVORK5CYII=',
  'base64',
);

test('a seller can record, discard and save a voice follow-up with a photo and no written note', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['microphone'], { origin: new URL(baseURL!).origin });
  await loginAsAdmin(page);
  const contact = { id: 'media-contact', firstName: 'آوا', lastName: 'رضایی' };
  await page.route('**/api/crm/customer-options**', route => route.fulfill({
    json: { success: true, data: [contact] },
  }));
  await page.route('**/api/crm/potential-projects?*', route => route.fulfill({
    json: { success: true, data: [] },
  }));

  const acceptedTokens: string[] = [];
  await page.route('**/api/crm/follow-ups/attachments/stage', async route => {
    const body = route.request().postData() ?? '';
    const kind = body.includes('image/png') ? 'photo' : 'voice';
    const token = `${kind}-${acceptedTokens.length + 1}`;
    acceptedTokens.push(token);
    return route.fulfill({ json: { success: true, data: { token } } });
  });
  await page.route('**/api/crm/follow-ups', async route => {
    expect(route.request().method()).toBe('POST');
    const payload = route.request().postDataJSON();
    expect(payload).toMatchObject({ mode: 'quick', customerId: contact.id, hasNextAction: false });
    expect(payload.summary || '').toBe('');
    expect(payload.attachmentTokens).toHaveLength(2);
    expect(payload.attachmentTokens).toContain(acceptedTokens.filter(token => token.startsWith('voice-')).at(-1));
    expect(payload.attachmentTokens).toContain(acceptedTokens.find(token => token.startsWith('photo-')));
    return route.fulfill({ status: 201, json: { success: true, data: { id: 'media-report' } } });
  });
  await page.route('**/api/crm/follow-ups?*', route => route.fulfill({
    json: { success: true, data: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } },
  }));

  await page.goto(`/dashboard/crm/follow-ups/create?customerId=${contact.id}`);
  const record = page.getByRole('button', { name: 'ضبط خلاصه صوتی', exact: true });
  const stop = page.getByRole('button', { name: 'پایان ضبط', exact: true });
  await record.click();
  await expect(stop).toBeVisible();
  await page.waitForTimeout(300);
  await stop.click();
  await expect(page.locator('audio')).toBeVisible();
  await page.getByRole('button', { name: 'حذف صدای ضبط‌شده', exact: true }).click();
  await expect(page.locator('audio')).toHaveCount(0);

  await record.click();
  await expect(stop).toBeVisible();
  await page.waitForTimeout(300);
  await stop.click();
  await expect(page.locator('audio')).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({ name: 'site.png', mimeType: 'image/png', buffer: png });
  await page.getByText('اقدام بعدی ندارد', { exact: true }).click();
  await page.getByRole('button', { name: 'ذخیره گزارش', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/dashboard/crm/follow-ups\\?customerId=${contact.id}$`));
});

test('a seller can switch to a full report and retain its distinct written outcome', async ({ page }) => {
  await loginAsAdmin(page);
  const contact = { id: 'full-contact', firstName: 'آوا', lastName: 'رضایی' };
  await page.route('**/api/crm/customer-options**', route => route.fulfill({ json: { success: true, data: [contact] } }));
  await page.route('**/api/crm/potential-projects?*', route => route.fulfill({ json: { success: true, data: [] } }));
  await page.route(`**/api/crm/follow-up-contacts/${contact.id}`, route => route.fulfill({ json: { success: true, data: contact } }));
  await page.route('**/api/crm/follow-ups', route => {
    const body = route.request().postDataJSON();
    expect(body.mode).toBeUndefined();
    expect(body).toMatchObject({
      customerId: contact.id, summary: 'در محل پروژه صحبت شد.', outcome: 'پیشنهاد تحویل شد.',
      workType: 'استعلام قیمت', hasNextAction: false, noNextActionReason: 'پیگیری پایان یافت.',
    });
    return route.fulfill({ status: 201, json: { success: true, data: { id: 'full-report' } } });
  });
  await page.goto(`/dashboard/crm/follow-ups/create?customerId=${contact.id}`);
  await page.getByRole('button', { name: 'گزارش کامل', exact: true }).click();
  await page.getByLabel('یادداشت پیگیری').fill('در محل پروژه صحبت شد.');
  await page.getByLabel('نتیجه پیگیری').fill('پیشنهاد تحویل شد.');
  await page.getByRole('combobox', { name: 'نوع کار/معامله' }).click();
  await page.getByRole('option', { name: 'استعلام قیمت', exact: true }).click();
  await page.getByText('اقدام بعدی ندارد', { exact: true }).click();
  await page.getByLabel('دلیل نداشتن اقدام بعدی').fill('پیگیری پایان یافت.');
  await page.getByRole('button', { name: 'ذخیره گزارش', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/dashboard/crm/follow-ups\\?customerId=${contact.id}$`));
});
