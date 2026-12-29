import { expect, test } from '@playwright/test';

const endpoint = '/api/duties/workspaces/accounting';
const duty = {
  id: 'accounting-duty-ready',
  workspace: 'accounting',
  sourceActionCode: 'FINANCE_RECORDING',
  status: 'OPEN',
  access: 'ASSIGNEE',
  fields: { title: 'آزمایش نمایش وظیفه حسابداری' },
  dueAtDisplay: 'بدون مهلت',
  detailAvailable: true,
  updatedAt: '2026-11-23T11:00:00Z',
};
const summary = {
  open: 2, available: 1, availableUnseen: 1, attention: 3, dueSoon: 1,
  overdue: 1, triage: 0, historyUnseen: 3, canManageTriage: true,
};

test('Accounting queue stays actionable while summary and receipt requests are pending', async ({ page }) => {
  await page.goto('/login');
  await page.locator('input[name="identifier"]').fill(process.env.DESIGN_SYSTEM_E2E_ADMIN_USERNAME || 'admin');
  await page.locator('input[name="password"]').fill(process.env.DESIGN_SYSTEM_E2E_ADMIN_PASSWORD || 'admin123');
  await page.locator('form').getByRole('button', { name: 'ورود' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 60_000 });

  let releaseSummary = () => {};
  const summaryPending = new Promise<void>(resolve => { releaseSummary = resolve; });
  let releaseReceipt = () => {};
  const receiptPending = new Promise<void>(resolve => { releaseReceipt = resolve; });
  await page.route(url => url.pathname === endpoint + '/summary', async route => {
    await summaryPending;
    await route.fulfill({ json: { success: true, data: summary } });
  });
  await page.route(url => url.pathname === endpoint + '/duties', route => {
    const available = new URL(route.request().url()).searchParams.get('view') === 'available';
    const data = available ? [{ ...duty, id: 'claimable', access: 'AVAILABLE' }] : [duty, {
      ...duty, id: 'late-review', sourceActionCode: 'ACCOUNTING_VERIFY_CONTRACT_CORRECTION',
      fields: { title: 'اصلاح قرارداد آزمایشی' }, access: 'SHARED', overdue: true,
      dueAtDisplay: '۲ آذر ۱۴۰۵',
    }];
    return route.fulfill({ json: { success: true, data } });
  });
  await page.route(url => url.pathname === endpoint + '/available-seen', async route => {
    await receiptPending;
    expect(route.request().postDataJSON().seenThrough).toBe(duty.updatedAt);
    await route.fulfill({ json: { success: true, data: { lastSeenAt: duty.updatedAt } } });
  });

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/dashboard/accounting/duties');
    await expect(page.getByRole('link', { name: 'مشاهده وظیفه' })).toBeVisible();
    await expect(page.getByLabel('در حال بارگذاری شمارش وظایف')).toBeVisible();
    releaseSummary();
    await expect(page.getByRole('button', { name: /تعیین مسئول/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /سوابق.*۳ جدید/ })).toBeVisible();
    const finance = page.getByRole('button', { name: /امور مالی منابع انسانی/ });
    const correction = page.getByRole('button', { name: /اصلاح قرارداد.*۱ معوق/ });
    await expect(finance).toHaveAttribute('aria-expanded', 'true');
    await expect(correction).toHaveAttribute('aria-expanded', 'false');
    await correction.click();
    await expect(finance).toHaveAttribute('aria-expanded', 'false');
    await expect(correction).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('تصمیم مشترک', { exact: true })).toBeVisible();
    await page.reload();
    await expect(correction).toHaveAttribute('aria-expanded', 'true');
    await expect(finance).toHaveAttribute('aria-expanded', 'false');
    await correction.click();
    await expect(correction).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('link', { name: 'مشاهده وظیفه' })).toHaveCount(0);
    const tabs = page.locator('.sds-segmented-mobile-compact').getByRole('button');
    await expect(tabs).toHaveCount(4);
    const bounds = await tabs.evaluateAll(items => items.map(item => {
      const { height, top } = item.getBoundingClientRect();
      return { height, top };
    }));
    expect(bounds.every(({ height, top }) => height >= 44 && height <= 50 && top === bounds[0].top)).toBe(true);
    const acknowledgement = page.waitForRequest(request => new URL(request.url()).pathname === endpoint + '/available-seen');
    await page.getByRole('button', { name: /پذیرش کار/ }).click();
    await acknowledgement;
    await expect(page.getByRole('button', { name: 'پذیرش وظیفه', exact: true })).toBeEnabled();
  } finally {
    releaseSummary();
    releaseReceipt();
  }
});
