import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test('closes a financially verified correction from the contract case', async ({ page }) => {
  await loginAsAdmin(page);
  const contractId = 'correction-close-qa';
  const correctionId = 'correction-qa';
  let resolved = false;
  await page.route(`**/api/accounting/contracts/${contractId}`, route => route.fulfill({ json: {
    success: true,
    data: {
      contract: {
        contractId, contractNumber: 'QA', status: 'SIGNED', customer: { displayName: 'مشتری آزمون' },
        accounting: { totalContractAmount: 120, invoicedAmount: 120, receivedAmount: 0, remainingAmount: 120 },
      },
      sourceSnapshot: { items: [], deliveries: [], paymentSchedule: [] },
      financialRecords: [], financialEvidenceReviewCases: [], flags: [], lifecycleRequests: [],

      correctionRequests: [{ id: correctionId, status: resolved ? 'RESOLVED' : 'SALES_EDITED', requestIdempotencyKey: 'qa' }],
      replacementWorkflow: resolved ? null : {
        correctionRequestId: correctionId, amountChanged: true, canResolve: true, oldAmount: 100, correctedAmount: 120, blockingReasons: [],
      },
      correctionVerification: resolved ? null : {
        correctionRequestId: correctionId, duty: { id: 'verify-qa', sourceVersion: 4, envelopeVersion: 1 },
      },
    },
  } }));
  await page.route('**/api/accounting/actions', route => {
    throw new Error(`Unexpected legacy accounting action: ${route.request().method()}`);
  });
  await page.route('**/api/duties/verify-qa/respond', async route => {
    expect(route.request().postDataJSON()).toEqual({
      actionCode: 'VERIFY', reason: 'صورتحساب جایگزین بررسی شد.', expectedSourceVersion: 4, expectedEnvelopeVersion: 1,
    });
    resolved = true;
    await route.fulfill({ json: { success: true, data: {} } });
  });
  await page.goto(`/dashboard/accounting/contracts/${contractId}?section=financial`);
  await page.getByRole('button', { name: 'بستن اصلاح', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'بستن درخواست اصلاح' });
  await dialog.getByRole('textbox', { name: 'یادداشت بستن درخواست' }).fill('صورتحساب جایگزین بررسی شد.');
  await dialog.getByRole('button', { name: 'بستن اصلاح', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'جایگزینی رکورد مالی' })).toHaveCount(0);
  expect(resolved).toBe(true);
});
