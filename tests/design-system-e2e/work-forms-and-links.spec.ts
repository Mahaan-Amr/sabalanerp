import { expect, test, type Locator, type Page } from '@playwright/test';
import { loginAsAdmin, setViewportAndZoom } from './support/design-system';

test.beforeEach(async ({ page }) => {
  await loginAsAdmin(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
});

async function narrow(page: Page) {
  await setViewportAndZoom(page, { width: 320, height: 844 }, 2);
  await page.evaluate(() => document.fonts.ready);
}

async function targets(controls: Locator, count: number) {
  await expect(controls).toHaveCount(count);
  await expect.poll(() => controls.evaluateAll(items => items.flatMap(item => {
    const rect = item.getBoundingClientRect();
    const card = item.closest('.sds-card, .sds-landing-groups, form')?.getBoundingClientRect();
    const visible = rect.left >= Math.max(0, card?.left ?? 0) - 1 &&
      rect.right <= Math.min(innerWidth, card?.right ?? innerWidth) + 1;
    const clipped = [...item.querySelectorAll('.truncate')].some(text => text.scrollWidth > text.clientWidth + 1);
    const fits = item.matches('input,select') || item.scrollWidth <= item.clientWidth + 1;
    return visible && !clipped && fits && (item as HTMLElement).offsetHeight >= 44 && (item as HTMLElement).offsetWidth >= 44
      ? [] : [{ label: item.getAttribute('aria-label') || item.textContent, left: rect.left, height: rect.height }];
  }))).toEqual([]);
}

async function data(page: Page, path: string, value: unknown) {
  await page.route('**/api/' + path + '**', route => route.fulfill({ json: { success: true, data: value } }));
}

test('permission search and a long user identity fit together', async ({ page }) => {
  const email = 'long-user-name-for-the-access-management-screen@example.invalid';
  const user = { id: 'sample', firstName: 'سارا', lastName: 'آزمایشی', email, role: 'USER', isActive: true };
  await data(page, 'users', [user]);
  await data(page, 'hr/authorization/context', { users: [user] });
  await data(page, 'hr/authorization/effective-access/sample', { workspaces: [], features: [] });
  await data(page, 'permissions/features', []);
  await data(page, 'permissions/role-features', []);
  await page.route(/\/api\/workspace-permissions(?:\?|$|\/role-permissions)/,
    route => route.fulfill({ json: { success: true, data: [] } }));
  await page.goto('/dashboard/hr/permissions');
  const userPicker = page.getByRole('combobox', { name: 'کاربر', exact: true });
  const permission = page.getByRole('textbox', { name: 'جست‌وجوی مجوز' });
  await expect(userPicker).toContainText(email);
  await narrow(page);
  await targets(userPicker.or(permission), 2);
  await userPicker.press('Enter');
  await expect(page.getByRole('option').filter({ hasText: email })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(userPicker).toBeFocused();
  await permission.fill('مشاهده');
  await expect(permission).toHaveValue('مشاهده');
});

for (const path of ['/dashboard/bi', '/dashboard/bi/pipeline']) {
  test(`BI filters stay inside the card at ${path}`, async ({ page }) => {
    await data(page, 'bi/sales/overview', {
      generatedAtLabel: 'امروز', scope: { label: 'شرکت' }, period: { label: 'ماه جاری' },
      permissions: { canCompany: true, canSelectSeller: true }, sourceHealth: [], sellers: [],
      cards: { netRealized: 0, currentPipelineValue: 0, currentPipelineCount: 0 },
      finance: { receivableAmount: 0 }, riskEvidence: { overdueDeliveries: { count: 0 } }, trend: [],
    });
    await data(page, 'departments', [{ id: 'sales', namePersian: 'فروش و پیگیری سفارش مشتریان' }]);
    await data(page, 'bi/sales/analysis/pipeline', { rows: [], totalItems: 0, page: 1, totalPages: 0, pageSize: 20 });
    await page.goto(path);
    const apply = page.getByRole('button', { name: 'اعمال فیلتر' });
    const choices = page.getByRole('combobox', { name: /^(بازه|دپارتمان|فروشنده)$/ });
    await expect(apply).toBeEnabled();
    await narrow(page);
    await targets(choices.or(apply), 4);
    const department = page.getByRole('combobox', { name: 'دپارتمان' });
    await department.click();
    await page.getByRole('option', { name: /فروش و پیگیری/ }).click();
    await expect(department).toContainText('سفارش مشتریان');
    await targets(choices.or(apply), 4);
    await apply.press('Enter');
  });
}

const performanceApi = '**/api/hr/personnel-performance/';
test('quarter start and apply button remain accessible at mobile zoom', async ({ page }) => {
  await page.route(performanceApi + 'capabilities', route => route.fulfill({ json: {
    success: true, capabilities: { VIEW_PERFORMANCE_ANALYTICS: true },
  } }));
  await page.route(performanceApi + 'analytics', route => route.fulfill({ json: {
    success: true, analytics: { suppressed: true, messageFa: 'داده کافی نیست' },
  } }));
  await page.goto('/dashboard/hr/personnel/performance/insights');
  const month = page.getByLabel(/ماه آغاز فصل/);
  const apply = page.getByRole('button', { name: 'اعمال بازه گزارش' });
  await expect(month).toBeVisible();
  await narrow(page);
  await targets(month.or(apply), 2);
  await month.fill('');
  await expect(apply).toBeDisabled();
  await month.fill('2026-04');
  await expect(month).toHaveValue('2026-04');
  await expect(apply).toBeEnabled();
  await targets(month.or(apply), 2);
});

for (const allowed of [true, false]) {
  test(`supervisor evidence controls respect permission ${allowed}`, async ({ page }) => {
    let details = 0;
    await page.route(performanceApi + '**', route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/capabilities')) return route.fulfill({ json: {
        success: true, capabilities: { SUBMIT_PERFORMANCE_EVALUATION: allowed },
      } });
      if (url.pathname.endsWith('/sections')) return route.fulfill({ json: { success: true, sections: [] } });
      details++;
      return route.fulfill({ json: {
        success: true, section: { id: 'sample', status: 'DRAFT', effectiveFrom: '2026-07-01', effectiveTo: '2026-07-31' },
        form: { categories: [{ id: 'category', titleFa: 'کیفیت', criteria: [{
          criterionVersionId: 'item', titleFa: 'نمونه', kind: 'JUDGMENT', anchorsFa: ['یک', 'دو', 'سه', 'چهار', 'پنج'],
          evidence: { required: true, minimumReliableCount: 1 },
        }] }] }, draft: null, review: null,
      } });
    });
    await page.goto('/dashboard/hr/personnel/performance/supervisor/sample');
    await narrow(page);
    if (!allowed) {
      await expect(page.getByText(/هیچ مجوز فعال/)).toBeVisible();
      await expect(page.getByRole('button', { name: /ذخیره/ })).toHaveCount(0);
      expect(details).toBe(0);
      return;
    }
    const fields = page.locator('main').locator('select, button[role=combobox], input:not([type=hidden]), button.sds-field[aria-haspopup=dialog]');
    await targets(fields, 6);
    await page.getByLabel(/مرجع شاهد/).fill('OBS-42');
    await page.getByLabel(/نسخه منبع/).fill('v2');
    await page.getByLabel(/هش شاهد/).fill('a'.repeat(64));
    await page.getByRole('combobox', { name: /نوع شاهد/ }).press('Enter');
    await page.getByRole('option', { name: 'سند کنترل‌شده' }).click();
    await expect(page.getByRole('combobox', { name: /نوع شاهد/ })).toContainText('سند کنترل‌شده');
    await targets(fields, 6);
  });
}

test('template cancellation stays before submit in the keyboard order', async ({ page, browserName }) => {
  await page.goto('/dashboard/contract-templates/create');
  await narrow(page);
  const cancel = page.getByRole('link', { name: 'انصراف' });
  const save = page.getByRole('button', { name: 'ایجاد قالب' });
  await targets(cancel.or(save), 2);
  await expect(cancel).toHaveAttribute('href', '/dashboard/contract-templates');
  // WebKit on macOS uses Option+Tab to include links and buttons.
  await cancel.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
  await expect(save).toBeFocused();
});

test('support attachments and footer contain a long document name', async ({ page }) => {
  await data(page, 'support-tickets/context', { workspaces: [], features: [] });
  await page.goto('/dashboard/support/new');
  await narrow(page);
  const controls = page.locator('main label:has(input[type=file]),main button[type=submit],main a[href="/dashboard/support/history"]:has-text("انصراف")');
  await targets(controls, 5);
  const name = 'پیوست-Request1234567890123456789012345678901234567890.txt';
  await page.locator('input[accept*="pdf"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from('sample') });
  const file = page.getByText(name);
  await expect(file).toBeVisible();
  expect(await file.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBeTruthy();
  await targets(controls, 5);
  await page.getByRole('button', { name: 'حذف', exact: true }).click();
  await expect(file).toHaveCount(0);
});

test('collateral template action stays inside the correct version card', async ({ page }) => {
  await data(page, 'hr-hiring/collateral-templates', [17, 18].map(version => ({
    id: 'template-' + version, name: 'نمونه تضمین قرارداد استخدامی', version, isActive: true, items: [],
  })));
  await page.goto('/dashboard/hr/hiring/collateral-templates');
  await narrow(page);
  const actions = page.getByRole('button', { name: /غیرفعال‌کردن/ });
  await targets(actions, 2);
  await expect(actions.last()).toHaveAccessibleName(/نسخه 18/);
});

test('hiring shortcut is a full touch target at normal size and zoom', async ({ page }) => {
  await data(page, 'hr/authorization/me', { actionPermissionCodes: [] });
  await data(page, 'hr/operational-reference/personnel', []);
  await data(page, 'hr/personnel?', []);
  await page.goto('/dashboard/hr/personnel');
  const hiring = page.locator('main a[href="/dashboard/hr/hiring"]');
  await targets(hiring, 1);
  await narrow(page);
  await targets(hiring, 1);
});

test('project link opens the customer identity instead of the project', async ({ page }) => {
  const customer = { id: 'customer-9', firstName: 'سارا', lastName: 'نمونه' };
  await data(page, 'crm/potential-projects/sample', {
    project: { id: 'sample', customerId: customer.id, customer, title: 'پروژه نمونه' }, followUps: [], nextActions: [], timeline: [],
  });
  await page.goto('/dashboard/crm/potential-projects/sample');
  const person = page.locator('main a[href="/dashboard/crm/customers/customer-9"]');
  await targets(person, 1);
  await expect(person).toContainText('سارا');
  await narrow(page);
  await targets(person, 1);
});

test('guard history name links are separate from the adjacent actions', async ({ page }) => {
  const people = [1, 2].map(n => ({
    id: 'guard-' + n, firstName: 'سارا', lastName: 'نمونه ' + n, isActive: true, activeReportCount: 0,
  }));
  await page.route('**/api/security/reports/personnel-history**', route => route.fulfill({ json: {
    success: true, data: people, meta: { page: 1, totalPages: 1, total: people.length, pageSize: 20 },
  } }));
  await page.goto('/dashboard/security/personnel-report-history');
  const names = page.getByRole('link', { name: /سارا نمونه/ });
  await targets(names, 2);
  await expect(names.last()).toHaveAttribute('href', '/dashboard/security/personnel-report-history/guard-2');
  await narrow(page);
  await targets(names, 2);
});

test('HR operation shortcuts stay within the landing column', async ({ page }) => {
  await data(page, 'attendance-device/summary', {});
  await data(page, 'dashboard/route-availability', { allowed: true });
  await page.goto('/dashboard/hr');
  await narrow(page);
  await targets(page.locator('main a[href="/dashboard/hr/attendance-devices"],main a[href="/dashboard/hr/vehicle-operations"]'), 2);
});
