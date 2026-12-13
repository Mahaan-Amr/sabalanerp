import { expect, test } from '@playwright/test';
import { assertMinimumTargetSize, assertNoHorizontalOverflow, loginAsAdmin, setTheme, setViewportAndZoom } from './support/design-system';

for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`loading confirmations share the Sales overlay presentation at ${width}px in ${theme}`, async ({ page }, testInfo) => {
      await loginAsAdmin(page);
      await setViewportAndZoom(page, { width, height: 900 });
      await setTheme(page, theme);
      const id = 'logistics-overlay-parity';
      await page.route('**/api/dashboard/action-availability**', route => route.fulfill({ json: {
        success: true, data: Object.fromEntries(['EDIT_LOADING', 'FINALIZE_LOADING', 'CANCEL_LOADING', 'CREATE_CORRECTION']
          .map(key => [key, { enabled: true }])),
      } }));
      let status = 'DRAFT';
      await page.route(`**/api/logistics/loadings/${id}`, route => route.fulfill({ json: { success: true, data: {
        id, status, loadingNumber: '9001', finalizationPrerequisite: 'CANONICAL_ALLOCATION_PRESENT',
        loadingDate: '2026-11-30T08:00:00Z', canonicalAllocationRevisions: [{ id: 'revision' }],
        customer: { firstName: 'مشتری', lastName: 'آزمون' },
        lines: [{ id: 'line', productRowId: 'stone', sourceContractItemId: 'item', quantity: '95.8', unit: 'squareMeter',
          productSnapshot: { name: 'سنگ گرانیت' }, sourceContract: { contractNumber: '101200' } }],
        measurementCorrections: [], measurementCorrectableRows: ['stone'],
      } } }));
      await page.route(`**/api/logistics/loadings/${id}/cancellation-documents`, route => route.fulfill({
        json: { success: true, data: { documents: [], canVoidDocuments: true } },
      }));
      await page.route(`**/api/logistics/loadings/${id}/sales-invoices`, route => route.fulfill({
        json: { success: true, data: { invoices: [], ready: false } },
      }));

      await page.route(`**/api/logistics/loadings/${id}/current-exit-authorizations`, route => route.fulfill({
        json: { success: true, data: [{ id: 'exit-fixture', dispatchNumber: '144' }] },
      }));
      await page.route(`**/api/logistics/loadings/${id}/past-exit`, route => route.fulfill({
        json: { success: true, data: [{ id: 'waybill', number: '144', issuedAt: '2026-11-30T08:00:00Z' }] },
      }));
      await page.route('**/api/dispatch-cases**', route => {
        const detail = new URL(route.request().url()).pathname.endsWith('/turn-fixture');
        return route.fulfill({ json: detail ? { success: true, data: {
          case: { id: 'turn-fixture', loadingId: id }, currentAction: 'GUARD_REVIEW', events: [],
        } } : { success: true, data: [{ id: 'turn-fixture', loadingId: id,
          driverName: 'راننده آزمون', loadingNumber: '9001', status: 'WAITING_AT_GATE' }] } });
      });

      const verify = async (label: string, name: string, fromMenu = false) => {
        if (fromMenu) await page.getByRole('button', { name: 'عملیات بارگیری' }).click();
        await page.getByRole('button', { name: label, exact: true }).click();
        const dialog = page.getByRole('dialog', { name, exact: true });
        await expect(dialog).toBeVisible();
        await expect(dialog).toHaveAttribute('data-erp-sheet-appearance', 'form');
        await expect(dialog.locator('xpath=ancestor-or-self::*[@data-erp-material="glass"][1]')).toBeVisible();
        await assertNoHorizontalOverflow(page);
        await expect(async () => assertMinimumTargetSize(dialog.locator('button, textarea'))).toPass();
        await dialog.screenshot({ path: testInfo.outputPath(`${name}.png`) });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
      };

      await page.goto(`/dashboard/logistics/loadings/${id}`);
      await verify('نهایی‌سازی بارگیری', 'نهایی‌سازی بارگیری', true);
      await verify('حذف پیش‌نویس', 'حذف پیش‌نویس', true);
      status = 'FINALIZED';
      await page.reload();
      await verify('لغو بارگیری نهایی‌شده پیش از خروج', 'لغو بارگیری نهایی‌شده پیش از خروج', true);
      await verify('ثبت اصلاح مقدار', 'اصلاح مقدار بارگیری', true);
      await page.getByRole('button', { name: 'اقلام بارگیری', exact: true }).click();
      await verify('اصلاح مدیریتی واحد', 'اصلاح مدیریتی واحد');
      await page.getByRole('button', { name: 'خلاصه', exact: true }).click();
      await verify('ثبت خروج بارنامهٔ 144', 'ثبت خروج خودرو');
      await verify('ثبت خروج انجام‌شده', 'ثبت خروج انجام‌شده');
      await page.getByRole('button', { name: 'مراحل ارسال', exact: true }).click();
      await verify('مشاهده مراحل ارسال', 'مراحل ارسال');
    });
  }
}
