import { expect, test } from '@playwright/test';
import { loginAsAdmin, assertNoHorizontalOverflow, setTheme } from './support/design-system';

const pickupContext = { contracts: [{ id: 'selected-contract', number: '100101' }], partners: [{ caseId: 'selected-case', name: 'همکار انتخاب‌شده' }] };

test('personal pickup selects a passenger car without manual identity and clears quantity on switching', async ({ page }, testInfo) => {
  await loginAsAdmin(page);
  let personal = false;
  const ordinaryDriver = { id: 'ordinary-turn', source: 'EXTERNAL', firstName: 'راننده عادی', lastName: 'آزمون', vehicleType: 'کامیون', queueStatus: 'ENTERED_LOADING_AREA' };
  const draft: any = { id: 'personal-ui-loading', loadingNumber: '9001', status: 'DRAFT', customerId: 'customer', projectId: 'project',
    customer: { firstName: 'مشتری', lastName: 'انتخاب‌شده' }, project: { projectName: 'پروژه آزمون', address: 'نشانی آزمون' },
    guardQueueTurns: [], canonicalAllocationDrafts: [], driverAssignments: [],
    lines: [{ id: 'line', sourceContractId: 'selected-contract', sourceContractItemId: 'item', productId: 'product', quantity: 2,
      unit: 'count', productSnapshot: { name: 'سنگ آزمون' }, sourceSnapshot: { contractNumber: '100101', remainingQuantity: 5 } }] };
  await page.route('**/api/logistics/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/transport')) {
      expect(route.request().postDataJSON()).toEqual({ mode: personal ? 'DRIVERS' : 'PERSONAL' });
      personal = !personal;
      draft.guardQueueTurns = personal ? [{ id: 'personal-turn', driverSource: 'PERSONAL_PICKUP', status: 'RESERVED_FOR_LOADING', loadingId: draft.id }] : [];
      draft.lines[0].quantity = 0;
      return route.fulfill({ json: { success: true, data: { turn: personal ? { id: 'personal-turn' } : null } } });
    }
    if (path.endsWith(`/loadings/${draft.id}`)) return route.fulfill({ json: { success: true, data: draft } });
    if (path.endsWith('/drivers')) return route.fulfill({ json: { success: true, data: [ordinaryDriver, ...(personal ? [{ id: 'personal-turn', source: 'PERSONAL_PICKUP',
      firstName: 'راننده شخصی', vehicleType: 'سواری', queueStatus: 'RESERVED', reservedLoading: { id: draft.id } }] : [])] } });
    if (path.endsWith('/remaining')) return route.fulfill({ json: { success: true, data: { groups: [] } } });
    if (path.endsWith('/customers')) return route.fulfill({ json: { success: true, data: [] } });
    return route.continue();
  });
  await page.goto(`/dashboard/logistics/loadings/new?draftId=${draft.id}`);
  const personalButton = page.getByRole('button', { name: 'راننده شخصی', exact: true });
  await expect(personalButton).toHaveAttribute('aria-pressed', 'false');
  await personalButton.click();
  await expect(personalButton).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('main').last()).toContainText('سواری');
  await expect(page.getByRole('button', { name: 'رانندگان دیگر', exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: /پلاک|کد ملی|شماره همراه/ })).toHaveCount(0);
  await setTheme(page, 'dark');
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("personal-pickup-mobile.png"), fullPage: true });
  await page.getByRole('button', { name: /راننده عادی آزمون/ }).click();
  await expect(page.locator('main').last()).not.toContainText('سواری');
  await expect(personalButton).toBeEnabled();
  await expect(personalButton).toHaveAttribute('aria-pressed', 'false');
});

test('Partner loading follows the shared wizard and recovers a lost finalization response', async ({ page }) => {
  await loginAsAdmin(page);
  const id = 'partner-pickup-finalize';
  const turnId = 'partner-pickup-turn';
  const owner = { caseId: 'fixture-case', revision: 1, integrityHash: 'fixture-hash' };
  const deliveryId = 'fixture-delivery';
  const customer = { id: 'fixture-customer', customerName: 'مشتری نمونه', loadableProjectCount: 1 };
  const project = { id: `partner:${owner.caseId}:${deliveryId}`, customerId: customer.id, projectName: 'پروژه نمونه',
    sourceKind: 'PARTNER_CASE', owner, deliveryId, date: '2026-11-29', contractNumber: '100001', remainingCount: 1 };
  const row = { productRowId: 'fixture-row', description: 'سنگ نمونه', unit: 'm', plannedQuantity: '2' };
  const draft = {
    loadingId: id, loadingNumber: '9002', contractNumber: project.contractNumber, status: 'DRAFT',
    personalTurnId: null as string | null, selectedRowIds: [] as string[], notes: '',
    source: { sourceKind: 'PARTNER_CASE', owner, deliveryId, plannedDate: project.date,
      recipient: { customerId: customer.id, displayName: customer.customerName, destination: project.projectName }, rows: [row] },
    remainingRows: [{ productRowId: row.productRowId, quantity: '2' }],
    allocations: [] as { queueTurnId: string; reservationActive: boolean; lines: { productRowId: string; quantity: string }[] }[],
  };
  let finalized = false;
  const detail = {
    loadingDate: '2026-11-29T10:00:00Z', finalizedAt: '2026-11-29T10:12:00Z',
    drivers: [{ firstName: 'راننده شخصی', vehicleType: 'سواری', vehiclePlate: null, phone: null }],
    lines: [{ id: row.productRowId, name: row.description, unit: row.unit, quantity: '1.25' }],
  };
  await page.route('**/api/logistics/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/customers')) return route.fulfill({ json: { success: true, data: [customer] } });
    if (path.endsWith('/projects')) return route.fulfill({ json: { success: true, data: [project] } });
    if (path.endsWith('/loadings')) {
      expect(route.request().postDataJSON()).toMatchObject({ sourceKind: 'PARTNER_CASE', expected: owner, deliveryId });
      return route.fulfill({ json: { success: true, data: { loadingId: id } } });
    }
    if (path.endsWith(`/loadings/${id}`)) return route.fulfill({ json: { success: true,
      data: { ...draft, status: finalized ? 'FINALIZED' : 'DRAFT', detail: finalized ? detail : null } } });
    if (path.endsWith('/sales-invoices')) return route.fulfill({ json: { success: true, data: {
      ready: false, blockedReason: null, invoices: [{ id: 'partner-invoice', number: '11', status: 'ISSUED' }],
    } } });
    if (path.endsWith('/drivers')) return route.fulfill({ json: { success: true, data: [] } });
    if (path.endsWith('/transport')) {
      expect(route.request().postDataJSON()).toEqual({ mode: 'PERSONAL', expected: owner });
      draft.personalTurnId = turnId;
      return route.fulfill({ json: { success: true, data: { turn: { id: turnId } } } });
    }
    if (path.endsWith('/partner-draft')) {
      const payload = route.request().postDataJSON();
      expect(payload.expected).toEqual(owner);
      draft.selectedRowIds = payload.rowIds;
      draft.notes = payload.notes;
      draft.allocations = payload.allocations.map((allocation: (typeof draft.allocations)[number]) => ({ ...allocation, reservationActive: true }));
      return route.fulfill({ json: { success: true, data: { loadingId: id } } });
    }
    if (path.endsWith(`/loadings/${id}/finalize`)) {
      expect(route.request().postDataJSON()).toMatchObject({ expected: owner });
      expect(draft.selectedRowIds).toEqual([row.productRowId]);
      expect(draft.allocations[0].lines).toEqual([{ sourceKind: 'PARTNER_CASE', productRowId: row.productRowId, quantity: '1.25', unit: 'm', pieceCount: '1' }]);
      expect(draft.notes).toBe('یادداشت نمونه');
      finalized = true;
      return route.abort('connectionreset');
    }
    return route.fallback();
  });
  await page.goto('/dashboard/logistics/loadings/new');
  const next = page.getByRole('button', { name: 'بعدی', exact: true });
  await page.getByRole('button', { name: /مشتری نمونه/ }).click();
  await page.getByRole('button', { name: /پروژه نمونه/ }).click();
  await expect(page.getByRole('heading', { name: 'انتخاب ردیف‌های قرارداد' })).toBeVisible();
  await next.click();
  await expect(page.getByText('حداقل یک ردیف از قراردادها را انتخاب کنید.')).toBeVisible();
  await page.getByRole('checkbox', { name: /انتخاب سنگ نمونه/ }).check();
  await next.click();
  await expect(page.getByRole('heading', { name: 'انتخاب رانندگان آماده بارگیری' })).toBeVisible();
  await next.click();
  await expect(page.getByText('حداقل یک راننده وارد محوطه بارگیری را انتخاب کنید.')).toBeVisible();
  await page.getByRole('button', { name: 'راننده شخصی', exact: true }).click();
  await next.click();
  await expect(page.getByRole('heading', { name: 'مقداردهی بر اساس راننده' })).toBeVisible();
  await page.getByRole('button', { name: 'مقدار مستقیم', exact: true }).click();
  await page.getByRole('textbox', { name: 'مقدار مستقیم', exact: true }).fill('نامعتبر');
  await page.getByRole('button', { name: 'خط راس', exact: true }).click();
  await page.getByRole('textbox', { name: 'خط راس', exact: true }).fill('۱٫۲۵');
  await page.getByRole('textbox', { name: 'تعداد', exact: true }).fill('۲');
  await next.click();
  await expect(page.getByText('مقدار بارگیری از مانده تحویل بیشتر است.')).toBeVisible();
  await page.getByRole('textbox', { name: 'تعداد', exact: true }).fill('۱');
  await next.click();
  await expect(page.getByRole('heading', { name: 'بازبینی و نهایی‌سازی' })).toBeVisible();
  await page.getByRole('textbox', { name: 'یادداشت' }).fill('یادداشت نمونه');
  await page.getByRole('button', { name: 'نهایی‌سازی', exact: true }).click();
  await expect(page).toHaveURL(`/dashboard/logistics/loadings/${id}`);
  await expect(page.getByRole('heading', { name: 'وضعیت بارگیری' })).toBeVisible();
  await expect(page.getByText('راننده شخصی', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'دانلود فاکتور', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'اقلام بارگیری', exact: true }).click();
  await expect(page.getByText('سنگ نمونه', { exact: true })).toBeVisible();
  await expect(page.getByText('۱٫۲۵ متر طول', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'برگه چاپی', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'برگه بارگیری سبلان' })).toBeVisible();
  await page.getByRole('button', { name: 'مراحل ارسال', exact: true }).click();
  await expect(page.getByRole('button', { name: 'مراحل ارسال', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.goto(`/dashboard/logistics/loadings/new?draftId=${id}`);
  await expect(page).toHaveURL(`/dashboard/logistics/loadings/${id}`);
});

test('personal pickup Guard exit shows selected customer, Partner and contract without a plate or admission', async ({ page }, testInfo) => {
  await loginAsAdmin(page);
  let exited = false;
  await page.route('**/api/security/exit-desk/authorizations**', route => {
    if (route.request().method() === 'POST') {
      exited = true;
      return route.fulfill({ json: { success: true, data: { id: 'exit', smsIntent: { status: 'PENDING' } } } });
    }
    return route.fulfill({ json: { success: true, data: exited ? [] : [{ id: 'authorization', dispatchNumber: '100001',
      validUntil: '2027-01-01T00:00:00Z', admissionSnapshot: { driver: { firstName: 'راننده شخصی' }, vehicle: { vehicleType: 'سواری' } },
      summary: { driverSource: 'PERSONAL_PICKUP', customerName: 'مشتری نهایی انتخاب‌شده', personalPickup: pickupContext } }] } });
  });
  await page.route('**/api/security/canonical-driver-queue**', route => route.fulfill({ json: { success: true,
    data: route.request().url().includes('/admission-options') ? { internalAssignments: [], externalDrivers: [], externalVehicles: [] } : [] } }));
  await page.goto('/dashboard/security/vehicles?operation=sales-exit');
  const exits = page.locator('main').last();
  await expect(exits.getByRole('heading', { name: 'خروج مجاز گیت', exact: true })).toBeVisible();
  await expect(exits).toContainText('مشتری نهایی انتخاب‌شده');
  await expect(exits).toContainText('همکار انتخاب‌شده');
  await expect(exits).toContainText('100101');
  await expect(exits).not.toContainText('بدون پلاک');
  await expect(exits).not.toContainText('نسخه چاپی به‌تنهایی');
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("personal-pickup-mobile.png"), fullPage: true });
  await exits.getByRole('button', { name: 'ثبت خروج', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'ثبت خروج فیزیکی', exact: true }).click();
  await expect(page.getByText('مجوز معتبر برای خروج وجود ندارد', { exact: true })).toBeVisible();
  expect(exited).toBe(true);
});
