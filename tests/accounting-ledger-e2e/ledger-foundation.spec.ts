import { expect, test, type Page, type Route } from '@playwright/test';
import { setTheme } from '../design-system-e2e/support/design-system';
import { installAccountingSessionFixture } from './support/accountingSessionFixture';

const login = async (page: Page) => {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'ایمیل، نام کاربری یا شماره تماس' }).fill('admin');
  await page.locator('input[type="password"]').fill('admin123');
  await page.getByRole('button', { name: 'ورود', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 });
};

const json = (route: Route, status: number, body: unknown) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body),
});

const context = (accessProfile: 'VIEWER' | 'ACCOUNTANT' | 'ACCOUNTING_MANAGER', isGlobalAdmin = false) => ({
  success: true,
  data: {
    configured: true, accessProfile, isGlobalAdmin, id: 'entity-1', namePersian: 'شرکت سنگ سبلان', parties: [], financialAccounts: [],
    books: [{
      id: 'book-1', codeSchemes: [{ id: 'scheme-1', version: 1 }], dimensionTypes: [],
      accounts: [
        { id: 'cash', code: '101001', titlePersian: 'صندوق', level: 'MOIN', partyRequirement: 'FORBIDDEN', financialAccountRequirement: 'FORBIDDEN', currencyBehavior: 'BASE_ONLY', dimensionRules: [] },
        { id: 'capital', code: '301001', titlePersian: 'سرمایه', level: 'MOIN', partyRequirement: 'FORBIDDEN', financialAccountRequirement: 'FORBIDDEN', currencyBehavior: 'BASE_ONLY', dimensionRules: [] },
      ],
      fiscalYears: [{ id: 'year-1', titlePersian: 'سال مالی آزمایشی', status: 'ACTIVE', periods: [{ id: 'period-1', titlePersian: 'دوره نخست', status: 'OPEN' }] }],
    }],
  },
});

const mockLedger = async (page: Page, profile: 'VIEWER' | 'ACCOUNTANT' | 'ACCOUNTING_MANAGER', configured = true, isGlobalAdmin = false, withPosted = false) => {
  let postedBody: any;
  let evidenceRequested = false;
  await page.route('**/api/accounting/ledger/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (request.method() === 'GET' && pathname.endsWith('/context')) {
      return json(route, 200, configured ? context(profile, isGlobalAdmin) : { success: true, data: { configured: false, accessProfile: profile, isGlobalAdmin } });
    }
    if (request.method() === 'GET' && pathname.endsWith('/vouchers/voucher-posted/evidence')) {
      evidenceRequested = true;
      return json(route, 200, { success: true, data: { id: 'voucher-posted', sourceType: 'سند دستی', sourceId: 'شاهد-سند', sourceVersion: 1, sourceHash: 'الف'.repeat(64), sourcePayload: { kind: 'MANUAL' }, lines: [{ id: 'line-1', sequence: 1, evidenceType: 'پیوست', evidenceId: 'شاهد-یک', evidenceVersion: 1, evidenceHash: 'ب'.repeat(64), evidencePayload: { approved: true } }] } });
    }
    if (request.method() === 'GET' && pathname.endsWith('/journal')) return json(route, 200, { success: true, data: withPosted ? [{ id: 'voucher-posted', statutoryNumber: 1, documentDate: '2026-09-21T00:00:00.000Z', description: 'سند قطعی آزمایشی', status: 'POSTED', debitTotalRials: '1000', creditTotalRials: '1000', lines: [{ id: 'line-1', debitRials: '1000', creditRials: '0', account: { code: '101001', titlePersian: 'صندوق' } }] }] : [] });
    if (request.method() === 'GET') return json(route, 200, { success: true, data: [] });
    if (request.method() === 'POST' && pathname.endsWith('/vouchers')) {
      postedBody = request.postDataJSON();
      return json(route, 201, { success: true, data: { id: 'voucher-1', status: 'DRAFT', description: postedBody.description, debitTotalRials: '1000', creditTotalRials: '1000' } });
    }
    return json(route, 200, { success: true, data: {} });
  });
  return { postedBody: () => postedBody, evidenceRequested: () => evidenceRequested };
};

test('حسابدار سند متوازن با شاهد واقعی ثبت می‌کند و پیش‌نویس وارد گزارش رسمی نمی‌شود', async ({ page }) => {
  await login(page);
  const capture = await mockLedger(page, 'ACCOUNTANT');
  await page.goto('/dashboard/accounting/ledger');
  await expect(page.getByRole('heading', { name: 'دفترکل و کدینگ' })).toBeVisible();
  await page.getByLabel('شرح سند').fill('ثبت آزمایشی سرمایه');
  await page.getByRole('button', { name: 'تاریخ سند', exact: true }).click();
  await page.getByRole('dialog', { name: 'انتخاب تاریخ شمسی' }).getByRole('button', { name: 'امروز' }).click();
  await page.getByRole('combobox', { name: 'حساب آرتیکل ۱' }).click();
  await page.getByRole('option', { name: '101001 · صندوق' }).click();
  await page.getByRole('combobox', { name: 'حساب آرتیکل ۲' }).click();
  await page.getByRole('option', { name: '301001 · سرمایه' }).click();
  await page.getByLabel('بدهکار ریال').nth(0).fill('1000');
  await page.getByLabel('بستانکار ریال').nth(1).fill('1000');
  await page.getByLabel('مبلغ خام پیش از گردکردن').nth(0).fill('1000.00');
  await page.getByLabel('مبلغ خام پیش از گردکردن').nth(1).fill('1000.00');
  await page.getByRole('button', { name: 'ثبت پیش‌نویس' }).click();
  await expect(page.getByText('پیش‌نویس متوازن ثبت شد.')).toBeVisible();
  const body = capture.postedBody();
  expect(body.source.hash).toMatch(/^[a-f0-9]{64}$/);
  expect(body.source.payload.kind).toBe('MANUAL_LEDGER_VOUCHER');
  expect(body.lines).toHaveLength(2);
  expect(body.lines.every((line: any) => /^[a-f0-9]{64}$/.test(line.evidence.hash) && line.evidence.payload)).toBe(true);
  await expect(page.getByText('پیش‌نویس تعیین‌تکلیف‌نشده‌ای وجود ندارد.')).toHaveCount(0);
  await expect(page.getByText('سند قطعی در این محدوده وجود ندارد.')).toBeVisible();
});

test('کنترل‌های سه سطح صریح برای مدیر سراسری نیز از سطح حسابداری تبعیت می‌کنند', async ({ page }) => {
  await login(page);
  await mockLedger(page, 'VIEWER', true, true);
  await page.goto('/dashboard/accounting/ledger');
  await expect(page.getByText('ثبت سند دستی')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'برگشت سند' })).toHaveCount(0);

  await page.unroute('**/api/accounting/ledger/**');
  await mockLedger(page, 'ACCOUNTANT', true, true);
  await page.reload();
  await expect(page.getByText('ثبت سند دستی')).toBeVisible();
  await expect(page.getByRole('button', { name: 'کدینگ حساب‌ها' })).toHaveCount(0);

  await page.unroute('**/api/accounting/ledger/**');
  await mockLedger(page, 'VIEWER', false, true);
  await page.reload();
  await expect(page.getByText('راه‌اندازی دفترکل فقط برای مدیر حسابداری مجاز است.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'ایجاد دفترکل ریالی' })).toHaveCount(0);

  await page.unroute('**/api/accounting/ledger/**');
  await mockLedger(page, 'ACCOUNTING_MANAGER', false, true);
  await page.reload();
  await expect(page.getByRole('button', { name: 'ایجاد دفترکل ریالی' })).toBeVisible();
});

test('مدیر حسابداری ارز حساب معین را هنگام ایجاد انتخاب می‌کند و در کدینگ می‌بیند', async ({ page }) => {
  await login(page);
  await mockLedger(page, 'ACCOUNTING_MANAGER');
  const ledgerContext = context('ACCOUNTING_MANAGER');
  const accounts = ledgerContext.data.books[0].accounts;
  accounts.push({ ...accounts[0], id: 'assets', code: '101', titlePersian: 'وجوه نقد', level: 'KOL' });
  await page.route('**/api/accounting/ledger/context', (route) => json(route, 200, ledgerContext));
  await page.route('**/api/accounting/ledger/accounts', (route) => {
    const account = route.request().postDataJSON();
    accounts.push({ ...account, id: 'new-fx-account' });
    return json(route, 201, { success: true, data: account });
  });
  await page.goto('/dashboard/accounting/ledger');
  await page.getByRole('button', { name: 'کدینگ حساب‌ها' }).click();
  const level = page.locator('label').filter({ has: page.getByText('سطح', { exact: true }) }).getByRole('combobox');
  const currency = page.getByRole('combobox', { name: 'ارز حساب' });
  await expect(currency).toHaveCount(0);
  await level.click();
  await page.getByRole('option', { name: 'معین', exact: true }).click();
  await expect(currency).toHaveText('فقط ریال');
  await currency.click();
  await page.getByRole('option', { name: 'ریال و ارز خارجی' }).click();
  await page.locator('label').filter({ has: page.getByText('والد مستقیم', { exact: true }) }).getByRole('combobox').click();
  await page.getByRole('option', { name: '101 · وجوه نقد' }).click();
  await page.getByLabel('کد حساب', { exact: true }).fill('101099');
  await page.getByLabel('عنوان فارسی', { exact: true }).fill('حساب ارزی آزمایشی');
  await page.locator('.sds-card').filter({ has: page.getByRole('heading', { name: 'افزودن حساب', exact: true }) }).getByRole('button', { name: 'تاریخ اثر', exact: true }).click();
  await page.getByRole('dialog', { name: 'انتخاب تاریخ شمسی' }).getByRole('button', { name: 'امروز' }).click();
  const submit = page.waitForRequest((request) => request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/accounts'));
  await page.getByRole('button', { name: 'افزودن حساب', exact: true }).click();
  expect((await submit).postDataJSON()).toMatchObject({ level: 'MOIN', currencyBehavior: 'MULTI_CURRENCY' });
  const createdAccount = page.getByText('101099 · حساب ارزی آزمایشی', { exact: true }).locator('../..');
  await expect(createdAccount.getByText('ارز حساب ریال و ارز خارجی', { exact: true })).toBeVisible();
});

test('شواهد حساس برای مشاهده‌گر پنهان و برای مدیر با مسیر حسابرسی‌شده قابل بازبینی است', async ({ page }) => {
  await login(page);
  await mockLedger(page, 'VIEWER', true, false, true);
  await page.goto('/dashboard/accounting/ledger');
  await expect(page.getByRole('button', { name: 'مشاهده شواهد' })).toHaveCount(0);

  await page.unroute('**/api/accounting/ledger/**');
  const manager = await mockLedger(page, 'ACCOUNTING_MANAGER', true, false, true);
  await page.reload();
  await page.getByRole('button', { name: 'مشاهده شواهد' }).click();
  await expect(page.getByText('شواهد و منشأ سند')).toBeVisible();
  await expect(page.getByText('مشاهده این شواهد در سابقه حسابرسی ثبت شد.')).toBeVisible();
  expect(manager.evidenceRequested()).toBe(true);
});

test('صفحه فارسی و راست‌به‌چپ در عرض باریک و بزرگ‌نمایی دویست درصد دسترس‌پذیر می‌ماند', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await mockLedger(page, 'ACCOUNTING_MANAGER');
  await page.goto('/dashboard/accounting/ledger');
  await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
  await expect(page.locator('html')).toHaveAttribute('lang', /fa/i);
  expect(await page.evaluate(() => getComputedStyle(document.body).direction)).toBe('rtl');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  const firstControl = page.getByRole('combobox', { name: 'سال مالی' });
  await firstControl.focus();
  await expect(firstControl).toBeFocused();
  const unnamedControls = await page.locator('button, input, select, textarea').evaluateAll((controls) => controls.filter((control) => {
    const element = control as HTMLElement;
    const label = element.getAttribute('aria-label') || element.getAttribute('title')
      || (element.id ? document.querySelector(`label[for="${CSS.escape(element.id)}"]`)?.textContent : '')
      || element.closest('label')?.textContent || element.textContent;
    return element.getBoundingClientRect().width > 0 && !label?.trim();
  }).length);
  expect(unnamedControls).toBe(0);
});

test('داشبورد پایان دوره در عرض باریک، وضعیت‌های فارسی و زنجیره شواهد را خوانا نگه می‌دارد', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await mockLedger(page, 'ACCOUNTING_MANAGER');
  await page.route('**/api/accounting/period-end/overview**', (route) => json(route, 200, {
    success: true,
    data: {
      assets: [{ id: 'asset-1', registerNumber: 'دارایی-۱', titlePersian: 'دستگاه برش', location: 'کارخانه', status: 'ACTIVE', bookCostRials: '120000000', taxCostRials: '100000000', readyForUseAt: '2026-09-01', components: [{ id: 'component-1' }] }],
      payroll: [], schedules: [], estimates: [], taxes: [], snapshots: [], mappings: [], statutoryFormats: [], archiveEvidence: [],
      closeRuns: [{ id: 'close-1', runIdentity: 'بستن-شهریور', closeType: 'PERIOD', status: 'BLOCKED', steps: [{ id: 'step-1', stepCode: 'PAYROLL', status: 'BLOCKED' }] }],
    },
  }));
  await page.goto('/dashboard/accounting/period-end');
  await expect(page.getByRole('heading', { name: 'پایان دوره و گزارش‌های قانونی' })).toBeVisible();
  await expect(page.getByText('دستگاه برش')).toBeVisible();
  await page.getByRole('button', { name: 'بستن دوره' }).click();
  await expect(page.getByText('حقوق: مسدود')).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.body).direction)).toBe('rtl');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('پایان-دوره-عرض-باریک.png'), fullPage: true });
});

test('asset, period-close and ledger dialogs use the shared glass form in all four layouts', async ({ page }) => {
  await installAccountingSessionFixture(page);
  await mockLedger(page, 'ACCOUNTING_MANAGER', true, false, true);
  await page.route('**/api/accounting/ledger/vouchers?**', route => {
    expect(route.request().method()).toBe('GET');
    return json(route, 200, { success: true, data: [{
      id: 'voucher-draft', description: 'سند پیش‌نویس آزمایشی', status: 'DRAFT',
      documentDate: '2026-09-21T00:00:00.000Z', debitTotalRials: '1000',
    }] });
  });
  const asset = {
    id: 'asset-1', registerNumber: 'دارایی-۱', titlePersian: 'دستگاه برش', status: 'ACTIVE',
    bookCostRials: '120000000', taxCostRials: '100000000', components: [],
  };
  await page.route('**/api/accounting/period-end/**', route => {
    const request = route.request();
    expect(request.method()).toBe('GET');
    const isOverview = new URL(request.url()).pathname.endsWith('/overview');
    return json(route, 200, { success: true, data: isOverview ? {
      assets: [asset, { ...asset, id: 'asset-2', registerNumber: 'دارایی-۲', status: 'UNDER_CONSTRUCTION' }],
      closeRuns: [
        { id: 'close-1', runIdentity: 'دوره آماده', closeType: 'PERIOD', status: 'READY', steps: [] },
        { id: 'close-2', runIdentity: 'دوره بسته‌شده', closeType: 'PERIOD', status: 'HARD_CLOSED', steps: [] },
      ],
    } : [] });
  });

  async function checkDialog(trigger: string, title: string) {
    const button = page.getByRole('button', { name: trigger, exact: true });
    await button.click();
    const sheet = page.getByRole('dialog', { name: title, exact: true });
    await expect(sheet).toHaveAttribute('data-erp-sheet-appearance', 'form');
    await expect(sheet.locator('xpath=..')).toHaveAttribute('data-erp-material', 'glass');
    expect(await sheet.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth + 1
        && getComputedStyle(element).direction === 'rtl';
    })).toBe(true);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(button).toBeFocused();
  }

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    for (const theme of ['light', 'dark'] as const) {
      await page.goto('/dashboard/accounting/period-end');
      await expect(page.getByRole('heading', { name: 'دارایی‌های ثابت' })).toBeVisible();
      await setTheme(page, theme);
      await checkDialog('تعریف سیاست طبقه', 'سیاست طبقه دارایی');
      await checkDialog('ثبت دارایی', 'ثبت دارایی ثابت');
      await checkDialog('ثبت بهای دارایی', 'ثبت بهای دارایی در جریان تکمیل');
      await checkDialog('ثبت آماده‌به‌کار', 'آماده‌به‌کار شدن دارایی');
      await checkDialog('ثبت استهلاک دوره', 'استهلاک دوره‌ای');
      await page.getByRole('button', { name: 'بستن دوره', exact: true }).click();
      await page.getByRole('textbox', { name: 'دلیل بستن قطعی' }).fill('دلیل آزمایشی برای بررسی پنجره');
      await checkDialog('بستن قطعی', 'تأیید بستن قطعی');
      await checkDialog('بازگشایی کنترل‌شده', 'تأیید بازگشایی کنترل‌شده');

      await page.goto('/dashboard/accounting/ledger');
      await checkDialog('قطعی‌سازی', 'تأیید قطعی‌سازی سند');
      await checkDialog('مشاهده شواهد', 'شواهد و منشأ سند');
      await checkDialog('برگشت سند', 'برگشت سند قطعی');
    }
  }
});

test('دفتر روزنامه با خطای محلی پیش‌نویس قابل استفاده می‌ماند و تراز فقط هنگام انتخاب خوانده می‌شود', async ({ page }) => {
  await login(page);
  await mockLedger(page, 'VIEWER', true, false, true);
  let balanceRequests = 0;
  let draftRequests = 0;
  let releaseDraft!: () => void;
  const delayedDraft = new Promise<void>((resolve) => { releaseDraft = resolve; });
  await page.route('**/api/accounting/ledger/trial-balance?**', (route) => {
    balanceRequests += 1;
    return json(route, 500, { error: 'خطای آزمایشی تراز' });
  });
  await page.route('**/api/accounting/ledger/vouchers?**', async (route) => {
    draftRequests += 1;
    if (draftRequests === 1) {
      await delayedDraft;
      return json(route, 500, { error: 'خطای آزمایشی پیش‌نویس' });
    }
    return json(route, 200, { data: [] });
  });

  await page.goto('/dashboard/accounting/ledger');
  try {
    await expect(page.getByText('سند قطعی آزمایشی')).toBeVisible();
    await expect(page.getByText('پیش‌نویس تعیین‌تکلیف‌نشده‌ای وجود ندارد.')).toHaveCount(0);
  } finally {
    releaseDraft();
  }
  await expect(page.getByRole('alert').filter({ hasText: 'خطای آزمایشی پیش‌نویس' })).toBeVisible();
  expect(balanceRequests).toBe(0);
  await page.getByRole('button', { name: 'تلاش دوباره' }).click();
  await expect(page.getByText('پیش‌نویس تعیین‌تکلیف‌نشده‌ای وجود ندارد.')).toBeVisible();
  await expect(page.getByText('سند قطعی آزمایشی')).toBeVisible();
  await page.getByRole('button', { name: 'تراز آزمایشی', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'خطای آزمایشی تراز' })).toBeVisible();
  await expect(page.getByText('گردش قطعی برای نمایش وجود ندارد.')).toHaveCount(0);
});

test('اقلام خرید پیش از خواندن حساب‌ها آماده‌اند و تنظیم قاعده به حساب معتبر نیاز دارد', async ({ page }) => {
  await login(page);
  let canManagePostingRules = true;
  await page.route('**/api/accounting/supply-chain/workspace', (route) => json(route, 200, {
    data: { canManagePostingRules, invoices: [], postingRules: [] },
  }));
  let accountRequests = 0;
  await page.route('**/api/accounting/ledger/context', (route) => {
    accountRequests += 1;
    return accountRequests === 1
      ? json(route, 500, { error: 'خطای آزمایشی حساب‌ها' })
      : json(route, 200, context('ACCOUNTING_MANAGER'));
  });

  await page.goto('/dashboard/accounting/supply-chain');
  await expect(page.getByText('فاکتور قطعی تأمین‌کننده‌ای ثبت نشده است.')).toBeVisible();
  expect(accountRequests).toBe(0);
  await page.getByRole('button', { name: 'قواعد ثبت' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'خطای آزمایشی حساب‌ها' })).toBeVisible();
  await expect(page.getByText('قاعده ثبتی تعریف نشده است.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'فعال‌سازی نسخه' })).toHaveCount(0);
  await page.getByRole('button', { name: 'تلاش دوباره' }).click();
  const activate = page.getByRole('button', { name: 'فعال‌سازی نسخه' });
  await expect(activate).toBeDisabled();
  await page.getByRole('combobox', { name: 'نقش حسابی' }).click();
  await page.getByRole('option', { name: 'موجودی مواد و کالا' }).click();
  await expect(activate).toBeDisabled();
  await page.getByRole('combobox', { name: 'حساب معین' }).click();
  await page.getByRole('option', { name: '101001 · صندوق' }).click();
  await expect(activate).toBeEnabled();

  canManagePostingRules = false;
  await page.getByRole('button', { name: 'به‌روزرسانی' }).click();
  await expect(page.getByRole('button', { name: 'قواعد ثبت' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'فعال‌سازی نسخه' })).toHaveCount(0);
  await expect(page.getByText('فاکتور قطعی تأمین‌کننده‌ای ثبت نشده است.')).toBeVisible();
});
