import { expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, loginAsAdmin, setViewportAndZoom } from './support/design-system';

const followUps = '/dashboard/crm/follow-ups';

test('a contact can be registered from Follow-ups with a name and phone and receives its own history', async ({ page }) => {
  await loginAsAdmin(page);
  const contact = { id: 'quick-contact', name: 'سارا آزمون', phone: '09123456789', relationshipStage: 'IDENTIFIED' };
  await page.route('**/api/crm/prospective-contacts', async route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ name: contact.name, phone: contact.phone });
    await route.fulfill({ status: 201, json: { success: true, data: contact } });
  });
  await page.route('**/api/crm/follow-ups?*', route => {
    const customerId = new URL(route.request().url()).searchParams.get('customerId');
    const rows = customerId === contact.id ? [] : [{
      id: 'other', summary: 'گزارش مخاطب دیگر', communicationType: 'تماس تلفنی',
      workType: 'سایر', happenedAt: '2026-09-01', customer: { firstName: 'دیگر' }, seller: {},
    }];
    return route.fulfill({ json: { success: true, data: rows, pagination: { page: 1, limit: 20, total: rows.length, pages: rows.length } } });
  });
  await page.route('**/api/crm/customer-options**', route => route.fulfill({ json: {
    success: true, data: [{ id: contact.id, firstName: 'سارا', lastName: 'آزمون', phone: contact.phone }],
  } }));
  await page.route(`**/api/crm/follow-up-contacts/${contact.id}`, route => route.fulfill({ json: {
    success: true, data: { id: contact.id, firstName: 'سارا', lastName: 'آزمون', relationshipStage: 'IDENTIFIED' },
  } }));
  await page.route('**/api/crm/potential-projects?*', route => route.fulfill({ json: { success: true, data: [] } }));

  await page.goto(followUps);
  await expect(page.getByRole('table').getByText('گزارش مخاطب دیگر')).toBeVisible();
  await page.getByRole('button', { name: 'مخاطب جدید', exact: true }).click({ timeout: 5000 });
  const dialog = page.getByRole('dialog', { name: 'مخاطب جدید' });
  await expect(dialog.getByRole('textbox')).toHaveCount(2);
  await dialog.getByRole('textbox', { name: 'نام', exact: true }).fill(contact.name);
  await dialog.getByRole('textbox', { name: 'شماره تلفن', exact: true }).fill(contact.phone);
  await dialog.getByRole('button', { name: 'ثبت مخاطب', exact: true }).click();

  await expect(page).toHaveURL(new RegExp(`${followUps}\\?customerId=${contact.id}$`));
  await expect(page.getByRole('heading', { name: contact.name, exact: true })).toBeVisible();
  await expect(page.getByText('گزارش پیگیری ثبت نشده است', { exact: true })).toBeVisible();
  await expect(page.getByText('گزارش مخاطب دیگر')).toHaveCount(0);
  await page.getByRole('link', { name: 'ثبت گزارش', exact: true }).first().click();
  await expect(page.getByRole('combobox', { name: 'مخاطب CRM' })).toContainText(contact.name);
});

test('an occupied phone warns the operator and preserves the intake fields for correction', async ({ page }) => {
  await loginAsAdmin(page);
  await page.route('**/api/crm/prospective-contacts', route => route.fulfill({ status: 409, json: {
    success: false, code: 'DUPLICATE_CUSTOMER', data: { matches: [] },
  } }));

  await page.goto(followUps);
  await setViewportAndZoom(page, { width: 390, height: 844 }, 2);
  const create = page.getByRole('button', { name: 'مخاطب جدید', exact: true });
  await create.click();
  const dialog = page.getByRole('dialog', { name: 'مخاطب جدید' });
  await dialog.getByRole('textbox', { name: 'نام', exact: true }).fill('سارا آزمون');
  const phone = dialog.getByRole('textbox', { name: 'شماره تلفن', exact: true });
  await phone.fill('09123456789');
  await dialog.getByRole('button', { name: 'ثبت مخاطب', exact: true }).click();

  await expect(dialog.getByRole('alert')).toContainText('این شماره تلفن قبلاً ثبت شده است');
  await expect(phone).toHaveAttribute('aria-invalid', 'true');
  await expect(phone).toHaveAccessibleDescription('این شماره تلفن قبلاً ثبت شده است.');
  await expect(dialog.getByRole('button', { name: /^پیگیری / })).toHaveCount(0);
  await expect(dialog.getByRole('textbox', { name: 'نام', exact: true })).toHaveValue('سارا آزمون');
  await expect(phone).toHaveValue('09123456789');
  await expect(page).toHaveURL(new RegExp(`${followUps}$`));
  await assertNoHorizontalOverflow(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(create).toBeFocused();
});

test('a visible duplicate can be opened from the warning', async ({ page }) => {
  await loginAsAdmin(page);
  const existing = { id: 'existing-contact', firstName: 'سارا', lastName: 'آزمون' };
  await page.route('**/api/crm/prospective-contacts', route => route.fulfill({ status: 409, json: {
    success: false, code: 'DUPLICATE_CUSTOMER', data: { matches: [existing] },
  } }));
  await page.route('**/api/crm/customer-options**', route => route.fulfill({ json: { success: true, data: [existing] } }));
  await page.route(`**/api/crm/follow-up-contacts/${existing.id}`, route => route.fulfill({
    json: { success: true, data: { ...existing, relationshipStage: null } },
  }));

  await page.goto(followUps);
  await page.getByRole('button', { name: 'مخاطب جدید', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'مخاطب جدید' });
  await dialog.getByRole('textbox', { name: 'نام', exact: true }).fill('نام تکراری');
  await dialog.getByRole('textbox', { name: 'شماره تلفن', exact: true }).fill('09123456789');
  await dialog.getByRole('button', { name: 'ثبت مخاطب', exact: true }).click();
  await dialog.getByRole('button', { name: 'پیگیری سارا آزمون', exact: true }).click();

  await expect(page).toHaveURL(new RegExp(`${followUps}\\?customerId=${existing.id}$`));
  await expect(page.getByRole('heading', { name: 'سارا آزمون', exact: true })).toBeVisible();
});

test('a contact without reports can be found again by phone from Follow-ups', async ({ page }) => {
  await loginAsAdmin(page);
  const contact = { id: 'zero-reports', firstName: 'سارا', lastName: 'آزمون', phone: '09123456789', relationshipStage: 'IDENTIFIED' };
  await page.route('**/api/crm/customer-options**', route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get('purpose')).toBe('follow-up');
    const rows = params.get('search') === contact.phone ? [contact] : [];
    return route.fulfill({ json: { success: true, data: rows } });
  });
  await page.route(`**/api/crm/follow-up-contacts/${contact.id}`, route => route.fulfill({
    json: { success: true, data: contact },
  }));
  await page.route('**/api/crm/follow-ups?*', route => route.fulfill({
    json: { success: true, data: [], permissions: { canReview: true }, pagination: { page: 1, total: 0, pages: 0 } },
  }));
  await page.goto(followUps);
  await page.getByRole('button', { name: 'یافتن مخاطب', exact: true }).click();
  await page.getByRole('combobox', { name: 'نام یا شماره تلفن' }).click();
  await page.getByRole('textbox', { name: 'جستجوی گزینه‌ها' }).fill(contact.phone);
  await page.getByRole('option', { name: /سارا آزمون/ }).click();
  await expect(page).toHaveURL(new RegExp(`${followUps}\\?customerId=${contact.id}$`));
  await expect(page.getByRole('heading', { name: 'سارا آزمون', exact: true })).toBeVisible();
});
