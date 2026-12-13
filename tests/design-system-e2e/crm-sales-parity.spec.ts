import { expect, test, type Page } from '@playwright/test';
import { assertNoHorizontalOverflow, loginAsAdmin, setTheme } from './support/design-system';

const crm = '/dashboard/crm';
const customer = {
  id: 'visual-customer', firstName: 'مینا', lastName: 'نمونه', customerType: 'Individual', status: 'Active',
  activityCategory: 'NONE',
  phoneNumbers: [
    { id: 'phone', number: '09120000000', type: 'Mobile', isActive: true, isPrimary: true },
    { id: 'second-phone', number: '09120000001', type: 'Mobile', isActive: true, isPrimary: false },
  ],
  contacts: [{ id: 'contact', firstName: 'حسین', lastName: 'نمونه', isPrimary: true }],
  projectAddresses: [{ id: 'address', projectName: 'پروژه نمونه', address: 'تهران', isActive: true }],
  contracts: [], leads: [],
  createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
};
const customerPath = `${crm}/customers/${customer.id}`;
const partner = {
  ...customer, id: 'visual-partner', lastName: 'همکار', partnerOwnerProfileId: 'visual-owner',
  partnerCrmSections: true, partnerRevision: 1, crmVersion: 'visual', managementReadOnly: true,
  leads: [{ id: 'lead', companyName: 'شرکت نمونه', contactName: 'مخاطب نمونه', status: 'New', probability: 20 }],
  salesContracts: [{ id: 'contract', caseId: 'visual-case', contractNumber: '100001',
    partnerCommercialStatus: 'COMMITTED', createdAt: customer.createdAt }],
  crmCapabilities: {
    contacts_view: true, contacts_create: true, contacts_edit: true, contacts_delete: true,
    project_addresses_view: true, project_addresses_create: true, project_addresses_edit: true, project_addresses_delete: true,
    leads_view: true, leads_create: true, leads_edit: true, leads_delete: true, contracts_view: true, financial_view: false,
  },
};
const project = { id: 'visual-project', title: 'پروژه آزمایشی', status: 'در حال پیگیری', customer, customerId: customer.id };
const duty = { id: 'visual-duty', sourceActionCode: 'CRM_REVIEW', fields: { title: 'وظیفه آزمایشی' }, status: 'OPEN', sourceVersion: 1,
  dueAtDisplay: '۱۴۰۵/۰۹/۲۲', evidence: [], history: [], accessProvenance: [], allowedActionCodes: [], access: 'OBSERVER', canReassign: true };

async function useVisualFixtures(page: Page) {
  await page.route(url => url.pathname === '/api/dashboard/route-availability' &&
    url.searchParams.get('path') === `${crm}/customer-transfers/visual-transfer`,
  route => route.fulfill({ json: { success: true, data: { allowed: true, workspace: 'crm' } } }));

  await page.route(url => url.pathname === '/api/crm/customers' && url.searchParams.has('page'), route =>
    route.fulfill({ json: { success: true, data: [customer], permissions: { canDeleteCustomers: true, canViewAllCustomers: true },
      summary: { locked: 0, blacklisted: 0 }, pagination: { page: 1, total: 1, pages: 1, limit: 10 } } }));
  const fixtures = {
    '/crm/customers/visual-customer': customer,
    '/crm/customers/visual-partner': partner,
    '/crm/partner/customer-transfers/direct/options/visual-customer': { expectedOwnerUserId: 'visual-owner',
      profiles: [{ id: 'destination', label: 'همکار نمونه' }] },
    '/crm/customers/visual-customer/deletion-preview': { eligible: true, name: 'مینا نمونه', previewToken: 'visual',
      blockers: [], affected: { phones: [], contacts: [], projects: [] } },
    '/crm/customers/visual-customer/credit': { trustCategory: 'NORMAL', policyVersion: 1, limitRials: null,
      customerId: customer.id, usedRials: '0', availableRials: null, deficitRials: '0', canManage: true },
    '/crm/customers/visual-customer/buyer-items': { customerName: 'مینا نمونه', rows: [] },
    '/shipment-quantities/customers/visual-customer': { rows: [], totalsByUnit: [] },
    '/crm/potential-projects/visual-project': { project, followUps: [], nextActions: [], timeline: [] },
    '/crm/partner/customer-transfers/visual-transfer/status': { status: 'APPROVED', requestReason: 'درخواست نمونه',
      decisionReason: 'تأیید نمونه', match: { snapshot: { displayName: 'مینا نمونه' } } },
    '/duties/workspaces/crm/duties/visual-duty': duty,
    '/duties/workspaces/crm/duties/visual-duty/eligible-assignees': [{ id: 'visual-owner', displayName: 'مسئول نمونه', username: 'visual-owner' }],
  };
  for (const [path, data] of Object.entries(fixtures)) {
    await page.route(url => url.pathname === `/api${path}`, route => route.fulfill({ json: { success: true, data } }));
  }
}

const screens = [
  ['dashboard', '', 'مدیریت ارتباط و پیگیری مشتری'],
  ['directory', '/customers', 'مدیریت مشتریان'],
  ['customer-create', '/customers/create', 'ایجاد مشتری جدید'],
  ['customer-detail', '/customers/visual-customer', 'مینا نمونه'],
  ['partner-detail', '/customers/visual-partner', 'مینا همکار'],
  ['customer-edit', '/customers/visual-customer/edit', 'ویرایش مشتری'],
  ['buyer-items', '/customers/visual-customer/buyer-items', 'اقلام خریدار'],
  ['shipment', '/customers/visual-customer/shipment-quantities', 'وضعیت ارسال مشتری'],
  ['projects', '/potential-projects', 'پروژه‌های احتمالی'],
  ['pipeline', '/potential-projects?scope=pipeline', 'پروژه‌های فعال در برآورد'],
  ['project-create', '/potential-projects/create', 'ثبت پروژه احتمالی'],
  ['project-detail', '/potential-projects/visual-project', 'پروژه آزمایشی'],
  ['follow-ups', '/follow-ups', 'گزارش‌های پیگیری'],
  ['follow-up-create', '/follow-ups/create', 'ثبت گزارش پیگیری'],
  ['actions', '/next-actions', 'اقدام‌های پیگیری'],
  ['overdue', '/next-actions?due=overdue', 'اقدام‌های عقب‌افتاده'],
  ['transfer', '/customer-transfers/visual-transfer', 'پیگیری انتقال مشتری'],
  ['duties', '/duties', 'وظایف بین‌واحدی'],
  ['duty-detail', '/duties/visual-duty', 'وظیفه آزمایشی'],
] as const;

test.describe.configure({ mode: 'parallel' });

for (const width of [390, 1440]) {
  test(`CRM screens and Sales references at ${width}px`, async ({ page }, info) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 900 });
    await loginAsAdmin(page);
    await useVisualFixtures(page);

    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));

    async function capture(name: string, fullPage = true) {
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        await assertNoHorizontalOverflow(page);
        expect(pageErrors).toEqual([]);
        await page.screenshot({ path: info.outputPath(`${name}-${theme}.png`), animations: 'disabled', fullPage });
      }
    }

    for (const [name, path] of [['sales-dashboard', '/dashboard/sales'], ['sales-directory', '/dashboard/sales/contracts'],
      ['sales-reports', '/dashboard/sales/reports'],
      ['sales-customer', `${customerPath}?workspace=sales`], ['sales-wizard', '/dashboard/sales/contracts/create']]) {
      await page.goto(path);
      if (name === 'sales-wizard') {
        await expect(page.getByRole('navigation', { name: /مراحل.*قرارداد/ })).toBeVisible();
      } else {
        await expect(page.locator('[data-dashboard-page-heading] h1')).toBeVisible();
      }
      if (name === 'sales-reports') await expect(page.getByRole('heading', { name: 'خلاصه عملکرد فروش' })).toBeVisible();
      const contract = page.locator('[data-dashboard-main]').getByRole('link', { name: 'مشاهده', exact: true }).first();
      if (name === 'sales-directory') await expect(contract).toBeVisible();
      await capture(name);
      if (name === 'sales-customer') {
        await page.getByRole('button', { name: 'مخاطبین', exact: true }).click();
        await checkModal('sales-customer-contact', 'افزودن مخاطب');
      }
      if (name === 'sales-directory') {
        await contract.click();
        await expect(page.locator('[data-dashboard-topbar]').getByRole('heading', { name: /قرارداد.*[0-9۰-۹]/ })).toBeVisible();
        await capture('sales-contract-detail');
      }
    }

    for (const [name, path, title] of screens) {
      await test.step(name, async () => {
        await page.goto(crm + path);
        await expect(page.locator('[data-dashboard-topbar]').getByRole('heading', { name: title, exact: true })).toBeVisible();
        await expect(page.locator('.dashboard-shell')).toHaveAttribute('data-erp-material', 'glass');
        await capture(name);
      });
    }

    async function checkModal(name: string, trigger: string | RegExp) {
      const entry = page.getByRole('button', { name: trigger, exact: true });
      await entry.click();
      const dialog = page.locator('[data-erp-sheet-root]').getByRole('dialog');
      await expect(dialog).toBeVisible();
      const bounds = await dialog.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
      await expect(page.locator('[data-erp-sheet-root]')).toHaveAttribute('data-erp-material', 'glass');
      await capture(`modal-${name}`, false);
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-erp-sheet-root]')).toHaveCount(0);
    }

    await page.goto(customerPath);
    for (const [name, trigger, tab] of [
      ['credit', 'تنظیم اعتبار', 'نمای کلی'],
      ['project', 'افزودن آدرس', 'پروژه‌ها'],
      ['project-edit', 'ویرایش آدرس پروژه', 'پروژه‌ها'],
      ['project-removal', 'حذف آدرس پروژه', 'پروژه‌ها'],
      ['contact', 'افزودن مخاطب', 'مخاطبین'],
    ]) {
      await page.getByRole('button', { name: tab, exact: true }).click();
      await checkModal(name, trigger);
      await expect(page.getByRole('button', { name: trigger, exact: true })).toBeFocused();
    }
    await checkModal('transfer-customer', 'انتقال به همکار');
    await checkModal('contact-edit', 'ویرایش مخاطب');
    await checkModal('remove-contact', 'حذف مخاطب');
    await page.goto(`${customerPath}/edit`);
    await checkModal('remove-project', /حذف پروژه/);
    await checkModal('remove-phone', /حذف شماره 2|حذف شماره ۲/);
    await checkModal('remove-contact-draft', /حذف مخاطب/);
    await page.goto(`${customerPath}/buyer-items`);
    await checkModal('buyer-filters', 'فیلترهای پیشرفته');
    await page.goto(`${crm}/customers`);
    await page.getByRole('button', { name: 'سایر عملیات', exact: true }).click();
    await checkModal('delete-customer', 'حذف دائمی');
    await page.goto(`${crm}/duties/visual-duty`);
    await page.getByRole('combobox', { name: 'مسئول جدید' }).click();
    await page.getByRole('option', { name: /مسئول نمونه/ }).click();
    await page.getByRole('textbox', { name: 'دلیل واگذاری' }).fill('دلیل واگذاری نمونه');
    await checkModal('duty-reassign', 'واگذاری مجدد');

    await page.goto(`${crm}/customers/visual-partner`);
    for (const [resource, label] of [['project', 'آدرس پروژه'], ['contact', 'مخاطب'], ['lead', 'سرنخ']]) {
      for (const [action, title] of [['add', 'افزودن'], ['edit', 'ویرایش'], ['remove', 'حذف']]) {
        await checkModal(`partner-${resource}-${action}`, `${title} ${label}`);
      }
    }
    await checkModal('partner-contract', 'مشاهده');
  });
}
