import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test('Guard shows the cause for disabled drivers and confirms an exact management release', async ({ page }) => {
  const block = { exitId: 'blocked-exit', source: 'PHYSICAL', occurredAt: '2026-12-13T09:00:00Z' };
  let released = false;
  await page.route('**/api/security/canonical-driver-queue**', route => {
    const url = new URL(route.request().url());
    const history = url.searchParams.get('history') === 'true';
    if (url.pathname.endsWith('/admission-options')) {
      return route.fulfill({ json: { success: true, data: {
        internalAssignments: [{
          driverId: 'internal-driver', assignmentId: 'current-assignment', driverName: 'راننده داخلی آزمون',
          plate: '12 ب 345 ایران 67', fleetCode: 'QA', blockingExits: released ? [] : [block],
        }],
        externalDrivers: [{
          id: 'external-driver', firstName: 'راننده بیرونی', lastName: 'آزمون', vehicleId: 'external-vehicle',
          blockingExits: [block],
        }],
        externalVehicles: [],
      } } });
    }
    return route.fulfill({ json: {
      success: true,
      data: history ? [{
        id: 'past-turn', driverSource: 'INTERNAL', status: 'VOIDED', admittedAt: '2026-12-13T08:00:00Z',
        admissionSnapshot: { driver: { firstName: 'راننده داخلی', lastName: 'آزمون' } },
        deliveryReceipts: [{
          ...block, receiptId: 'exact-receipt', status: 'PENDING', outcomeVersion: 2,
          canRecover: true, canReturn: true, canReopen: false,
          canOverrideAdmission: !released, admissionOverridden: released,
        }],
      }] : [],
      pagination: { page: 1, total: history ? 1 : 0, pageSize: 10 },
    } });
  });
  await page.route('**/api/security/vehicle-movements**', route => route.fulfill({ json: { success: true, data: [] } }));
  await page.route('**/api/security/delivery-receipts/exact-receipt/override-admission', route => {
    expect(route.request().postDataJSON()).toEqual({ outcomeVersion: 2 });
    released = true;
    return route.fulfill({ json: { success: true } });
  });

  await loginAsAdmin(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard/security/vehicles');
  await page.getByRole('button', { name: 'پذیرش راننده', exact: true }).last().click();
  const admission = page.getByRole('dialog', { name: 'پذیرش راننده و خودرو' });
  await admission.getByRole('combobox', { name: 'راننده و خودروی آماده' }).click();
  await expect(page.getByRole('option', { name: /راننده داخلی آزمون.*خروج تعیین‌تکلیف‌نشده/ })).toBeDisabled();
  await page.keyboard.press('Escape');
  await admission.getByRole('button', { name: 'راننده بیرونی', exact: true }).click();
  await admission.getByRole('combobox', { name: 'راننده', exact: true }).click();
  await expect(page.getByRole('option', { name: /راننده بیرونی آزمون.*خروج تعیین‌تکلیف‌نشده/ })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(admission.getByRole('button', { name: 'ثبت پذیرش', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'سوابق تردد', exact: true }).click();
  await page.getByRole('button', { name: 'رفع قفل پذیرش', exact: true }).click();
  const override = page.getByRole('dialog', { name: 'رفع قفل پذیرش' });
  await expect(override.getByText(/به‌طور دائمی/)).toBeVisible();
  expect(released).toBe(false);
  await override.getByRole('button', { name: 'رفع قفل پذیرش', exact: true }).click();
  await expect(page.getByText('قفل پذیرش رفع شده', { exact: true })).toBeVisible();
  await expect(page.getByText('در انتظار تعیین تکلیف', { exact: true })).toBeVisible();
});
