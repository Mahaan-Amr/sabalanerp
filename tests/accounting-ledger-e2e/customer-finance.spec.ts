import { test, expect, type Page } from '@playwright/test';
import { assertNoSeriousAxeViolations } from '../design-system-e2e/support/design-system';
import { installAccountingSessionFixture } from './support/accountingSessionFixture';

const login = async (page: Page) => {
  await page.clock.setFixedTime(new Date('2026-10-25T10:00:00Z'));
  await installAccountingSessionFixture(page);
};
const openSince = '2026-01-01';
const closedMessage = 'این عملیات مالی در حال حاضر در دسترس نیست.';
const context = {
  sourceShareWrites: { status: 'CLOSED', message: closedMessage },
  periods: [{ id: 'period', titlePersian: 'دوره باز', startsAt: '2026-01-01', endsAt: '2026-12-31', fiscalYear: { titlePersian: 'سال مالی' } }],
  rules: [{ id: 'rule', code: 'مشتری', version: 1, effectiveFrom: '2026-01-01', effectiveTo: null, bankClearingAccountId: 'bank', receivableAccountId: 'ar', customerAdvanceAccountId: 'advance' }],
  accounts: [
    { id: 'revenue', code: '401', titlePersian: 'درآمد', financialAccountRequirement: 'FORBIDDEN', partyRequirement: 'FORBIDDEN', statementRole: 'REVENUE', normalSide: 'CREDIT' },
    { id: 'bank', code: '111', titlePersian: 'بانک', financialAccountRequirement: 'REQUIRED', partyRequirement: 'FORBIDDEN', statementRole: 'ASSET', normalSide: 'DEBIT', effectiveFrom: openSince, effectiveTo: null, dimensionRules: [] },
    { id: 'custody', code: '112', titlePersian: 'اسناد نزد صندوق', financialAccountRequirement: 'FORBIDDEN', partyRequirement: 'REQUIRED', statementRole: 'ASSET', normalSide: 'DEBIT', effectiveFrom: openSince, effectiveTo: null, dimensionRules: [] },
  ], financialAccounts: [
    { id: 'financial', titlePersian: 'حساب شرکت', currency: 'IRR', kind: 'BANK', activeFrom: openSince, activeTo: null },
    { id: 'cashbox', titlePersian: 'صندوق شرکت', currency: 'IRR', kind: 'CASH', activeFrom: openSince, activeTo: null },
  ],
  bankFinancialAccounts: [
    { id: 'financial', titlePersian: 'حساب شرکت', currency: 'IRR', kind: 'BANK', activeFrom: openSince, activeTo: null },
  ],
  suppliers: [{ id: 'supplier', displayName: 'تأمین‌کننده آزمون' }], supplierOpenItems: [{ id: 'supplier-debt', supplierPartyId: 'supplier', invoiceNumber: 'S-1', remainingRials: '200' }],
};
const debt = { id: 'debt', kind: 'RECEIVABLE', sourceKind: 'DEBIT', invoiceNumber: 'بدهی آزمون', contractId: null, originalRials: '150', remainingRials: '150', dueAt: '2026-10-01', postedAt: '2026-10-01', ledgerVoucherId: 'v-debt', agingDays: 0 };
const fixture = {
  sourceShareWrites: context.sourceShareWrites, receiptCancellation: context.sourceShareWrites,
  displayName: 'مشتری مالی آزمون', customerId: 'customer', bookId: 'book', profile: { id: 'profile' },
  customer: { trustCategory: 'NORMAL', cardDeletedAt: null }, credit: null, receivableRials: '150', debitOpenRials: '150', standaloneCreditRials: '0', unallocatedCreditRials: '300', netBalanceRials: '-150', refundableRials: '100',
  capabilities: { canViewEvidence: true, canExport: true, canManageTreasury: true, canManageAccount: true, canRefund: true },
  openingSnapshotHash: 'reviewed-snapshot', openingSources: [{ id: 'item:debt', kind: 'RECEIVABLE', description: 'بدهی موجود', amountRials: '30', contractId: null, voucherId: 'v-debt' }],
  openingReview: null, openingAttributions: [], contracts: [], financialRecords: [], receivables: [], payments: [], activityItems: [debt], openItems: [debt], creditAllocations: [],
  treasuryChecks: [{ id: 'check', serialNumber: '123', bankName: 'بانک آزمون', amountRials: '200', clearedRials: '0', unpaidRials: '0', dueAt: '2026-10-14', status: 'RECEIVED', direction: 'RECEIVABLE', events: [{ sequence: 1 }] }],
  receipts: [
    { id: 'cash', amountRials: '100', effectiveAmountRials: '100', remainingRials: '100', refundableRials: '100', componentKind: 'CASH', receiptGroupId: 'group', allocatedRials: '0', refundedRials: '0', occurredAt: '2026-10-01', postedVoucherId: 'v-cash', allocations: [], adjustments: [] },
    { id: 'cheque', amountRials: '200', effectiveAmountRials: '200', remainingRials: '200', refundableRials: '0', componentKind: 'CHECK', receiptGroupId: 'group', checkInstrumentId: 'check', allocatedRials: '0', refundedRials: '0', occurredAt: '2026-10-01', postedVoucherId: 'v-check', allocations: [], adjustments: [] },
  ], refunds: [], movements: [],
};
async function installFixture(page: Page, overrides: Record<string, unknown> = {}) {
  const commands: Record<string, unknown>[] = [];
  await page.route('**/api/accounting/ledger/customer-accounts/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    if (route.request().method() === 'POST') {
      const command = route.request().postDataJSON();
      if (pathname.endsWith('/treasury/allocation-intent')) {
        return route.fulfill({ json: { success: true, data: { status: 'PENDING', idempotencyKey: command.idempotencyKey } } });
      }
      commands.push(command);
      const data = command.sourceAllocations
        ? { id: command.idempotencyKey, allocationIds: command.sourceAllocations.map((_: unknown, i: number) => String(i)) }
        : { id: 'saved' };
      return route.fulfill({ json: { success: true, data } });
    }
    const data = pathname.endsWith('/context') ? { ...context, sourceShareWrites: overrides.sourceShareWrites ?? context.sourceShareWrites, receiptCancellation: overrides.receiptCancellation ?? fixture.receiptCancellation }
      : pathname.endsWith('/allocation-intent') ? { status: 'UNKNOWN' }
        : { ...fixture, ...overrides };
    return route.fulfill({ json: { success: true, data } });
  });
  await page.goto('/dashboard/accounting/customer-accounts/profile');
  await expect(page.getByRole('heading', { name: fixture.displayName })).toBeVisible();
  return commands;
}
async function commonEvidence(page: Page) {
  await page.getByRole('textbox', { name: 'دلیل / شرح عملیات', exact: true }).fill('ثبت با مدرک بررسی حسابدار');
  await page.getByRole('textbox', { name: 'مرجع مستندات', exact: true }).fill('مدرک ۱۴');
}
async function choose(page: Page, label: string, option: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}
test('opening uses the confirmed total and matched source; every changed field requires renewed confirmation', async ({ page }) => {
  await login(page); const commands = await installFixture(page);
  await page.getByRole('button', { name: 'سایر عملیات', exact: true }).click();
  await page.getByRole('button', { name: 'مانده افتتاحیه', exact: true }).click();
  await page.getByRole('textbox', { name: 'مانده کل تأییدشده (تومان)' }).fill('۱۰');
  const openingAmount = page.getByRole('textbox', { name: 'مانده باز تأییدشده قلم (تومان)' });
  await expect(openingAmount).toHaveValue('۳');
  await openingAmount.fill('۱۰');
  await page.getByRole('textbox', { name: 'مدرک تطبیق و شمول این قلم' }).fill('مانده باز تأییدشده در تاریخ مبنا');
  await choose(page, 'حساب مقابل', '401 · درآمد'); await commonEvidence(page);
  await page.getByRole('checkbox', { name: 'هویت مشتری با منبع افتتاحیه تطبیق دارد.' }).check();
  await page.getByRole('checkbox', { name: 'مانده کل و شمول ریز اقلام با مدرک معتبر تأیید شده‌اند.' }).check();
  const confirmation = page.getByRole('checkbox', { name: 'اطلاعات و اثر مالی را بررسی کردم؛ ثبت قطعی انجام شود.' });
  await confirmation.check(); await page.getByRole('textbox', { name: 'مرجع مستندات', exact: true }).fill('مدرک ۱۵');
  await expect(confirmation).not.toBeChecked(); await expect(page.getByRole('button', { name: 'ثبت قطعی', exact: true })).toBeDisabled();
  await confirmation.check(); await page.getByRole('button', { name: 'ثبت قطعی', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(commands[0].amountRials).toBe('100');
  expect(commands[0].openingReview).toMatchObject({ expectedSnapshotHash: 'reviewed-snapshot', identityConfirmed: true, totalConfirmed: true, lines: [{ amountRials: '100', existingSourceIds: ['item:debt'] }] });
});
test('accountant confirms the cash and uncleared cheque shares together; refund hides uncollected cheque', async ({ page }) => {
  await login(page); const commands = await installFixture(page);
  await page.getByRole('button', { name: 'سایر عملیات', exact: true }).click(); await page.getByRole('button', { name: 'تخصیص اعتبار', exact: true }).click();
  const workspace = page.getByRole('region', { name: 'تخصیص به بدهی‌های مشتری', exact: true });
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: /^چک/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب بدهی آزمون', exact: true }).check();
  await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  await workspace.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  await expect.poll(() => commands.length).toBe(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(commands[0].sourceAllocations).toEqual([{ receiptId: 'cash', allocations: [{ openItemId: 'debt', amountRials: '100' }] }, { receiptId: 'cheque', allocations: [{ openItemId: 'debt', amountRials: '50' }] }]);
  await page.getByRole('button', { name: 'سایر عملیات', exact: true }).click(); await page.getByRole('button', { name: 'استرداد وجه', exact: true }).click();
  await page.getByRole('combobox', { name: 'منبع وجه' }).click();
  await expect(page.getByRole('option').filter({ hasText: 'نقدی' })).toHaveCount(1);
  await expect(page.getByRole('option').filter({ hasText: 'چک' })).toHaveCount(0);
  await page.keyboard.press('Escape'); await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/accounting-ledger/customer-finance-mobile.png', fullPage: true });
});

test('replacement bank receipt posts one linked command and preserves confirmation during the request', async ({ page }) => {
  await login(page); const commands = await installFixture(page, { receiptCancellation: { status: 'AVAILABLE' } });
  await page.getByRole('button', { name: 'ثبت دریافت', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'ثبت دریافت' });
  await expect(dialog.getByRole('button', { name: 'افزودن ابزار دریافت' })).toHaveCount(0);
  await dialog.getByRole('textbox', { name: 'مبلغ واریز (تومان)', exact: true }).fill('۱۲۳٫۴');
  await expect(dialog.getByText('۱۲۳٫۴ تومان', { exact: true })).toBeVisible();
  await dialog.getByRole('combobox', { name: 'حساب بانکی دریافت', exact: true }).click();
  await expect(page.getByRole('option', { name: 'صندوق شرکت', exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: 'حساب شرکت', exact: true }).click();
  await dialog.getByRole('button', { name: /جایگزینی دریافت لغوشده/ }).click();
  await dialog.getByRole('textbox', { name: 'شناسه سند لغو' }).fill('offset-123');
  await commonEvidence(page); await assertNoSeriousAxeViolations(page);
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury', async route => {
    commands.push(route.request().postDataJSON()); await waiting;
    await route.fulfill({ json: { success: true, data: { id: 'saved' } } });
  });
  await page.route('**/api/accounting/ledger/customer-accounts/profile', route =>
    route.fulfill({ status: 503, json: { success: false, error: 'Refresh failed' } }));
  await dialog.getByRole('checkbox', { name: /اطلاعات و اثر مالی/ }).check();
  await dialog.getByRole('button', { name: 'ثبت قطعی', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'در حال ثبت…', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape'); await expect(dialog).toBeVisible();
  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({ kind: 'RECEIPT', amountRials: '1234', financialAccountId: 'financial', bankLedgerId: 'bank', replacesCancellationVoucherId: 'offset-123' });
  expect(commands[0]).not.toHaveProperty('parts');
  release();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('ثبت دریافت با موفقیت ثبت شد.', { exact: true })).toBeVisible();
  await expect(page.getByText('بازخوانی مانده‌ها پس از ثبت انجام نشد.', { exact: true })).toBeVisible();
});

test('edit access alone cannot open manager-only voucher evidence', async ({ page }) => {
  await login(page);
  await installFixture(page, { capabilities: { ...fixture.capabilities, canViewEvidence: false } });
  await page.getByText('دریافت‌ها و چک‌ها', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'سند دریافت', exact: true })).toBeDisabled();
  await expect(page.getByText(/مشاهدهٔ سند و مستندات به دسترسی مدیریت حسابداری نیاز دارد/)).toBeVisible();
});

test('reviewing an allocated receipt sends the exact debt shares and never initiates a refund', async ({ page }) => {
  await login(page);
  const lines = [{ openItemId: debt.id, amountRials: '40' }];
  const commands = await installFixture(page, {
    capabilities: { ...fixture.capabilities, canReverseSettlement: true }, receiptCancellation: { status: 'AVAILABLE' }, netBalanceRials: '50', unallocatedCreditRials: '60',
    receipts: [{ ...fixture.receipts[0], allocatedRials: '40', remainingRials: '60',
      allocations: [{ id: 'a', createdAt: '2026-10-01', ledgerVoucherId: 'v-a', reversedAt: null, lines }] }],
  });
  await page.getByRole('button', { name: 'سایر عملیات', exact: true }).click();
  await page.getByRole('button', { name: 'لغو دریافت', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'لغو دریافت' });
  await dialog.getByRole('combobox', { name: 'منبع وجه' }).click();
  await page.getByRole('option', { name: /۱۰ تومان/ }).click();
  await expect(dialog.getByText(/بازگشت بدهی.*بدهی آزمون.*۴ تومان/)).toBeVisible();
  await expect(dialog.getByText(/بدهکار.*۱۵ تومان/)).toBeVisible();
  await commonEvidence(page);
  const submit = dialog.getByRole('button', { name: 'ثبت قطعی', exact: true });
  await expect(submit).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /اطلاعات و اثر مالی/ }).check();
  await submit.click();
  await expect(dialog).toHaveCount(0);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({ kind: 'CANCEL_RECEIPT', amountRials: '0', receiptId: 'cash',
    expectedAmountRials: '100', reversals: [{ allocationId: 'a', lines }] });
});

test('cheque endorsement loads the selected supplier obligations and submits their allocation', async ({ page }) => {
  await login(page);
  const commands = await installFixture(page, { sourceShareWrites: { status: 'AVAILABLE' } });
  const requests: Record<string, string>[] = [];
  await page.route('**/customer-accounts/profile/context*', route => {
    const params = new URL(route.request().url()).searchParams;
    requests.push(Object.fromEntries(params));
    return route.fulfill({ json: { success: true, data: { ...context, sourceShareWrites: { status: 'AVAILABLE' },
      supplierOpenItems: params.get('supplierPartyId') === 'supplier' ? context.supplierOpenItems : [] } } });
  });
  await page.getByRole('button', { name: 'سایر عملیات', exact: true }).click();
  await page.getByRole('button', { name: 'خرج‌کردن چک مشتری', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'خرج‌کردن چک مشتری' });
  await expect(dialog.getByRole('combobox', { name: 'گیرنده چک' })).toBeVisible();
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) expect(request).toEqual({ operation: 'CHECK_ENDORSE' });
  await dialog.getByRole('combobox', { name: 'منبع وجه' }).click();
  await page.getByRole('option', { name: /چک/ }).click();
  await choose(page, 'گیرنده چک', 'تأمین‌کننده آزمون');
  await dialog.getByRole('textbox', { name: 'تخصیص به فاکتور S-1' }).fill('۵');
  expect(requests.at(-1)).toEqual({ operation: 'CHECK_ENDORSE', supplierPartyId: 'supplier' });
  await commonEvidence(page);
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'ثبت قطعی', exact: true }).click();
  await expect.poll(() => commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({ kind: 'CHECK_ENDORSE', supplierPartyId: 'supplier', receiptId: 'cheque',
    allocations: [{ openItemId: 'supplier-debt', amountRials: '50' }] });
});

test('source-share operations report closure before collecting any evidence', async ({ page }) => {
  await login(page);
  const commands = await installFixture(page, { capabilities: { ...fixture.capabilities, canReverseSettlement: true }, openingReview: { evidence: { review: { lines: [] } } } });
  for (const operation of [
    'اصلاح دریافت', 'لغو دریافت', 'تطبیق ابزار یا اصلاح بانک دریافت', 'واگذاری چک به بانک', 'وصول / عدم پرداخت چک',
    'خرج‌کردن چک مشتری', 'بازگشت چک از گیرنده', 'تطبیق انتساب افتتاحیه',
  ]) {
    await page.getByRole('button', { name: 'سایر عملیات', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'عملیات حساب' });
    const button = dialog.getByRole('button', { name: operation, exact: true });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute('title', 'این عملیات در نسخه جاری فعال نشده است.');
    await expect(dialog.getByRole('textbox')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'ثبت قطعی', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  expect(commands).toHaveLength(0);
});

test('resolved receipt history retains the original amount and linked correction evidence', async ({ page }) => {
  await login(page); await installFixture(page, { receiptHistory: [{ id: 'legacy', amountRials: '320', effectiveAmountRials: '300', occurredAt: '2026-10-01', resolutionOccurredAt: '2026-10-10', postedVoucherId: 'v-original',
    adjustments: [{ id: 'adjustment', deltaRials: '-20', reason: 'اصلاح مستند قبلی', reference: 'مرجع اصلاح قدیمی', occurredAt: '2026-10-02', ledgerVoucherId: 'v-adjustment' }] }] });
  await page.getByRole('button', { name: 'دریافت‌ها و چک‌ها', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'سابقه دریافت‌های تطبیق‌شده', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'سند دریافت اولیه', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /اصلاح مستند قبلی/ }).click();
  await expect(page.getByText(/مرجع اصلاح قدیمی/)).toBeVisible(); await expect(page.getByRole('button', { name: 'سند اصلاح قبلی', exact: true })).toBeVisible();
});

test('missing customer rule points to rule setup while an open period is preserved', async ({ page }) => {
  await login(page); await installFixture(page);
  await page.route('**/api/accounting/ledger/customer-accounts/profile/context*', route => route.fulfill({ json: { success: true, data: { ...context, rules: [] } } }));
  await page.getByRole('button', { name: 'سایر عملیات', exact: true }).click();
  await page.getByRole('button', { name: 'مانده افتتاحیه', exact: true }).click();
  await expect(page.getByText('قاعده ثبت حسابداری مشتری تعریف نشده است.', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'تعریف قاعده مشتری', exact: true })).toHaveAttribute('href', '/dashboard/accounting/ledger/customer-rules');
  await expect(page.getByText('دوره مالی بازی تعریف نشده است.', { exact: true })).toHaveCount(0);
});

test('money fields group digits while preserving exact signed rials through blur and submission', async ({ page }) => {
  await login(page); const commands = await installFixture(page);
  await page.getByRole('button', { name: 'سایر عملیات', exact: true }).click();
  await page.getByRole('button', { name: 'ثبت بستانکاری', exact: true }).click();
  const money = page.getByRole('textbox', { name: 'مبلغ (تومان)', exact: true });
  await money.fill('۹۰۰۷۱۹۹۲۵۴۷۴۰۹۹٫۳'); await money.press('Tab');
  await expect(money).toHaveValue('۹۰۰٬۷۱۹٬۹۲۵٬۴۷۴٬۰۹۹٫۳');
  await money.fill('۳۰٬۰۰۰٬۰۰۰'); await money.press('Tab');
  await expect(money).toHaveValue('۳۰٬۰۰۰٬۰۰۰');
  await choose(page, 'حساب مقابل', '401 · درآمد'); await commonEvidence(page);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'ثبت قطعی', exact: true }).click();
  await expect.poll(() => commands.length).toBe(1); expect(commands[0].amountRials).toBe('300000000');
});

test('invoice and contract show exact linked opening, active receipt share and remaining balance without duplicating an invoice', async ({ page }) => {
  await login(page); await installFixture(page, {
    contracts: [{ id: 'contract', contractNumber: '100185', titlePersian: 'قرارداد آموزشی', totalAmount: '930884700', currency: 'IRR', status: 'APPROVED', isInactive: false, createdAt: '2026-01-01', customerCreditAmountRials: '0' }],
    financialRecords: [{ id: 'record', contractId: 'contract', kind: 'INVOICE_CANDIDATE', status: 'ISSUED', amount: '930884700', currency: 'IRR', systemInvoiceNumber: '987', createdAt: '2026-01-01' }],
    activityItems: [{ ...debt, sourceKind: 'OPENING', contractId: 'contract', financialRecordId: 'record', originalRials: '1000000000', remainingRials: '700000000' }],
    receipts: [{ ...fixture.receipts[0], amountRials: '300000000', effectiveAmountRials: '300000000', allocatedRials: '300000000', allocations: [{ id: 'allocation', createdAt: '2026-10-01', reversedAt: null, ledgerVoucherId: 'v-alloc', lines: [{ openItemId: 'debt', amountRials: '300000000' }] }] }],
  });
  await page.getByRole('button', { name: /رکوردها و دریافتنی‌ها/ }).click();
  const linked = page.getByRole('region', { name: 'اقلام قطعی فاکتور 987', exact: true });
  await expect(linked).toBeVisible();
  await expect(linked.getByText('۷۰٬۰۰۰٬۰۰۰ تومان', { exact: true })).toBeVisible();
  await expect(linked.getByText('۳۰٬۰۰۰٬۰۰۰ تومان', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('۹۳٬۰۸۸٬۴۷۰ تومان', { exact: true }).last()).toBeVisible();
  await linked.getByRole('button', { name: /منابع تخصیص فعال/ }).click();
  await expect(linked.getByText(/سهم این بدهی: ۳۰٬۰۰۰٬۰۰۰ تومان/)).toBeVisible();
  await page.getByRole('button', { name: /قراردادها/ }).filter({ hasText: 'قراردادها' }).click();
  await expect(page.getByRole('region', { name: 'اقلام قطعی قرارداد 100185', exact: true })).toBeVisible();
});

test('signed balance input preserves negative and empty text and invalidates confirmation on amount edit', async ({ page }) => {
  await login(page); const commands = await installFixture(page);
  await page.getByRole('button', { name: 'سایر عملیات', exact: true }).click(); await page.getByRole('button', { name: 'تنظیم مانده', exact: true }).click();
  const money = page.getByRole('textbox', { name: 'مانده مطلوب (تومان)', exact: true });
  await expect(money).toHaveValue('-۱۵');
  await money.fill(''); await money.press('Tab'); await expect(money).toHaveValue('');
  await money.fill('-۳۰۰۰۰۰۰۰'); await money.press('Tab'); await expect(money).toHaveValue('-۳۰٬۰۰۰٬۰۰۰');
  await choose(page, 'حساب مقابل', '401 · درآمد'); await commonEvidence(page); await page.getByRole('checkbox').check();
  await money.fill('-۲۰۰۰۰۰۰۰'); await money.press('Tab'); await expect(page.getByRole('checkbox')).not.toBeChecked();
  await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'ثبت قطعی', exact: true }).click();
  await expect.poll(() => commands.length).toBe(1); expect(commands[0].amountRials).toBe('-200000000');
});
test('customer receipt attaches a Treasury cheque and allocates an uncleared receipt through the single-source command', async ({ page }) => {
  await login(page);
  const candidate = {
    id: 'existing', serialNumber: '80021', bankName: 'بانک خزانه', amountRials: '500',
    dueAt: '2026-12-19T00:00:00.000Z', receivedAt: '2026-10-25T13:14:15.265Z',
  };
  const commands: Record<string, unknown>[] = [];
  await page.route('**/api/accounting/ledger/customer-accounts/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/treasury') && route.request().method() === 'POST') {
      commands.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true, data: { id: 'saved' } } });
    }
    const data = path.endsWith('/context') ? { ...context, chequeReceiptWrites: { status: 'AVAILABLE' } }
      : path.endsWith('/allocation-intent') ? { status: 'CLOSED' }
        : { ...fixture, chequeReceiptCandidates: [candidate] };
    return route.fulfill({ json: { success: true, data } });
  });

  await page.goto('/dashboard/accounting/customer-accounts/profile');
  await page.getByRole('button', { name: 'ثبت دریافت', exact: true }).click();
  const receiptDialog = page.getByRole('dialog', { name: 'ثبت دریافت', exact: true });
  await receiptDialog.getByRole('button', { name: 'چک', exact: true }).click();
  await receiptDialog.getByRole('button', { name: 'چک موجود خزانه' }).click();
  await choose(page, 'چک دریافت‌شده در خزانه', '80021 · بانک خزانه · ۵۰ تومان');
  await expect(receiptDialog.getByText('سررسید چک', { exact: true })).toBeVisible();
  await expect(receiptDialog.getByText('تاریخ تحویل', { exact: true })).toBeVisible();
  await expect(receiptDialog.getByRole('textbox', { name: 'مبلغ چک (تومان)' })).toHaveCount(0);
  await choose(page, 'حساب مالی نگهداری چک', 'صندوق شرکت');
  await choose(page, 'معین اسناد دریافتنی نزد صندوق', '112 · اسناد نزد صندوق');
  await commonEvidence(page);
  await receiptDialog.getByRole('checkbox', { name: /اطلاعات و اثر مالی/ }).check();
  await receiptDialog.getByRole('button', { name: 'ثبت قطعی', exact: true }).click();
  await expect(receiptDialog).toHaveCount(0);
  expect(commands[0]).toMatchObject({ kind: 'RECEIPT', amountRials: '0', occurredAt: candidate.receivedAt,
    financialAccountId: 'cashbox', cheque: { assetLedgerId: 'custody', existingCheckId: candidate.id } });
  expect(commands[0]).not.toHaveProperty('parts');
  expect(commands[0]).not.toHaveProperty('bankLedgerId');

  await page.getByRole('button', { name: 'تخصیص به بدهی', exact: true }).click();
  await page.getByRole('button', { name: 'تخصیص دریافت چکی', exact: true }).click();
  const allocation = page.getByRole('dialog', { name: 'تخصیص دریافت چکی', exact: true });
  await allocation.getByRole('combobox', { name: 'منبع وجه' }).click();
  await page.getByRole('option', { name: /^چک.*۲۰ تومان$/ }).click();
  await allocation.getByRole('textbox', { name: 'بدهی آزمون' }).fill('۰٫۱');
  await commonEvidence(page);
  await allocation.getByRole('checkbox').check();
  await allocation.getByRole('button', { name: 'ثبت قطعی', exact: true }).click();
  await expect(allocation).toHaveCount(0);
  expect(commands[1]).toMatchObject({ kind: 'ALLOCATION', receiptId: 'cheque',
    allocations: [{ openItemId: 'debt', amountRials: '1' }] });
  expect(commands[1]).not.toHaveProperty('sourceAllocations');
});

test('Persian cheque collection and partial dishonour retry preserve exact rials and the command key', async ({ page }) => {
  await login(page);
  await installFixture(page, {
    sourceShareWrites: { status: 'AVAILABLE' },
    treasuryChecks: [{ ...fixture.treasuryChecks[0], amountRials: '1235' }],
    receipts: [{ ...fixture.receipts[1], amountRials: '1235', effectiveAmountRials: '1235', remainingRials: '1235' }],
  });
  const commands: Record<string, unknown>[] = [];
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury', route => {
    commands.push(route.request().postDataJSON());
    if (commands.length === 1) return route.fulfill({ status: 503, json: { success: false } });
    return route.fulfill({ json: { success: true, data: { id: 'saved' } } });
  });
  await page.getByRole('button', { name: 'سایر عملیات', exact: true }).click();
  await page.getByRole('button', { name: 'وصول / عدم پرداخت چک', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'وصول / عدم پرداخت چک' });
  await dialog.getByRole('combobox', { name: 'منبع وجه' }).click();
  await page.getByRole('option', { name: /چک.*۱۲۳٫۵ تومان/ }).click();
  await choose(page, 'حساب مالی', 'حساب شرکت');
  const amount = dialog.getByRole('textbox', { name: 'مبلغ وصول‌شده (تومان)' });
  await amount.fill('۱۲۳٫۴');
  await dialog.getByRole('textbox', { name: 'مبلغ پرداخت‌نشده (تومان)' }).fill('۰٫۱');
  await commonEvidence(page);
  await expect(dialog).toContainText('۱۴۰۵/۰۸/۰۳');
  await expect(dialog).toContainText('۱۲۳٫۴ تومان');
  await expect(dialog).toContainText('۰٫۱ تومان');
  await dialog.getByRole('checkbox', { name: /اطلاعات و اثر مالی/ }).check();
  const submit = dialog.getByRole('button', { name: 'ثبت قطعی', exact: true });
  await submit.click();
  await expect.poll(() => commands.length).toBe(1);
  await expect(amount).toHaveValue('۱۲۳٫۴');
  await submit.click();
  await expect(dialog).toHaveCount(0);
  expect(commands[0]).toMatchObject({ kind: 'CHECK_SETTLE', receiptId: 'cheque', amountRials: '1234',
    unpaidRials: '1', occurredAt: '2026-10-25T00:00:00.000Z' });
  expect(commands[0].idempotencyKey).toBeTruthy();
  expect(commands[1]).toEqual(commands[0]);
});

test('legacy overpayment stays separate and an outgoing transfer opens only a manager preview', async ({page}) => {
  await login(page);
  const commands = await installFixture(page, {
    capabilities: { ...fixture.capabilities, canReverseSettlement: true },
    activityItems: [debt, { ...debt, id:'out', description:'انتقال آزمایشی', sourceKind:'TRANSFER_OUT',
      ledgerVoucherId:'transfer-12345678', remainingRials:'0' }],
    reconciliation: { issues: [], recognition: [], commercial: [{
      status:'CONFLICT', flags:['OVERPAID'], itemId:'legacy', invoiceNumber:'۱۲۳۴', originalRials:'101',
      paidRials:'105', remainingRials:'0', invoiceRials:'101', sepidarRials:'101', overpaidRials:'4',
      ledgerRials:null, verifiedRemainingRials:null,
    }] },
  });
  await page.getByRole('button',{name:'بررسی مغایرت‌ها'}).click();
  await expect(page.getByRole('region',{name:'بررسی سوابق تجاری'})).toBeFocused();
  await expect(page.getByRole('button',{name:/تطبیق سوابق تجاری/})).toHaveAttribute('aria-expanded','true');
  await expect(page.getByText('اضافه‌پرداخت', {exact:true})).toBeVisible();
  await expect(page.getByText('مغایرت سند', {exact:true})).toBeVisible();
  await page.getByRole('button',{name:'سایر عملیات',exact:true}).click();
  await page.getByRole('button',{name:'برگشت انتقال اعتبار',exact:true}).click();
  await page.getByRole('combobox',{name:'انتقال خروجی',exact:true}).click();
  await page.getByRole('option',{name:/انتقال آزمایشی/}).click();
  await expect(page.getByText('مبلغ برگشت به منبع اولیه',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'ثبت قطعی',exact:true})).toBeDisabled();
  expect(commands).toHaveLength(0);
});
