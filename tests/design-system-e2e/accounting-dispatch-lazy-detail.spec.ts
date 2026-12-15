import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test('dispatch shows buyer status and reads case details independently of the paginated list', async ({ page }) => {
  await loginAsAdmin(page);
  const listPages: number[] = [];
  const details: string[] = [];
  await page.route('**/api/accounting/dispatch-candidates**', async route => {
    const { pathname: path, searchParams } = new URL(route.request().url());
    if (path.endsWith('/dispatch-candidates')) {
      const requestedPage = Number(searchParams.get('page'));
      listPages.push(requestedPage);
      const pageSize = Number(searchParams.get('pageSize'));
      expect(pageSize).toBe(50);
      const rows = Array.from({ length: 66 }, (_, i) => ({
        id: `case-${i}`, loadingId: `loading-${Math.floor(i / 2)}`, status: 'PENDING',
        summary: { driverName: `راننده نمونه ${i}`, loadingNumber: String(1000 + i) },
        waybills: [], canManage: false,
        currentSalesInvoice: i === 0 ? { number: '127', buyerConfirmation: {
          decidedAt: null, hasDiscrepancy: false, linkExpiresAt: '2099-01-01T00:00:00Z', smsStatus: 'SENT',
        } } : i === 1 ? { number: '129', buyerLinkMissingAfterExit: true } : null,
      }));
      return route.fulfill({ json: { success: true, capabilities: {
        canManageAccountingCandidates: false, canManageAccountingConfirmation: false,
      }, data: rows.slice((requestedPage - 1) * pageSize, requestedPage * pageSize),
      pagination: { page: requestedPage, pageSize, total: rows.length } } });
    }
    if (path.endsWith('/document-read-model')) {
      const id = path.split('/').at(-2)!;
      details.push(id);
      if (id === 'case-0') return route.fulfill({ status: 503, json: { success: false } });
      return route.fulfill({ json: { success: true, data: { id, status: 'PENDING', allocationRevision: {
        lines: [{ id: 'item', sourceContractId: 'contract', sourceContractItemId: 'stone', quantity: '1',
          unit: 'count', snapshot: { contractNumber: '100341', productName: 'سنگ نمونه' } }],
        pricedAllocationEvents: [{ allocationRevisionLineId: 'item', netAmount: '300' }],
      } } } });
    }
    return route.fallback();
  });
  await page.route('**/api/accounting/loadings/*/sales-invoices', route => route.fulfill({
    json: { success: true, data: { invoices: [], canIssue: false } },
  }));
  await page.goto('/dashboard/accounting/dispatch');
  const row = (n: number) => page.getByRole('row').filter({ has: page.getByText(`راننده نمونه ${n}`, { exact: true }) });
  await expect(row(0)).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'تأیید خریدار' })).toBeVisible();
  await expect(row(0).getByText('در انتظار تأیید خریدار', { exact: true })).toBeVisible();
  await expect(row(1).getByText('لینک تأیید ساخته نشده', { exact: true })).toBeVisible();
  expect(new Set(listPages)).toEqual(new Set([1]));
  const initialListCount = listPages.length;
  expect(details).toEqual([]);
  const open = (n: number) => row(n).getByRole('button', { name: 'جزئیات اقلام و اسناد بارگیری' }).click();
  await open(0);
  await expect(page.getByText('جزئیات قیمت این پرونده در دسترس نیست', { exact: false })).toBeVisible();
  expect(details).toEqual(['case-0']);
  await page.keyboard.press('Escape');
  await open(1);
  await expect(page.getByText('سنگ نمونه', { exact: false })).toBeVisible();
  expect(details).toEqual(['case-0', 'case-1']);
  expect(listPages).toHaveLength(initialListCount);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'بعدی', exact: true }).click();
  await expect(row(65)).toBeVisible();
  expect(listPages.slice(initialListCount)).toEqual([2]);
  expect(details).toEqual(['case-0', 'case-1']);
});
