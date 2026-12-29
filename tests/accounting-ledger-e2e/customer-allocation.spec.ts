import { test, expect, type Page } from '@playwright/test';
import { installAccountingSessionFixture } from './support/accountingSessionFixture';
import { assertNoHorizontalOverflow, assertNoSeriousAxeViolations, setViewportAndZoom, setTheme } from '../design-system-e2e/support/design-system';

const context = {
  periods: [{ id: 'period', titlePersian: 'دوره باز', startsAt: '2026-01-01', endsAt: '2026-12-31', fiscalYear: { titlePersian: 'سال مالی' } }],
  rules: [{ id: 'rule', code: 'مشتری', version: 1, effectiveFrom: '2026-01-01', effectiveTo: null, bankClearingAccountId: 'bank', receivableAccountId: 'ar', customerAdvanceAccountId: 'advance' }],
  accounts: [], financialAccounts: [],
};
const item = (id: string, invoiceNumber: string, remainingRials: string, contractId: string | null, kind = 'RECEIVABLE') => ({
  id, invoiceNumber, remainingRials, originalRials: remainingRials, contractId, kind, sourceKind: 'DEBIT', description: null,
  dueAt: '2026-10-01', postedAt: '2026-10-01', ledgerVoucherId: `v-${id}`, agingDays: 2,
});
const debts = [item('d1', 'فاکتور ۹۸۷', '700000000', 'c1'), item('d2', 'فاکتور ۱۰۱۲', '250000000', 'c1'), item('d3', 'هزینه حمل مستقل', '11', null)];
const credit = item('credit', 'تخفیف توافقی', '100000000', null, 'CREDIT');
const receipt = (id: string, amountRials: string, componentKind: string) => ({
  id, amountRials, effectiveAmountRials: amountRials, remainingRials: amountRials, componentKind,
  allocatedRials: '0', refundedRials: '0', occurredAt: '2026-10-01', postedVoucherId: `v-${id}`, allocations: [],
  ...(componentKind === 'CHECK' ? { checkInstrumentId: 'check' } : {}),
});
const fixture = {
  displayName: 'مشتری تخصیص گروهی', customerId: 'customer', bookId: 'book', profile: { id: 'profile' },
  customer: { trustCategory: 'NORMAL', cardDeletedAt: null }, credit: null,
  receivableRials: '850000011', debitOpenRials: '950000011', unallocatedCreditRials: '800000000', standaloneCreditRials: '100000000', netBalanceRials: '50000011',
  capabilities: { canExport: true, canManageTreasury: true, canManageAccount: true, canRefund: true },
  contracts: [
    { id: 'c1', contractNumber: '۱۰۰۱۸۵', titlePersian: 'سنگ نما', totalAmount: '100000000', currency: 'IRT', status: 'SIGNED', createdAt: '2026-10-01', isInactive: false, customerCreditAmountRials: '0' },
    { id: 'c2', contractNumber: '۱۰۰۱۸۴', titlePersian: 'بدون بدهی قطعی', totalAmount: '900000000', currency: 'IRT', status: 'SIGNED', createdAt: '2026-10-01', isInactive: false, customerCreditAmountRials: '0' },
  ],
  financialRecords: [], receivables: [], payments: [], refunds: [], movements: [], creditAllocations: [],
  activityItems: [...debts, credit], openItems: [...debts, credit],
  receipts: [receipt('cash', '500000000', 'CASH'), receipt('cheque', '300000000', 'CHECK')],
  treasuryChecks: [{ id: 'check', serialNumber: '۱۲۳', bankName: 'بانک آزمون', amountRials: '300000000', dueAt: '2026-12-01', status: 'RECEIVED', direction: 'RECEIVABLE' }],
};
function groupedResult(command: { idempotencyKey: string; sourceAllocations: unknown[] }) {
  return { id: command.idempotencyKey, allocationIds: command.sourceAllocations.map((_, i) => String(i)) };
}
async function openWorkspace(page: Page, transform = (data: typeof fixture) => data, discovery?: Record<string, unknown> | 'CLOSED', accountId = 'profile') {
  await installAccountingSessionFixture(page);
  const commands: any[] = [];
  await page.route('**/api/accounting/ledger/customer-accounts/**', route => {
    const path = new URL(route.request().url()).pathname;
    const serverCommand = typeof discovery === 'object' ? discovery : undefined;
    if (path.endsWith('/treasury/allocation-intent')) {
      const data = route.request().method() === 'GET'
        ? serverCommand?.status === 'BLOCKED' || serverCommand?.status === 'CLOSED' ? serverCommand
          : serverCommand ? { status: 'PENDING', accountId: 'profile', createdAt: '2026-03-21T09:58:00Z', idempotencyKey: serverCommand.idempotencyKey, command: serverCommand } : { status: discovery ?? 'UNKNOWN' }
        : { status: 'PENDING', idempotencyKey: route.request().postDataJSON().idempotencyKey };
      return route.fulfill({ json: { success: true, data } });
    }
    if (path.includes('/treasury/allocation-intent/')) {
      const canceled = path.endsWith('/cancel') && serverCommand &&
        route.request().postDataJSON().idempotencyKey === serverCommand.idempotencyKey;
      if (canceled && serverCommand) serverCommand.status = 'CLOSED';
      return route.fulfill({ json: { success: true, data: { status: canceled ? 'CANCELED' : 'UNKNOWN' } } });
    }
    if (route.request().method() !== 'GET') {
      commands.push(route.request().postDataJSON());
      const command = route.request().postDataJSON();
      if (command.kind === 'RELEASE_INVOICE') return route.fulfill({json:{success:true,data:{id:'released'}}});
      return route.fulfill({ json: { success: true, data: groupedResult(command) } });
    }
    return route.fulfill({ json: { success: true, data: new URL(route.request().url()).pathname.endsWith('/context') ? context : transform(fixture) } });
  });
  await page.goto(`/dashboard/accounting/customer-accounts/${encodeURIComponent(accountId)}`);
  if (transform(fixture).capabilities.canManageTreasury) await page.getByRole('button', { name: 'تخصیص به بدهی', exact: true }).click();
  else await page.getByRole('button', { name: 'تخصیص', exact: true }).click();
  const workspace = page.getByRole('region', { name: 'تخصیص به بدهی‌های مشتری', exact: true });
  await expect(workspace).toBeVisible();
  return { workspace, commands };
}

test('after canceling a local key, the workspace discovers another pending server key before allowing edits', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page);
  let discoverOther = false;
  let localCommand: any;
  const other = {
    kind: 'ALLOCATION', amountRials: '0', allocations: [], sourceAllocations: [{ receiptId: 'cash', allocations: [{ openItemId: 'd1', amountRials: '20' }] }],
    occurredAt: '2026-10-01T00:00:00.000Z', periodId: 'period', postingRuleId: 'rule', confirmed: true,
    reason: 'تخصیص ثبت شده در دستگاه دوم', reference: 'درخواست دستگاه دوم', idempotencyKey: 'ea8cef1d-859c-4847-8b6b-a1be5eca371c',
  };
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury/allocation-intent', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { success: true, data: discoverOther
      ? { status: 'PENDING', accountId: 'profile', idempotencyKey: other.idempotencyKey, command: other }
      : { status: 'UNKNOWN' } } });
    localCommand = route.request().postDataJSON();
    return route.fulfill({ status: 409, json: { success: false, code: 'ALLOCATION_INTENT_PENDING' } });
  });
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury/allocation-intent/cancel', route => {
    expect(route.request().postDataJSON()).toEqual(localCommand);
    discoverOther = true;
    return route.fulfill({ json: { success: true, data: { status: 'CANCELED' } } });
  });
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
  await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  const review = await prepareDirectAllocation(page);
  await page.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  await review.getByRole('button', { name: 'لغو درخواست تخصیص', exact: true }).click();
  await workspace.getByRole('button', { name: 'ادامه بررسی درخواست قبلی', exact: true }).click();
  await expect(workspace.getByText('درخواست تخصیص لغو شد.')).toHaveCount(0);
  await expect(workspace.getByRole('button', { name: 'ثبت تخصیص', exact: true })).toHaveCount(0);
  await expect(review.getByText(other.reference, { exact: true })).toBeVisible();
  expect(commands).toHaveLength(0);
});

test('an authorized manager supplies a reason and cancels only the discovered pending intent', async ({ page }) => {
  const discovery = { status: 'BLOCKED', reconciliationId: 'pending-intent' };
  const { workspace, commands } = await openWorkspace(page, data => data, discovery);
  const requests: unknown[] = [];
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury/allocation-intent/reconcile', route => {
    requests.push(route.request().postDataJSON());
    discovery.status = 'CLOSED';
    return route.fulfill({ json: { success: true, data: { status: 'CANCELED' } } });
  });
  await workspace.getByRole('button', { name: 'تعیین تکلیف درخواست معلق', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'تعیین تکلیف درخواست معلق', exact: true });
  const submit = dialog.getByRole('button', { name: 'لغو درخواست معلق', exact: true });
  await expect(submit).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'دلیل لغو' }).fill('مالک دیگر دسترسی خزانه ندارد.');
  await submit.click();
  await expect(workspace.getByText('درخواست معلق لغو شد.', { exact: true })).toBeVisible();
  expect(requests).toEqual([{ intentId: 'pending-intent', reason: 'مالک دیگر دسترسی خزانه ندارد.' }]);
  expect(commands).toHaveLength(0);
});

test('a closed server capability prevents a new allocation draft', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page, data => data, 'CLOSED');
  await expect(workspace.getByText('ثبت تخصیص گروهی در حال حاضر در دسترس نیست.', { exact: true })).toBeVisible();
  await expect(workspace.getByRole('checkbox', { name: /^نقدی/ })).toBeDisabled();
  await expect(workspace.getByRole('button', { name: 'ثبت تخصیص', exact: true })).toHaveCount(0);
  expect(commands).toHaveLength(0);
});

test('a lost reservation request can be retried explicitly after reload with the exact original command', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page);
  const contextRequest = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/customer-accounts/profile/context'));
  const reservations: unknown[] = [];
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury/allocation-intent', route => {
    if (route.request().method() === 'GET') return route.fallback();
    const command = route.request().postDataJSON();
    reservations.push(command);
    if (reservations.length === 1) return route.abort('failed');
    return route.fulfill({ json: { success: true, data: { status: 'PENDING', idempotencyKey: command.idempotencyKey } } });
  });
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
  await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  const review = await prepareDirectAllocation(page);
  await page.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  expect(Object.fromEntries(new URL((await contextRequest).url()).searchParams)).toEqual({ operation: 'ALLOCATION' });
  await expect(review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true })).toBeEnabled();
  expect(commands).toHaveLength(0);
  await page.reload();
  await page.getByRole('button', { name: 'تخصیص به بدهی', exact: true }).click();
  await workspace.getByRole('button', { name: 'ادامه بررسی درخواست قبلی', exact: true }).click();
  expect(reservations).toHaveLength(1);
  await review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true }).click();
  await expect(review).toHaveCount(0);
  expect(reservations).toEqual([commands[0], commands[0]]);
  expect(commands).toHaveLength(1);
});

test('a fresh browser discovers and cancels the authoritative pending request without posting it', async ({ page }) => {
  const command = {
    kind: 'ALLOCATION', amountRials: '0', allocations: [], sourceAllocations: [{ receiptId: 'cash', allocations: [{ openItemId: 'd1', amountRials: '1' }] }],
    occurredAt: '2026-10-01T00:00:00.000Z', periodId: 'period', postingRuleId: 'rule', reason: 'تخصیص با مدرک مشتری',
    reference: 'نامه تخصیص', confirmed: true, idempotencyKey: '11c890ec-4697-418e-8bd7-08d502cb1100',
  };
  const { workspace, commands } = await openWorkspace(page, data => data, command, 'customer:customer');
  await workspace.getByRole('button', { name: 'ادامه بررسی درخواست قبلی', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'بررسی و تأیید تخصیص', exact: true });
  await expect(review.getByText('۱ ریال', { exact: true })).toBeVisible();
  await expect(review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true })).toHaveCount(0);
  await review.getByRole('button', { name: 'لغو درخواست تخصیص', exact: true }).click();
  await expect(workspace.getByText('درخواست تخصیص لغو شد.', { exact: true })).toBeVisible();
  expect(commands).toHaveLength(0);
});

async function prepareDirectAllocation(page: Page) {
  const review = page.getByRole('dialog', { name: 'بررسی و تأیید تخصیص', exact: true });
  await expect(review).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ثبت تخصیص', exact: true })).toBeEnabled();
  return review;
}

test('accountant reviews several debts and sources in the approved editable table before one confirmed rial command', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page);
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await expect(workspace.getByText('بدهی قطعی قابل تخصیص ندارد', { exact: true })).toBeVisible();
  await workspace.getByRole('checkbox', { name: /^چک/ }).check();
  await workspace.getByRole('checkbox', { name: 'بستانکاری · تخفیف توافقی', exact: true }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب فاکتور ۹۸۷', exact: true }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب فاکتور ۱۰۱۲', exact: true }).check();
  await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  await expect(workspace.getByRole('textbox', { name: 'تخصیص فاکتور ۹۸۷', exact: true })).toHaveValue('۷۰۰٬۰۰۰٬۰۰۰');
  await expect(workspace.getByRole('textbox', { name: 'تخصیص فاکتور ۱۰۱۲', exact: true })).toHaveValue('۲۰۰٬۰۰۰٬۰۰۰');
  expect(commands).toHaveLength(0);
  const review = await prepareDirectAllocation(page);
  await workspace.getByRole('button', { name: /^مشخصات ثبت/ }).click();
  await workspace.getByRole('textbox', { name: 'دلیل / شرح عملیات', exact: true }).fill('تخصیص گروهی با مدرک مشتری');
  const reference = workspace.getByRole('textbox', { name: 'مرجع مستندات', exact: true });
  await reference.fill('');
  const post = workspace.getByRole('button', { name: 'ثبت تخصیص', exact: true });
  await expect(post).toBeDisabled();
  await reference.fill('نامه ۱۵');
  await post.click();
  await expect.poll(() => commands.length).toBe(1);
  await expect(review).toHaveCount(0);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({ kind: 'ALLOCATION', periodId: 'period', postingRuleId: 'rule', confirmed: true, reference: 'نامه ۱۵', sourceAllocations: [
    { receiptId: 'cash', allocations: [{ openItemId: 'd1', amountRials: '500000000' }] },
    { receiptId: 'cheque', allocations: [{ openItemId: 'd1', amountRials: '200000000' }, { openItemId: 'd2', amountRials: '100000000' }] },
    { creditItemId: 'credit', allocations: [{ openItemId: 'd2', amountRials: '100000000' }] },
  ] });
  expect(commands[0].idempotencyKey).toBeTruthy();
});

test('a conflict without authoritative final status keeps the entered request locked', async ({ page }) => {
  let exhausted = false;
  const { workspace } = await openWorkspace(page, data => exhausted ? { ...data, receipts: [data.receipts[1]] } : data);
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب فاکتور ۹۸۷', exact: true }).check();
  await workspace.getByRole('textbox', { name: 'تخصیص فاکتور ۹۸۷', exact: true }).fill('1');
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury', route => {
    exhausted = true;
    return route.fulfill({ status: 409, json: { success: false, message: 'مانده منبع تغییر کرده است.' } });
  });
  const review = await prepareDirectAllocation(page);
  await page.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  await expect(review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true })).toBeEnabled();
  await review.getByRole('button', { name: 'بازگشت و ویرایش', exact: true }).click();
  await expect(workspace.getByRole('textbox', { name: 'تخصیص فاکتور ۹۸۷', exact: true })).toHaveValue('۱');
  await expect(workspace.getByRole('textbox', { name: 'تخصیص فاکتور ۹۸۷', exact: true })).toBeDisabled();
});

test('one rial precision, pending protection and an unknown result retry keep exactly the same confirmed command', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page);
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
  const amount = workspace.getByRole('textbox', { name: 'تخصیص هزینه حمل مستقل', exact: true });
  await amount.fill('۱٫۱۲');
  await expect(workspace.getByRole('button', { name: 'ثبت تخصیص', exact: true })).toBeDisabled();
  await amount.fill('۱۲');
  await expect(workspace.getByRole('button', { name: 'ثبت تخصیص', exact: true })).toBeDisabled();
  await amount.fill('۱۱');
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury', async route => {
    commands.push(route.request().postDataJSON());
    if (commands.length === 1) { await held; return route.fulfill({ status: 503, json: { success: false, message: 'ارتباط قطع شد.' } }); }
    return route.fulfill({ json: { success: true, data: groupedResult(route.request().postDataJSON()) } });
  });
  const review = await prepareDirectAllocation(page);
  await page.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  await expect(workspace.getByRole('button', { name: 'در حال ثبت…', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(review).toHaveCount(0);
  await expect.poll(() => commands.length).toBe(1);
  release();
  await expect(review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true })).toBeEnabled();
  await expect(review.getByRole('textbox', { name: 'مرجع مستندات', exact: true })).toHaveCount(0);
  await expect(review.getByText('جمع درخواست محفوظ', { exact: true })).toBeVisible();
  await review.getByRole('button', { name: 'بازگشت و ویرایش', exact: true }).click();
  await page.getByRole('button', { name: 'به‌روزرسانی', exact: true }).click();
  const resume = workspace.getByRole('button', { name: 'ادامه بررسی درخواست قبلی', exact: true });
  await expect(resume).toBeVisible();
  await resume.click();
  await review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true }).click();
  await expect(review).toHaveCount(0);
  expect(commands).toHaveLength(2);
  expect(commands[1]).toEqual(commands[0]);
  expect(commands[0].sourceAllocations).toEqual([{ receiptId: 'cash', allocations: [{ openItemId: 'd3', amountRials: '11' }] }]);
});

test('a rejection after an unknown result keeps the original request locked', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page);
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
  await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury', route => {
    commands.push(route.request().postDataJSON());
    return commands.length === 1 ? route.fulfill({ status: 503, json: { success: false, message: 'نتیجه نامشخص' } })
      : route.fulfill({ status: 409, json: { success: false, message: 'مانده تغییر کرده است.' } });
  });
  const review = await prepareDirectAllocation(page);
  await page.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  await review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true }).click();
  await expect(review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true })).toBeEnabled();
  await expect(review.getByRole('textbox', { name: 'مرجع مستندات', exact: true })).toHaveCount(0);
  expect(commands).toHaveLength(2);
  expect(commands[1]).toEqual(commands[0]);
});

test('a closed compatibility guard does not discard a previously uncertain command', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page);
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
  await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury', route => {
    commands.push(route.request().postDataJSON());
    return commands.length === 1 ? route.fulfill({ status: 503, json: { success: false } })
      : route.fulfill({ status: 409, json: { success: false, code: 'CUSTOMER_SOURCE_SHARES_CLOSED' } });
  });
  const review = await prepareDirectAllocation(page);
  await page.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  await review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true }).click();
  await expect(review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true })).toBeEnabled();
  await expect(review.getByRole('textbox', { name: 'مرجع مستندات', exact: true })).toHaveCount(0);
  expect(commands).toHaveLength(2);
  expect(commands[1]).toEqual(commands[0]);
});

test('a malformed success response cannot release an unresolved allocation', async ({ page }) => {
  const { workspace } = await openWorkspace(page);
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
  await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury', route =>
    route.fulfill({ json: { success: true, data: {} } }));
  const review = await prepareDirectAllocation(page);
  await page.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  const status = review.getByRole('button', { name: 'بررسی وضعیت درخواست', exact: true });
  await expect(status).toBeEnabled();
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury/allocation-intent/status', route =>
    route.fulfill({ json: { success: true, data: { status: 'COMMITTED' } } }));
  await status.click();
  await expect(review.getByText('بررسی وضعیت فعلاً در دسترس نیست؛ درخواست قبلی محفوظ است.')).toBeVisible();
  await expect(status).toBeEnabled();
});

test('a lost response survives reload and only a proven committed status releases the same request', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page);
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
  await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury', route => {
    commands.push(route.request().postDataJSON());
    return route.fulfill({ status: 503, json: { success: false } });
  });
  let statusAvailable = false;
  const statusCommands: any[] = [];
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury/status', route => {
    statusCommands.push(route.request().postDataJSON());
    return statusAvailable ? route.fulfill({ json: { success: true, data: { status: 'COMMITTED', result: groupedResult(route.request().postDataJSON()) } } })
      : route.fulfill({ status: 404, json: { success: false } });
  });
  const review = await prepareDirectAllocation(page);
  await page.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  await expect(review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true })).toBeEnabled();
  await review.getByRole('button', { name: 'بررسی وضعیت درخواست', exact: true }).click();
  await expect.poll(() => statusCommands.length).toBe(1);
  expect(statusCommands[0]).toEqual(commands[0]);
  expect(commands).toHaveLength(1);
  await page.reload();
  await page.getByRole('button', { name: 'تخصیص', exact: true }).click();
  const restored = page.getByRole('region', { name: 'تخصیص به بدهی‌های مشتری', exact: true });
  await restored.getByRole('button', { name: 'ادامه بررسی درخواست قبلی', exact: true }).click();
  const restoredReview = page.getByRole('dialog', { name: 'بررسی و تأیید تخصیص', exact: true });
  await restoredReview.getByRole('button', { name: 'بررسی وضعیت درخواست', exact: true }).click();
  await expect(restoredReview.getByRole('button', { name: 'بررسی وضعیت درخواست', exact: true })).toBeEnabled();
  expect(commands).toHaveLength(1);
  expect(statusCommands[0]).toEqual(commands[0]);
  statusAvailable = true;
  await restoredReview.getByRole('button', { name: 'بررسی وضعیت درخواست', exact: true }).click();
  await expect(restoredReview).toHaveCount(0);
  expect(commands).toHaveLength(1);
  expect(statusCommands).toEqual([commands[0], commands[0], commands[0]]);
});

test('unavailable browser storage refuses a new allocation before any command is sent', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'indexedDB', { get() { throw new Error('storage unavailable'); } }); });
  const { workspace, commands } = await openWorkspace(page);
  await expect(workspace.getByText('دسترسی به وضعیت محفوظ درخواست تأیید نشد؛ ثبت جدید ممکن نیست.')).toBeVisible();
  await expect(workspace.getByRole('button', { name: 'ثبت تخصیص', exact: true })).toHaveCount(0);
  expect(commands).toHaveLength(0);
});

test('a storage write failure refuses dispatch even after a valid review', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page);
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
  await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  const review = await prepareDirectAllocation(page);
  await page.evaluate(() => { Object.defineProperty(IDBObjectStore.prototype, 'add', { value() { throw new Error('quota'); } }); });
  await page.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  await expect(review.getByText('حفظ درخواست تأیید نشد؛ برای جلوگیری از ثبت تکراری، این صفحه را بازبینی کنید.')).toBeVisible();
  expect(commands).toHaveLength(0);
});

test('a second tab cannot start another command while an earlier request is unresolved', async ({ page, context }) => {
  const first = await openWorkspace(page);
  await first.workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await first.workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
  await first.workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury', route => {
    first.commands.push(route.request().postDataJSON()); return route.fulfill({ status: 503, json: { success: false } });
  });
  const review = await prepareDirectAllocation(page);
  await page.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  await expect(review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true })).toBeEnabled();
  const secondPage = await context.newPage();
  const second = await openWorkspace(secondPage);
  await expect(second.workspace.getByRole('button', { name: 'ادامه بررسی درخواست قبلی', exact: true })).toBeVisible();
  await expect(second.workspace.getByRole('button', { name: 'ثبت تخصیص', exact: true })).toBeDisabled();
  expect(first.commands).toHaveLength(1);
  expect(second.commands).toHaveLength(0);
});

test('two already-open tabs reserve at most one command for the same customer', async ({ page, context }) => {
  const first = await openWorkspace(page);
  const secondPage = await context.newPage();
  const second = await openWorkspace(secondPage);
  for (const workspace of [first.workspace, second.workspace]) {
    await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
    await workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
    await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  }
  const firstReview = await prepareDirectAllocation(page), secondReview = await prepareDirectAllocation(secondPage);
  for (const [target, commands] of [[page, first.commands], [secondPage, second.commands]] as const) {
    await target.route('**/api/accounting/ledger/customer-accounts/profile/treasury', route => {
      commands.push(route.request().postDataJSON()); return route.fulfill({ status: 503, json: { success: false } });
    });
  }
  await Promise.all([first.workspace.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click(),
    second.workspace.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click()]);
  await expect.poll(() => first.commands.length + second.commands.length).toBe(1);
  await expect.poll(async () => (await firstReview.getByText('حفظ درخواست تأیید نشد؛ برای جلوگیری از ثبت تکراری، این صفحه را بازبینی کنید.').count())
    + (await secondReview.getByText('حفظ درخواست تأیید نشد؛ برای جلوگیری از ثبت تکراری، این صفحه را بازبینی کنید.').count())).toBe(1);
});

test('a non-authoritative timeout keeps the same command locked', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page);
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
  await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury', route => {
    commands.push(route.request().postDataJSON());
    return route.fulfill({ status: 408, json: { success: false } });
  });
  const review = await prepareDirectAllocation(page);
  await page.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  await expect(review.getByRole('button', { name: 'تلاش دوباره همان درخواست', exact: true })).toBeEnabled();
  expect(commands).toHaveLength(1);
});

test('a failed refresh after a successful allocation retries only the read, never the financial command', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page);
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
  await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  let refreshing = false;
  let reads = 0;
  await page.route('**/api/accounting/ledger/customer-accounts/profile', route => {
    if (refreshing && ++reads === 1) return route.fulfill({ status: 503, json: { success: false, message: 'بازخوانی موقتاً در دسترس نیست.' } });
    return route.fulfill({ json: { success: true, data: fixture } });
  });
  await page.route('**/api/accounting/ledger/customer-accounts/profile/treasury', route => {
    refreshing = true; commands.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: true, data: groupedResult(route.request().postDataJSON()) } });
  });
  const review = await prepareDirectAllocation(page);
  await page.getByRole('button', { name: 'ثبت تخصیص', exact: true }).click();
  const refresh = review.getByRole('button', { name: 'به‌روزرسانی مانده‌ها', exact: true });
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect(review).toHaveCount(0);
  expect(commands).toHaveLength(1);
  expect(reads).toBe(2);
});

test('an unavailable cheque cannot fund a plan and removing treasury authority disables every allocation control', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page, data => ({ ...data, treasuryChecks: [{ ...data.treasuryChecks[0], status: 'BOUNCED' }], receipts: [...data.receipts, { ...receipt('legacy', '200', 'CHECK'), checkInstrumentId: undefined }] }));
  for (const checkbox of await workspace.getByRole('checkbox', { name: /^چک/ }).all()) await expect(checkbox).toBeDisabled();
  expect(commands).toHaveLength(0);
  await page.route('**/api/accounting/ledger/customer-accounts/profile', route => route.fulfill({ json: { success: true, data: { ...fixture, capabilities: { ...fixture.capabilities, canManageTreasury: false } } } }));
  await page.reload();
  await page.getByRole('button', { name: 'تخصیص', exact: true }).click();
  await expect(workspace.getByRole('button', { name: 'ثبت تخصیص', exact: true })).toHaveCount(0);
  for (const checkbox of await workspace.getByRole('checkbox').all()) await expect(checkbox).toBeDisabled();
  expect(commands).toHaveLength(0);
});

test('the approved table keeps hidden selections explicit and remains usable in both themes, mobile and 200 percent zoom', async ({ page }) => {
  const { workspace, commands } = await openWorkspace(page);
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('checkbox', { name: 'انتخاب هزینه حمل مستقل', exact: true }).check();
  await workspace.getByRole('searchbox').fill('۱۰۰۱۸۵');
  await workspace.getByRole('button', { name: 'انتخاب همه بدهی‌ها', exact: true }).click();
  await expect(workspace.getByText(/بدهی منتخب خارج از نتیجه جستجو/)).toBeVisible();
  await workspace.getByRole('searchbox').fill('');
  for (const checkbox of await workspace.getByRole('checkbox', { name: /^انتخاب / }).all()) await expect(checkbox).toBeChecked();
  await setTheme(page, 'light');
  await assertNoSeriousAxeViolations(page);
  await page.screenshot({ path: 'test-results/accounting-ledger/customer-allocation-A-desktop.png', fullPage: true });
  await setTheme(page, 'dark');
  await setViewportAndZoom(page, { width: 390, height: 844 });
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousAxeViolations(page);
  await page.screenshot({ path: 'test-results/accounting-ledger/customer-allocation-A-mobile.png', fullPage: true });
  await setViewportAndZoom(page, { width: 1440, height: 900 }, 2);
  await assertNoHorizontalOverflow(page);
  await workspace.getByRole('checkbox', { name: /^نقدی/ }).check();
  await workspace.getByRole('button', { name: 'تکمیل مانده انتخاب‌شده', exact: true }).click();
  const review = await prepareDirectAllocation(page);
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousAxeViolations(page);
  await page.keyboard.press('Escape');
  await expect(review).toHaveCount(0);
  expect(commands).toHaveLength(0);
});

test('debt and credit filters show free funds, previous payments, allocations and reservation history', async ({page}) => {
  const settled = { ...item('settled', 'بدهی قدیمی', '0', null), originalRials: '3000' };
  const entry = { at: '2026-10-01', contractId: 'c1' };
  const { commands } = await openWorkspace(page, data => ({
    ...data, activityItems: [settled,debts[0]], openItems: [debts[0]],
    receipts: [{ ...receipt('deposit','110000000','BANK'), freeRials:'9997000' }],
    unallocatedCreditRials: '110002000',
    measures: [
      { key: 'designated', label: 'اختصاص‌یافته', amountRials: '100005000', rows: [
        { ...entry, id: 'm1', label: 'تخصیص نخست', amountRials: '100000000' },
        { ...entry, id: 'm2', label: 'تخصیص دوم', amountRials: '5000' }] },
      { key: 'reserved', label: 'رزرو', amountRials: '10000', rows: [
        { ...entry, id: 'r', label: 'رزرو فاکتور', amountRials: '10000' }] },
      { key: 'free', label: 'آزاد', amountRials: '9997000', rows: [] },
    ],
  }));
  const choose = (name:string) => page.getByRole('button',{name,exact:true}).click();
  await choose('بدهی و اعتبار');
  await expect(page.getByText(/دریافت آماده تخصیص|بدهی باز قطعی|مانده · بستانکار/)).toHaveCount(0);
  const text = (label:string) => page.getByText(label,{exact:true}).filter({visible:true});
  await expect(text('تخصیص نخست')).toBeVisible();
  await expect(text('تخصیص دوم')).toBeVisible();
  await expect(text('بدهی قدیمی')).toBeVisible();
  await choose('بدهی‌های باز');
  await expect(text('فاکتور ۹۸۷')).toBeVisible();
  await expect(text('بدهی قدیمی')).toHaveCount(0);
  await choose('بدهی‌های تسویه‌شده');
  await expect(text('بدهی قدیمی')).toBeVisible();
  await choose('اعتبار آزاد');
  await expect(page.getByText(/^بانکی ·/).filter({visible:true})).toBeVisible();
  await choose('پیش‌دریافت‌های تخصیص‌یافته');
  await expect(text('تخصیص دوم')).toBeVisible();
  await expect(text('رزرو فاکتور')).toHaveCount(0);
  await choose('مبالغ رزروشده');
  await expect(text('رزرو فاکتور')).toBeVisible();
  await choose('معوق');
  await expect(text('فاکتور ۹۸۷')).toBeVisible();
  await choose('همه');
  await expect(text('رزرو فاکتور')).toBeVisible();
  expect(commands).toHaveLength(0);
});

test('overview reconciles free and assigned receipts and links each card to its own details', async ({page}) => {
  const at = '2026-10-01';
  const {commands} = await openWorkspace(page, data => ({
    ...data, contracts:[{...data.contracts[0],currentFinal:true,
      advance:{grossRials:'280000000',awaitingExitRials:'280000000',designatedRials:'100005000',version:'v'}}],
    movements:Array.from({length:16},(_,i)=>({id:String(i),label:'رویداد ' + i,at,
      recordedAt:new Date(Date.UTC(2026,10,1,i)).toISOString(),debit:'0',credit:'1000',balance:'0',voucherId:null,contractId:null})),
    openItems:[{...debts[0],sourceKind:'SALE',originalRials:'100000',remainingRials:'70000'},debts[2]],activityItems:[],receipts:[{...receipt('bank','110005000','BANK'),freeRials:'9997000',refundableRials:'9997000'}],
    measures:[{key:'receipts',label:'دریافت',amountRials:'110005000',rows:[{id:'bank',label:'واریز نمونه',at,amountRials:'110005000'}]},
      {key:'designated',label:'اختصاص‌یافته',amountRials:'100005000',rows:[
        {id:'m',label:'تخصیص نمونه',contractId:'c1',at,amountRials:'100005000'}]}],
    exitedSales:[{id:'sale',label:'فاکتور خروجی',at,amountRials:'120000'},{id:'return',label:'برگشت فروش',at,amountRials:'-20000'}],
  }));
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  await button('خلاصه').click();
  const history = page.getByRole('region',{name:'تاریخچه حساب'});
  await expect(history.getByRole('article')).toHaveCount(5);
  await expect(history.getByRole('article').first()).toContainText('رویداد ۱۵');
  await button('مشاهده همه').click();
  await expect(history.getByRole('article')).toHaveCount(15);
  await button('بعدی').click();
  await expect(history).toContainText('رویداد ۰');
  await button('نمایش پنج مورد اخیر').click();
  await expect(history.getByRole('article')).toHaveCount(5);
  await expect(page.getByText(/آخرین گردش‌ها|آخرین موارد بدهی و اعتبار/)).toHaveCount(0);
  const stats = page.getByRole('group',{name:'شاخص‌های حساب'});
  for (const [width,columns] of [[1742,5],[390,2]]) {
    await page.setViewportSize({width,height:844});
    await assertNoHorizontalOverflow(page);
    const positions = await stats.getByRole('button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().left));
    expect(new Set(positions).size).toBe(columns);
    await stats.evaluate(node => node.scrollIntoView({block:'center',behavior:'instant'}));
    await stats.screenshot({path:test.info().outputPath('overview-' + width + '.png')});
  }
  await expect(stats.getByRole('button')).toHaveCount(5);
  await expect(stats).not.toContainText('تومان');
  for (const [label,total] of [
    ['قراردادها','۲۸۰٬۰۰۰٬۰۰۰ ریال'],['فاکتورهای فروش','۱۰۰٬۰۰۰ ریال'],
    ['دریافت‌ها','۱۱۰٬۰۰۵٬۰۰۰ ریال'],['فاکتورهای تسویه‌نشده','۷۰٬۰۰۰ ریال'],['پیش‌دریافت‌ها','۹٬۹۹۷٬۰۰۰ ریال'],
  ]) {
    const card = stats.getByRole('button',{name:label,exact:true});
    await expect(card).toHaveText(label + total);
    await card.click();
    await expect(button('بازگشت به خلاصه')).toBeVisible();
    if (label === 'فاکتورهای فروش') await expect(page.getByText('برگشت فروش',{exact:true})).toBeVisible();
    await button('بازگشت به خلاصه').click();
  }
  await button('بدهی و اعتبار').click();
  await expect(page.getByText('تخصیص نمونه',{exact:true})).toBeVisible();
  expect(commands).toHaveLength(0);
});

test('assigned receipts show the three independent balances and release only the selected invoice share', async ({page}) => {
  const sale = {...debts[0],sourceKind:'SALE',invoiceId:'posted',remainingRials:'60000',originalRials:'100000'};
  const {workspace,commands} = await openWorkspace(page,data=>({...data,
    capabilities:{...data.capabilities,canReverseSettlement:true},
    contracts:[{...data.contracts[0],advance:{awaitingExitRials:'280000000',grossRials:'280000000',designatedRials:'5000',version:'v'}}],
    openItems:[sale,debts[2],credit], activityItems:[sale,debts[2],credit], allocationVersion:'a'.repeat(64),
    receipts:[{...receipt('bank','110000000','BANK'),freeRials:'109955000',allocations:[
      {id:'share',createdAt:'2026-10-04',reversedAt:null,ledgerVoucherId:'v',lines:[{openItemId:'d1',amountRials:'40000'}]}]}],
    advanceMovements:[{id:'advance',createdAt:'2026-10-03',occurredAt:'2026-10-02',receiptId:'bank',contractId:'c1',
      kind:'DESIGNATE',deltaRials:'5000',availableRials:'3000',reservedDeltaRials:'0'}],
  }));
  for (const [label,amount] of [['قراردادهای باز','۲۷۹٬۹۹۵٬۰۰۰'],['فاکتورهای باز','۶۰٬۰۰۰'],['منابع قابل تخصیص','۱۰۹٬۹۵۵٬۰۰۰']]) {
    await expect(workspace.getByText(label,{exact:true}).locator('..')).toContainText(amount);
  }
  await expect(workspace.getByText('مانده مالی قراردادهای فعال',{exact:true}).locator('..')).toContainText('۲۸۰٬۰۵۵٬۰۰۰');
  await expect(workspace.getByText('مبلغ کل',{exact:true}).first().locator('..')).toContainText('۱۱۰٬۰۰۰٬۰۰۰');
  await expect(workspace.getByText('مبلغ قابل استفاده',{exact:true}).first().locator('..')).toContainText('۱۰۹٬۹۵۵٬۰۰۰');
  await workspace.getByRole('button',{name:/قراردادها و فاکتورهای تخصیص‌یافته/}).click();
  await workspace.getByRole('button',{name:'آزادسازی یا انتقال'}).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/قابل استفاده ۳٬۰۰۰ ریال/).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await workspace.getByRole('button',{name:'آزادسازی دریافت',exact:true}).click();
  await expect(dialog).toHaveAccessibleName('آزادسازی دریافت فاکتور');
  const field = dialog.getByRole('textbox',{name:/مبلغ آزادسازی/});
  await field.fill('40010');
  await dialog.getByRole('textbox',{name:/دلیل/}).fill('اصلاح سهم فاکتور آزمایشی');
  await dialog.getByRole('checkbox').check();
  await expect(dialog.getByRole('button',{name:'ثبت قطعی'})).toBeDisabled();
  await field.fill('12500');
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button',{name:'ثبت قطعی'}).click();
  await expect(workspace.getByText(/آزادسازی ثبت شد/)).toBeVisible();
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({kind:'RELEASE_INVOICE',allocationId:'share',amountRials:'12500',
    allocations:[{openItemId:'d1',amountRials:'12500'}]});
});

test('contract release refreshes available receipts and open balance, invoice reversal needs manager', async ({page}) => {
  let released = false;
  const {workspace}=await openWorkspace(page,data=>({...data,allocationVersion:'a'.repeat(64),
    contracts:[{...data.contracts[0],advance:{awaitingExitRials:'10000',designatedRials:released?'3000':'5000',version:'b'.repeat(64)}}],
    activityItems:[{...debts[0],sourceKind:'SALE'}],
    receipts:[{...receipt('bank','11000','BANK'),freeRials:released?'7000':'5000',allocations:[
      {id:'share',createdAt:'2026-10-04',reversedAt:null,ledgerVoucherId:'v',lines:[{openItemId:'d1',amountRials:'1000'}]}]}],
    advanceMovements:[{id:'advance',createdAt:'2026-10-03',occurredAt:'2026-10-02',receiptId:'bank',contractId:'c1',
      kind:'DESIGNATE',deltaRials:'5000',availableRials:released?'3000':'5000',reservedDeltaRials:'0'},
      ...(released ? [{id:'release',originId:'advance',deltaRials:'-2000',kind:'RELEASE'}] : [])],
  }));
  await page.route('**/api/accounting/ledger/customer-accounts/*/treasury',route=>{
    const command=route.request().postDataJSON();
    expect(command.designations).toMatchObject([{originId:'advance',release:true,amountRials:'2000',contractId:'c1',receiptId:'bank'}]);
    released=true;
    return route.fulfill({json:{success:true,data:{id:command.idempotencyKey,allocationIds:[],movementIds:['release']}}});
  });
  await workspace.getByRole('button',{name:/قراردادها و فاکتورهای تخصیص‌یافته/}).click();
  await expect(workspace.getByRole('button',{name:'آزادسازی دریافت',exact:true})).toHaveCount(0);
  await workspace.getByRole('button',{name:'آزادسازی یا انتقال'}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByRole('textbox',{name:/مبلغ آزادسازی/}).fill('2000');
  await dialog.getByRole('textbox',{name:/دلیل/}).fill('آزادسازی بخشی از پیش دریافت');
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button',{name:'ثبت آزادسازی'}).click();
  await expect(workspace.getByText('منابع قابل تخصیص',{exact:true}).locator('..')).toContainText('۷٬۰۰۰ ریال');
  await expect(workspace.getByText('قراردادهای باز',{exact:true}).locator('..')).toContainText('۷٬۰۰۰ ریال');
  await expect(workspace.getByText('مانده مالی قراردادهای فعال',{exact:true}).locator('..')).toContainText('۷٬۰۰۰ ریال');
});

test('destinations follow checked receipts and reallocation after a release uses the current instant', async ({page}) => {
  const started = Date.now();
  const {workspace}=await openWorkspace(page,data=>({...data,allocationVersion:'a'.repeat(64),
    contracts:[{...data.contracts[0],advance:{awaitingExitRials:'280000000',designatedRials:'0',version:'b'.repeat(64)}}],
    receipts:[receipt('bank','5000','BANK')],
    advanceMovements:[{id:'release',kind:'RELEASE',receiptId:'bank',contractId:'c1',deltaRials:'-5000',
      reservedDeltaRials:'0',occurredAt:new Date(started-1000).toISOString(),createdAt:new Date(started-1000).toISOString()}],
  }));
  const posted:any[]=[];
  await page.route('**/api/accounting/ledger/customer-accounts/*/treasury',route=>{
    const command=route.request().postDataJSON();
    posted.push(command);
    return route.fulfill({json:{success:true,data:{id:command.idempotencyKey,allocationIds:[],movementIds:['advance']}}});
  });
  const bank=workspace.getByRole('checkbox',{name:/^بانکی/});
  const destination=workspace.getByRole('checkbox',{name:/انتخاب پیش‌دریافت قرارداد/});
  const amount=workspace.getByRole('textbox',{name:/تخصیص پیش‌دریافت قرارداد/});
  const submit=workspace.getByRole('button',{name:'ثبت تخصیص',exact:true});
  await expect(bank).toBeEnabled();
  await expect(workspace.getByRole('searchbox')).toHaveCount(0);
  await expect(submit).toHaveCount(0);
  await bank.check();
  await destination.check();
  await amount.fill('5000');
  await bank.uncheck();
  await expect(destination).toHaveCount(0);
  await expect(submit).toHaveCount(0);
  await bank.check();
  await expect(destination).not.toBeChecked();
  await expect(amount).toHaveValue('');
  await destination.check();
  await amount.fill('5000');
  await submit.click();
  await expect(workspace.getByText(/تخصیص ۵٬۰۰۰ ریال ثبت شد/)).toBeVisible();
  await expect(submit).toHaveCount(0);
  expect(posted).toHaveLength(1);
  expect(Date.parse(posted[0].occurredAt)).toBeGreaterThanOrEqual(started);
  expect(posted[0].designations).toMatchObject([{receiptId:'bank',amountRials:'5000',contractId:'c1'}]);
});

test('a contract-only pending intent can be reviewed from the overview without a posting', async ({page}) => {
  const {workspace,commands} = await openWorkspace(page, data => data, {
    kind:'ALLOCATION', amountRials:'0', allocations:[], sourceAllocations:[],
    designations:[{receiptId:'cash',contractId:'c1',version:'a'.repeat(64),amountRials:'7531'}],
    occurredAt:'2026-03-21T00:15:00.000Z', periodId:'period', postingRuleId:'rule',
    reason:'تخصیص با مدرک مشتری', reference:'نامه تخصیص', confirmed:true, idempotencyKey:'11c890ec-4697-418e-8bd7-08d502cb1100',
  });
  const details = /۷٬۵۳۱ ریال.*۱۴۰۵\/۰۱\/۰۱.*۱۳:۲۸.*تاریخ عملیات ۱۴۰۵\/۰۱\/۰۱.*حسابدار آزمون/;
  await expect(workspace.getByText(details)).toBeVisible();
  await page.getByRole('button',{name:'خلاصه',exact:true}).click();
  await expect(page.getByText(details)).toBeVisible();
  await page.getByRole('button',{name:'بررسی در تخصیص'}).click();
  await workspace.getByRole('button',{name:'ادامه بررسی درخواست قبلی'}).click();
  await expect(page.getByRole('dialog').getByText('۷٬۵۳۱ ریال',{exact:true})).toBeVisible();
  expect(commands).toHaveLength(0);
});

test('a pending request older than the release is explained and canceled without posting',async ({page})=>{
  const command={
    kind:'ALLOCATION',amountRials:'0',allocations:[],sourceAllocations:[{receiptId:'cash',allocations:[{openItemId:'d1',amountRials:'5000'}]}],
    occurredAt:'2026-10-01T00:00:00.000Z',periodId:'period',postingRuleId:'rule',reason:'تخصیص با مدرک مشتری',
    reference:'نامه تخصیص',confirmed:true,idempotencyKey:'11c890ec-4697-418e-8bd7-08d502cb1100',
  };
  const {workspace,commands}=await openWorkspace(page,data=>({...data,advanceMovements:[
    {id:'release',kind:'RELEASE',receiptId:'cash',contractId:'c1',deltaRials:'-5000',reservedDeltaRials:'0',
      occurredAt:'2026-10-01T09:55:41.000Z',createdAt:'2026-10-01T09:55:41.000Z'}]}),command);
  await expect(workspace.getByText(/زمان درخواست از آخرین گردش/)).toBeVisible();
  await workspace.getByRole('button',{name:'ادامه بررسی درخواست قبلی'}).click();
  const dialog=page.getByRole('dialog');
  await expect(dialog.getByText(/زمان درخواست از آخرین گردش/)).toBeVisible();
  await dialog.getByRole('button',{name:'لغو درخواست تخصیص'}).click();
  await expect(workspace.getByText('درخواست تخصیص لغو شد.')).toBeVisible();
  await expect(workspace.getByText(/زمان درخواست از آخرین گردش/)).toHaveCount(0);
  expect(commands).toHaveLength(0);
});

test('sales payment terms stay grouped by contract and separate from receipts', async ({page})=>{
  const {commands}=await openWorkspace(page,data=>({...data,contracts:[
    {...data.contracts[0],salesTerms:{historical:false,rows:[
      {paymentMethod:'CHECK',amount:'253280000',currency:'تومان',checkNumber:'00123',checkOwnerName:'صاحب نمونه',
        paymentDate:'2027-01-04T20:30:00Z',handoverDate:'2026-12-21T20:30:00Z',installments:[]},
      {paymentMethod:'CASH',cashType:'SHIBA',amount:'1500000000',currency:'IRR',notes:'واریز نمونه',installments:[]},
      {paymentMethod:'CASH',cashType:'CARD',amount:'100000000',currency:'IRT',installments:[]},
    ]}},
    {...data.contracts[1],salesTerms:{historical:true,rows:[{paymentMethod:'SELLER_CREDIT',amount:'900',currency:'IRT',
      installments:[{installmentNumber:1,amount:'900',dueDate:'2027-01-04T20:30:00Z'}]}]}},
  ]}));
  await page.getByRole('button',{name:'خلاصه',exact:true}).click();
  const region=page.getByRole('region',{name:'روش پرداخت قراردادها'});
  const contracts=region.getByRole('article');
  await expect(contracts).toHaveCount(2);
  for(const detail of ['۱۰۰۱۸۵','۲٬۵۳۲٬۸۰۰٬۰۰۰ ریال','تحویل چک ۱۴۰۵/۱۰/۰۱','شماره چک ۰۰۱۲۳','صاحب نمونه','نقدی (شبا)','۱٬۵۰۰٬۰۰۰٬۰۰۰ ریال','واریز نمونه','نقدی (کارتخوان)'])
    await expect(contracts.first()).toContainText(detail);
  await expect(contracts.last()).toContainText('نسخه بایگانی');
  await expect(contracts.last()).toContainText('قسط ۱');
  await expect(contracts.last()).not.toContainText('صاحب نمونه');
  await setViewportAndZoom(page,{width:390,height:844});
  await assertNoHorizontalOverflow(page);
  expect(commands).toHaveLength(0);
});

test('statement shows pending departures only in records and posts only the selected trip once', async ({page})=>{
  const trips=['2','3'].map(number=>({number,exitId:'exit'+number,invoiceId:'doc'+number,at:'2026-12-22T10:00:00Z',
    loadingId:'loading',loadingNumber:'L-0'+number,waybill:'B-'+number,amount:'100800000',currency:'تومان',drivers:[],contracts:['100904'],lines:[],postings:[]}));
  const {commands}=await openWorkspace(page,data=>({...data,dispatchTrips:trips,capabilities:{...data.capabilities,canReviewDispatch:true}}));
  await page.route('**/customer-sales/dispatch-reviews/*/reconcile',route=>{
    commands.push(route.request().postDataJSON());
    trips.shift();
    return route.fulfill({json:{success:true,data:{kind:'POSTED',invoiceId:'doc2',postingIds:['posting']}}});
  });
  await page.route('**/customer-profiles/*/statement**',route=>route.fulfill({json:{success:true,data:{opening:'0',closing:'0',debit:'0',credit:'0',rows:[]}}}));
  await page.getByRole('button',{name:'گردش حساب',exact:true}).click();
  const panel=page.getByRole('region',{name:'خروج‌های در انتظار ثبت'});
  await expect(page.getByRole('heading',{name:'خلاصه گردش',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'گردش حساب عادی',exact:true})).toBeVisible();
  const summary = page.getByRole('group',{name:'شاخص‌های گردش حساب'});
  for (const label of ['مانده اول دوره','جمع بدهکار','جمع بستانکار','مانده پایان دوره'])
    await expect(summary.getByText(label,{exact:true})).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('button',{name:/ثبت در حساب مشتری|ثبت انتخاب‌شده‌ها|ثبت دریافت|تخصیص به بدهی|سایر عملیات/})).toHaveCount(0);
  await page.getByRole('button',{name:/رکوردها و دریافتنی‌ها/}).click();
  await expect(panel).toContainText('۱٬۰۰۸٬۰۰۰٬۰۰۰ ریال');
  const post=panel.getByRole('button',{name:'ثبت در حساب مشتری',exact:true});
  await expect(post).toHaveCount(2);
  await post.first().click();
  await expect(post).toHaveCount(1);
  expect(commands).toHaveLength(1);
  expect(commands[0].invoiceId).toBe('doc2');
});

test('statement shows pending balance, linked return and directs settlement to the invoice', async ({page})=>{
  const sale={...debts[0],sourceKind:'SALE',invoiceId:'posting'};
  const {workspace}=await openWorkspace(page,data=>({...data, dispatchTrips:[{
    number:'2',exitId:'exit',invoiceId:'doc',at:'2026-12-22T10:00:00Z',loadingId:'load',loadingNumber:'L-1',
    waybill:'B-1',contracts:['100904'],amount:'100800000',currency:'تومان',drivers:[],lines:[],
    postings:[{id:'posting',contractId:'c1',expectedVoucherId:'voucher',grossRials:'1008000000'}],
  }],openItems:[sale], activityItems:[sale,{...credit,id:'return1',sourceKind:'PROJECT_RETURN',invoiceId:'credit',originalRials:'5000'}],
    capabilities:{...data.capabilities,canReviewDispatch:true,canViewEvidence:true}}));
  await page.route('**/vouchers/v-credit/evidence**',route=>route.fulfill({json:{success:true,data:{
    sourceType:'CUSTOMER_SALE',description:'سند آزمایشی برگشت فروش',sourceVersion:1,lines:[],
  }}}));
  await page.route('**/customer-profiles/*/statement**',route=>route.fulfill({json:{success:true,data:{
    opening:'-1008005000',closing:'-5000',debit:'1008000000',credit:'0',rows:[{
      id:'d1',at:'2026-12-22',label:'فروش · TRIP-2-1',voucher:'ACC-2026-e0022698-4b39-4895-bd5f-e4971b95ad38',voucherId:'voucher',invoiceId:'posting',debit:'1008000000',credit:'0',balance:'-5000',
      kind:'SALE',dispatchNumber:'2',details:[{label:'مرمریت',area:'15',rateRials:'3800000'}],unpaidRials:'700000000',relatedItemIds:['return1'],
    }]}}}));
  await page.getByRole('button',{name:'گردش حساب',exact:true}).click();
  await expect(page.getByRole('region',{name:'جدول ریزگردش'})).toContainText('۵٬۰۰۰ ریال · بستانکار');
  const table=page.getByRole('region',{name:'جدول ریزگردش'});
  await expect(table).not.toContainText('مرمریت');
  await page.getByRole('button',{name:'ریزگردش حساب',exact:true}).click();
  await expect(table).toContainText('مرمریت');
  await expect(table).toContainText('۳٬۸۰۰٬۰۰۰ ریال');
  await page.getByRole('button',{name:'بستن همه جزئیات'}).click();
  await expect(table).not.toContainText('مرمریت');
  await page.getByRole('button',{name:'گردش حساب عادی',exact:true}).click();
  await expect(table).toContainText('فاکتور خروج ۲');
  await expect(table).toContainText('بارنامه ۱');
  await expect(table).not.toContainText(/TRIP-|ACC-/);
  const cells = table.locator('tbody tr').filter({hasText:'فاکتور خروج ۲'}).first().getByRole('cell');
  await expect(cells).toHaveCount(9);
  await expect(cells.nth(1).getByRole('button')).toHaveCount(0);
  await expect(cells.last().getByRole('button')).toHaveCount(2);
  for(const cell of await cells.all()){
    await expect(cell).toHaveCSS('vertical-align','middle');
    await expect(cell).toHaveCSS('text-align','right');
  }
  const buttons = cells.last().getByRole('button');
  await expect(buttons).toHaveCount(2);
  for (const action of await buttons.all()) {
    const metrics = await action.evaluate(el=>[el.getBoundingClientRect().height,parseFloat(getComputedStyle(el).borderTopLeftRadius)]);
    expect(metrics[0]).toBeLessThanOrEqual(36);
    expect(metrics[1]).toBeLessThanOrEqual(12);
  }
  await page.getByRole('button',{name:/جزئیات بار و فاکتور/}).click();
  await expect(page.getByRole('button',{name:/برگشت فروش ۵٬۰۰۰ ریال/})).toBeVisible();
  await page.getByRole('button',{name:/برگشت فروش ۵٬۰۰۰ ریال/}).click();
  await expect(page.getByText('سند آزمایشی برگشت فروش',{exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button',{name:/مشاهده و چاپ فاکتور/})).toBeVisible();
  await expect(page.getByRole('button',{name:/ثبت دریافت|اصلاح مبلغ فروش|تسویه از اعتبار موجود|آزادسازی دریافت|برگشت اعتبار|سایر عملیات/})).toHaveCount(0);
  await page.getByRole('button',{name:/رکوردها و دریافتنی‌ها/}).click();
  await page.getByRole('button',{name:/بار و تسویه فاکتور/}).click();
  await page.getByRole('button',{name:/اصلاح مبلغ فروش/}).click();
  await expect(page.getByRole('button',{name:'ثبت سند اختلاف'})).toBeDisabled();
  await page.getByRole('button',{name:'تسویه از اعتبار موجود'}).click();
  await workspace.getByRole('checkbox',{name:/^نقدی/}).check();
  await expect(workspace.getByRole('checkbox',{name:'انتخاب فاکتور ۹۸۷',exact:true})).toBeChecked();
});

test('contract financial balance refreshes on invoice allocation and shows the trip once',async ({page})=>{
  let paid=false;
  const {workspace}=await openWorkspace(page,data=>{
    const sale={...debts[0],sourceKind:'SALE',invoiceId:'posted',originalRials:'1008000000',remainingRials:paid?'508000000':'1008000000'};
    return {...data,allocationVersion:'a'.repeat(64),
      contracts:[{...data.contracts[0],contractNumber:'۱۰۰۹۰۴',totalAmount:'503280000',
        advance:{awaitingExitRials:'4024800000',designatedRials:'0',version:'b'.repeat(64)}}],
      activityItems:[sale],openItems:[sale],receipts:paid?[]:[receipt('bank','500000000','BANK')]};
  });
  await page.route('**/api/accounting/ledger/customer-accounts/*/treasury',route=>{
    const command=route.request().postDataJSON();
    expect(command.sourceAllocations[0].allocations).toMatchObject([{openItemId:'d1',amountRials:'500000000'}]);
    paid=true;
    return route.fulfill({json:{success:true,data:groupedResult(command)}});
  });
  const total=workspace.getByText('مانده مالی قراردادهای فعال',{exact:true}).locator('..');
  await expect(total).toContainText('۵٬۰۳۲٬۸۰۰٬۰۰۰');
  await workspace.getByRole('checkbox',{name:/^بانکی/}).check();
  await workspace.getByRole('checkbox',{name:'انتخاب فاکتور ۹۸۷',exact:true}).check();
  await workspace.getByRole('textbox',{name:'تخصیص فاکتور ۹۸۷',exact:true}).fill('500000000');
  await workspace.getByRole('button',{name:'ثبت تخصیص',exact:true}).click();
  await expect(total).toContainText('۴٬۵۳۲٬۸۰۰٬۰۰۰');
  await page.getByRole('button',{name:/^قراردادها/}).first().click();
  for (const [label,amount] of [['مانده مالی قرارداد','۴٬۵۳۲٬۸۰۰٬۰۰۰'],['ارزش در انتظار خروج','۴٬۰۲۴٬۸۰۰٬۰۰۰'],['مانده فاکتورهای باز','۵۰۸٬۰۰۰٬۰۰۰']]) {
    await expect(page.getByText(label,{exact:true}).locator('..')).toContainText(amount);
  }
});

test('guard posting refreshes visible customer balances without posting an old departure',async ({page})=>{
  let posted=false;
  const {workspace,commands}=await openWorkspace(page,data=>{
    const sale={...debts[0],sourceKind:'SALE',invoiceId:'posted',originalRials:'3210000000',remainingRials:'3210000000'};
    return {...data,contracts:[{...data.contracts[0],contractNumber:'100906',
        advance:{awaitingExitRials:'11050000000',designatedRials:'0',version:'b'.repeat(64)}}],
      dispatchTrips:[{number:'3',exitId:'exit3',invoiceId:'doc3',at:'2026-12-27T09:55:00Z',
        loadingId:'loading',loadingNumber:'L-03',waybill:'B-3',amount:'321000000.0000',currency:'تومان',
        drivers:[],contracts:['100906'],contractIds:['c1'],lines:[],postings:posted?[{id:'posted',contractId:'c1',expectedVoucherId:'voucher',grossRials:'3210000000'}]:[]}],
      activityItems:posted?[sale]:[],openItems:posted?[sale]:[]};
  });
  const total=workspace.getByText('مانده مالی قراردادهای فعال',{exact:true}).locator('..');
  await expect(total).toContainText('۱۱٬۰۵۰٬۰۰۰٬۰۰۰');
  await expect(workspace.getByText(/فاکتور ۳ · قرارداد ۱۰۰۹۰۶ · ۳٬۲۱۰٬۰۰۰٬۰۰۰ ریال/)).toBeVisible();
  await workspace.getByRole('button',{name:'مشاهده در رکوردها و دریافتنی‌ها'}).click();
  await expect(page.getByRole('region',{name:'خروج‌های در انتظار ثبت'})).toBeVisible();
  await page.getByRole('button',{name:'تخصیص',exact:true}).click();
  await page.getByRole('button',{name:'خلاصه',exact:true}).click();
  await expect(page.getByText('۱ خروج در انتظار ثبت در حساب مشتری')).toBeVisible();
  await page.getByRole('button',{name:'مشاهده در رکوردها و دریافتنی‌ها'}).click();
  await expect(page.getByRole('region',{name:'خروج‌های در انتظار ثبت'})).toBeFocused();
  await expect(page.getByRole('region',{name:'خروج‌های در انتظار ثبت'})).toBeVisible();
  await page.getByRole('button',{name:'تخصیص',exact:true}).click();
  posted=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(total).toContainText('۱۴٬۲۶۰٬۰۰۰٬۰۰۰');
  await expect(workspace.getByText(/بار خارج شده و هنوز/)).toHaveCount(0);
  expect(commands).toHaveLength(0);
});

test('settlement discount uses exact unpaid amount and requires a reason',async ({page})=>{
  const sale={...debts[0],sourceKind:'SALE',invoiceId:'posting',remainingRials:'8000000',originalRials:'1008000000'};
  await openWorkspace(page,data=>({...data,dispatchTrips:[{
    number:'2',exitId:'exit',invoiceId:'doc',at:'2026-12-22T10:00:00Z',loadingId:'load',loadingNumber:'L-1',
    waybill:'B-1',contracts:['100904'],amount:'100800000',currency:'تومان',drivers:[],lines:[],
    postings:[{id:'posting',contractId:'c1',expectedVoucherId:'voucher',grossRials:'1008000000'}],
  }],openItems:[sale],activityItems:[sale],capabilities:{...data.capabilities,canReviewDispatch:true}}));
  const requests:unknown[]=[];
  await page.route('**/dispatch-invoices/posting/discounts',route=>{
    requests.push(route.request().postDataJSON());
    return route.fulfill({json:{success:true,data:{voucherId:'discount'}}});
  });
  await page.getByRole('button',{name:/رکوردها و دریافتنی‌ها/}).click();
  await page.getByRole('button',{name:/بار و تسویه فاکتور/}).click();
  await page.getByRole('button',{name:/ثبت تخفیف تسویه/}).click();
  await page.getByRole('button',{name:'کل مانده',exact:true}).click();
  const submit=page.getByRole('button',{name:'ثبت سند تخفیف'});
  await expect(submit).toBeDisabled();
  await page.locator('textarea:visible').first().fill('تخفیف تسویه فاکتور');
  await submit.click();
  await expect.poll(()=>requests.length).toBe(1);
  expect(requests[0]).toMatchObject({amountRials:'8000000',expectedRemainingRials:'8000000',reverseId:null});
});

test('settlement discount reversal is available on settled invoices only to a manager',async ({page})=>{
  const sale={...debts[0],sourceKind:'SALE',invoiceId:'posting',remainingRials:'0'};
  let manager=false;
  await openWorkspace(page,data=>({...data,dispatchTrips:[{
    number:'2',exitId:'exit',invoiceId:'doc',at:'2026-12-22T10:00:00Z',loadingId:'load',loadingNumber:'L-1',
    waybill:'B-1',contracts:['100904'],amount:'100800000',currency:'تومان',drivers:[],lines:[],
    postings:[{id:'posting',contractId:'c1',expectedVoucherId:'voucher',grossRials:'1008000000',
      discounts:[{id:'discount',reason:'تخفیف پرداخت نقدی',postedAt:'2026-12-22T11:00:00Z',amountRials:'8000000',reverseId:null}]}],
  }],openItems:[],activityItems:[sale],capabilities:{...data.capabilities,canReviewDispatch:manager}}));
  const open=async()=>{
    await page.getByRole('button',{name:/رکوردها و دریافتنی‌ها/}).click();
    await page.getByRole('button',{name:/بار و تسویه فاکتور/}).click();
    await expect(page.getByText(/تخفیف پرداخت نقدی/)).toBeVisible();
    await expect(page.getByRole('button',{name:/ثبت تخفیف تسویه/})).toHaveCount(0);
  };
  await open();
  const reverse=page.getByRole('button',{name:/برگشت تخفیف تسویه/});
  await expect(reverse).toHaveCount(0);
  manager=true;
  await page.reload();
  await open();
  await reverse.click();
  const requests:unknown[]=[];
  await page.route('**/dispatch-invoices/posting/discounts',route=>{
    requests.push(route.request().postDataJSON());
    return route.fulfill({json:{success:true,data:{voucherId:'undo'}}});
  });
  await page.locator('textarea:visible').first().fill('برگشت تخفیف پرداخت نقدی');
  await page.getByRole('button',{name:'ثبت سند برگشت تخفیف'}).click();
  await expect.poll(()=>requests.length).toBe(1);
  expect(requests[0]).toMatchObject({amountRials:'8000000',expectedRemainingRials:'0',reverseId:'discount'});
});
