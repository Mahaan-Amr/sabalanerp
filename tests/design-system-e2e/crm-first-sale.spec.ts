import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test('Sales completes the existing contact profile from follow-up history without marking a draft as a sale', async ({ page }) => {
  await loginAsAdmin(page);
  const identity = {
    id: 'existing-crm-contact',
    name: 'آوا رضایی',
    firstName: 'آوا رضایی',
    lastName: '',
    companyName: null,
    customerType: 'Individual',
    activityCategory: null,
    nationalCode: null,
    phone: '09123456789',
    relationshipStage: 'IDENTIFIED',
    profileReady: false,
  };
  await page.route(`**/api/crm/follow-up-contacts/${identity.id}`, route => route.fulfill({
    json: { success: true, data: identity },
  }));
  await page.route('**/api/crm/follow-ups?*', route => route.fulfill({
    json: { success: true, data: [], permissions: { canReview: true }, pagination: {
      page: 1, limit: 20, total: 0, pages: 0,
    } },
  }));
  await page.route('**/api/crm/cancelled-sale-relationship-reviews?*', route => route.fulfill({
    json: { success: true, data: [], pagination: { total: 0 } },
  }));
  let saved = false;
  const completed = { ...identity, firstName: 'آوا', lastName: 'رضایی', activityCategory: 'NONE', profileReady: true };
  await page.route(`**/api/crm/first-sale-customers/${identity.id}`, async route => {
    if (route.request().method() === 'PUT') {
      expect(route.request().postDataJSON()).toEqual({
        firstName: 'آوا', lastName: 'رضایی', customerType: 'Individual', activityCategory: 'NONE',
      });
      saved = true;
    }
    return route.fulfill({ json: { success: true, data: saved ? completed : identity } });
  });
  await page.route('**/api/crm/customer-options**', route => route.fulfill({
    json: { success: true, data: [saved ? completed : identity] },
  }));
  await page.route(`**/api/crm/customers/${identity.id}`, route => route.fulfill({
    json: { success: true, data: { ...completed, phoneNumbers: [{ number: identity.phone, isPrimary: true }], projectAddresses: [] } },
  }));
  await page.route(`**/api/crm/customers/${identity.id}/project-addresses**`, route => route.fulfill({
    json: { success: true, data: [] },
  }));

  await page.goto(`/dashboard/crm/follow-ups?customerId=${identity.id}`);
  await expect(page.getByText('شناسایی‌شده', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'شروع قرارداد', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'تکمیل اطلاعات مشتری', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'نام', exact: true }).fill('آوا');
  await page.getByRole('textbox', { name: 'نام خانوادگی', exact: true }).fill('رضایی');
  const activity = page.getByRole('combobox', { name: 'دسته‌بندی فعالیت مشتری' });
  if (await activity.evaluate(element => element.tagName === 'SELECT')) {
    await activity.selectOption('NONE');
  } else {
    await activity.click();
    await page.getByRole('option', { name: 'هیچ کدام', exact: true }).click();
  }
  const submitted = page.waitForResponse(response => response.url().endsWith(`/first-sale-customers/${identity.id}`)
    && response.request().method() === 'PUT');
  await page.getByRole('button', { name: 'ذخیره و انتخاب مشتری', exact: true }).click();
  expect((await (await submitted).json()).data.relationshipStage).toBe('IDENTIFIED');
  await expect(page.getByRole('heading', { name: 'تکمیل اطلاعات مشتری', exact: true })).toHaveCount(0);
});
