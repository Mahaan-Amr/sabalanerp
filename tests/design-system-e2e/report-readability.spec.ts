import { expect, test, type Page } from '@playwright/test';
import { loginAsAdmin, setViewportAndZoom } from './support/design-system';

test.beforeEach(async ({ page }) => {
  await loginAsAdmin(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
});

const auditEntries = [
  { id: 'log-1', action: 'APPROVE_FINANCIAL_INVOICE', entityType: 'CONTRACT', entityId: 'contract-1', note: 'یادداشت اصلی' },
  { id: 'log-2', action: 'CREATE_INVOICE', entityType: 'AccountingFinancialRecord', recordId: 'invoice-2' },
  { id: 'log-3', action: 'NEW_ACTION_123456789012345678901234567890', entityType: 'UnknownEntity', entityId: 'row-3' },
];

async function auditFixture(page: Page) {
  await page.route('**/api/accounting/audit**', route => {
    const action = new URL(route.request().url()).searchParams.get('action');
    const items = auditEntries.filter(entry => !action || action === 'ALL' || action === entry.action)
      .map(entry => ({ ...entry, createdAt: '2026-10-12T10:00:00Z' }));
    return route.fulfill({ json: { success: true, data: { items, page: 1, total: items.length, pageSize: 20 } } });
  });
}

test('the accounting audit filter and rows use the same labels while retaining the stored codes', async ({ page }) => {
  await auditFixture(page);
  await page.goto('/dashboard/accounting/audit');
  const list = page.getByRole('main').getByRole('list');
  const label = 'تأیید مالی صورتحساب';
  await expect(list.getByText(label, { exact: true })).toBeVisible();
  await expect(list.getByText('ایجاد پیش‌نویس صورتحساب', { exact: true })).toBeVisible();
  await expect(list.getByText('قرارداد', { exact: true }).first()).toBeVisible();
  await expect(list.getByText('سند مالی', { exact: true })).toBeVisible();
  await expect(list.getByText('یادداشت اصلی')).toBeVisible();
  const raw = list.getByText(auditEntries[0].action, { exact: true });
  await expect(raw).toBeHidden();
  const codes = list.getByRole('button', { name: 'کدهای اصلی' }).first();
  await codes.press('Enter');
  await expect(raw).toBeVisible();
  await expect(list.getByText('log-1', { exact: true })).toBeVisible();
  await codes.press('Enter');
  await expect(raw).toBeHidden();
  const filter = page.getByRole('combobox', { name: 'نوع عملیات' });
  await filter.click();
  await expect(page.getByRole('option', { name: label, exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('unsupported audit values remain inspectable and wrap at 200 percent', async ({ page }) => {
  await auditFixture(page);
  await page.goto('/dashboard/accounting/audit');
  await setViewportAndZoom(page, { width: 320, height: 844 }, 2);
  const list = page.getByRole('main').getByRole('list');
  await expect(list.getByText('عملیات ناشناخته')).toBeVisible();
  await expect(list.getByText('نوع رکورد ناشناخته')).toBeVisible();
  await list.getByRole('button', { name: 'کدهای اصلی' }).last().click();
  for (const code of ['log-3', auditEntries[2].action, 'UnknownEntity', 'row-3']) {
    const original = list.getByText(code, { exact: true });
    await expect(original).toBeVisible();
    expect(await original.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return rect.left >= -1 && rect.right <= innerWidth + 1;
    })).toBeTruthy();
  }
});

async function reportFixture(page: Page, currencies: string[], withMonths = true) {
  const metrics = { retailSales: '99000000', retailCollected: '10000000', wholesalePurchases: '75000000', netComparableMargin: '24000000' };
  const points = withMonths ? ['1405-07', '1405-08', '1405-09'].map(jalaliMonth => ({
    jalaliMonth, debtBalance: '12500000', receivableBalance: '89000000', receipts: '10000000', transactions: [],
  })) : [];
  await page.route('**/api/partner/reports**', route => route.fulfill({ json: { success: true, data: {
    scope: { kind: 'OWN', from: '2026-09-23', effectiveThrough: '2026-12-21' },
    totals: currencies.map(currency => ({ currency, metrics, accountingCovered: 0, accountingEligible: 1 })),
    series: currencies.map(currency => ({ currency, points })),
    rows: currencies.map(currency => ({
      currency, metrics, caseId: currency, caseNumber: 'CASE-1', customerContractNumber: '100342', revision: 1, state: 'COMMITTED',
    })),
  } } }));
  await page.goto('/dashboard/sales/partner-reports');
  await expect(page.getByText('نمودار مانده‌ها', { exact: true }).first()).toBeVisible();
}

test('each report chart has a heading and a distinct group of month actions per currency', async ({ page }) => {
  await reportFixture(page, ['IRR', 'IRT']);
  for (const unit of ['ریال', 'تومان']) {
    await expect(page.getByRole('region', { name: `شاخص‌های کلیدی به ${unit}` })).toHaveCount(1);
    for (const title of ['نمودار مانده‌ها', 'نمودار دریافتی‌ها']) {
      const group = page.getByRole('group', { name: `جزئیات ماه‌های ${title} ${unit}`, exact: true });
      await expect(group.getByRole('button')).toHaveCount(3);
      expect(await group.evaluate(el => el.getAttribute('aria-labelledby')?.split(' ').some(id =>
        document.getElementById(id)?.matches('h2, h3')))).toBeTruthy();
    }
  }
  await expect(page.locator('main div[aria-label*="نمودار"]:not([role])')).toHaveCount(0);
  const trigger = page.getByRole('group', { name: /جزئیات ماه‌های نمودار مانده‌ها ریال/ })
    .getByRole('button', { name: 'جزئیات 1405-08' });
  await trigger.press('Enter');
  await expect(page.getByRole('dialog', { name: /جزئیات ماه 1405-08/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  const otherTrigger = page.getByRole('group', { name: /جزئیات ماه‌های نمودار دریافتی‌ها تومان/ })
    .getByRole('button', { name: 'جزئیات 1405-09' });
  await otherTrigger.click();
  await expect(page.getByRole('dialog', { name: /جزئیات ماه 1405-09/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(otherTrigger).toBeFocused();
  await expect(otherTrigger).toHaveAttribute('aria-haspopup', 'dialog');
});

test('report copy distinguishes wholesale purchases from sales and the current debt', async ({ page }) => {
  await reportFixture(page, ['IRR']);
  const main = page.getByRole('main');
  await expect(main.getByText('مبلغ خرید قطعی دوره', { exact: true })).toBeVisible();
  await expect(main.getByText('فروش به مشتری', { exact: true })).toBeVisible();
  await expect(main.getByText('بدهی فعلی به سبلان', { exact: true })).toBeVisible();
  await expect(main).not.toContainText(/wholesale|retail/i);
  await expect(main).toContainText('۷۵٬۰۰۰٬۰۰۰');
  await expect(main.getByRole('heading', { name: 'نمودار مانده‌ها', level: 2 })).toBeVisible();
});

test('an empty series does not create an empty group of actions', async ({ page }) => {
  await reportFixture(page, ['IRR'], false);
  await expect(page.getByRole('group', { name: /جزئیات ماه‌های/ })).toHaveCount(0);
  await expect(page.locator('main div[aria-label*="نمودار"]:not([role])')).toHaveCount(0);
});
