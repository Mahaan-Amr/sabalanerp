import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test('Accounting prices healthy allocated linear stone by square meter at 390px', async ({ page }) => {
  const caseId = 'project-return-516';
  const date = '2026-11-25T08:00:00.000Z';
  const projectId = 'project-516';
  const versionId = 'version-516';
  const item = {
    id: 'item-516', productId: 'product-516', productName: 'سنگ طولی', productCode: 'RETURN-516',
    unit: 'meter', healthyQuantity: '15', damagedQuantity: '2', effectiveWidthMeters: '0.4',
    healthyAreaSquareMeters: '6', damagedAreaSquareMeters: '0.8',
  };
  const firstSource = { originalInvoiceId: 'invoice-1', originalLineId: 'line-1', dispatchEvidenceId: 'dispatch-1' };
  const secondSource = { originalInvoiceId: 'invoice-1', originalLineId: 'line-1', dispatchEvidenceId: 'dispatch-2' };
  const source = (number: string, row: typeof firstSource) => ({
    ...row, originalInvoiceNumber: 'SALE-' + number, contractNumber: 'CONTRACT-' + number,
    projectId, deliveredAt: date, originalNetRateRials: '10000000', netAreaRate: number === '1' ? '10000000' : '20000000',
    serviceRates: number === '1' ? [
      { name: 'ابزار گرد', rate: '10000', unit: 'meter' },
      { name: 'پرداخت', rate: '50000', unit: 'squareMeter' },
    ] : [],
    remainingQuantity: '9', draftRemainingQuantity: '4', lineRemainingQuantity: '13.5', dispatchRemainingQuantity: '9',
  });
  const rows = [
    { ...source('1', firstSource), quantity: '5' },
    { ...source('2', secondSource), quantity: '8.5' },
  ];
  let saved = false;
  await page.route('**/api/accounting/project-returns/' + caseId + '**', route => {
    if (route.request().method() === 'PUT') {
      expect(route.request().postDataJSON()).toMatchObject({
        expectedVersionId: versionId, expectedDraftNumber: 1,
        items: [{
          itemId: item.id, agreedUnitRateRials: null, agreedRateBasis: 'HEALTHY_SQUARE_METER',
          rows: [{ ...firstSource, quantity: '5', serviceIndexes: [0] }, { ...secondSource, quantity: '9.5', serviceIndexes: [] }],
        }],
      });
      saved = true;
    }
    return route.fulfill({ json: { success: true, data: {
      receipt: {
        id: caseId, customerName: 'مشتری آزمون مرجوعی', operationStatus: 'ACTIVE', createdAt: date,
        version: { id: versionId, submittedAt: date, projects: [{ projectId, projectName: 'پروژه سپید' }], items: [item] },
      },
      items: [{
        ...item, candidates: [source('1', firstSource), source('2', secondSource)],
        rows: saved ? [{ ...rows[0], serviceIndexes: [0] }, { ...rows[1], quantity: '9.5' }] : rows,
        agreedUnitRateRials: null, agreedRateBasis: null,
        draftAmountRials: saved ? '96050000' : null, legacyRateNeedsReview: !saved,
        allocatedQuantity: saved ? '14.5' : '13.5', unallocatedQuantity: saved ? '0.5' : '1.5',
      }],
      prior: null, draft: { number: saved ? 2 : 1, createdAt: date }, canAllocate: true, allocationStatus: 'DRAFT',
      correctionBlocks: [], postingBlock: saved
        ? { code: 'FINANCE_CONNECTION_UNAVAILABLE', message: 'اتصال ثبت مالی مرجوعی پروژه هنوز فعال نیست.' }
        : { code: 'RATE_REQUIRED', message: 'نرخ خالص مرجع فروش تأیید نشده است.' },
    } } });
  });

  await loginAsAdmin(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard/accounting/returns/project/' + caseId);
  await expect(page.getByRole('textbox', { name: /نرخ توافقی/ })).toHaveCount(0);
  await expect(page.getByText(/با ذخیرهٔ نسخهٔ جدید نرخ خالص/)).toBeVisible();
  await expect(page.getByText('۱٬۰۰۰٬۰۰۰ تومان', { exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: /ابزار گرد/ }).check();
  await page.getByRole('textbox', { name: /مقدار تخصیص.*SALE-2/ }).fill('۹٫۵');
  await page.getByRole('button', { name: 'ذخیره پیش‌نویس', exact: true }).click();
  await expect(page.getByText('پیش‌نویس تخصیص ذخیره شد.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('checkbox', { name: /ابزار گرد/ })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: /پرداخت/ })).not.toBeChecked();
  await expect(page.getByText('۹٬۶۰۵٬۰۰۰ تومان', { exact: true })).toBeVisible();
  await expect(page.getByText('اتصال ثبت مالی مرجوعی پروژه هنوز فعال نیست.')).toBeVisible();
});
