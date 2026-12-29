import { expect, test } from '@playwright/test';
import { loginAsAdmin as login } from './support/design-system';

test('Guard admits a canonical visit and advances it while legacy history remains read-only', async ({ page }) => {
  let canonicalTurns: any[] = [];
  let admissions = 0;
  let voids = 0;
  let exits = 0;
  let failedExits = 0;
  const legacyQueueQueries: string[] = [];
  let authorizedExits: any[] = [{ id: 'authorization-1', waybillId: 'waybill-1', dispatchNumber: '1000000001',
    sepidarInvoiceNumbers: ['003658', '3659'],
    validUntil: '2026-08-08T08:00:00.000Z', admissionSnapshot: { driver: { firstName: 'راننده', lastName: 'مجاز' }, plate: { plate: '44ه444ایران44' } } }];
  await page.route('**/api/security/exit-desk/authorizations**', async (route) => {
    if (route.request().method() === 'POST') {
      if (route.request().url().includes('authorization-expired')) {
        failedExits += 1;
        authorizedExits = [];
        await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ success: false, error: 'Expired authorization' }) });
        return;
      }
      exits += 1;
      authorizedExits = [];
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ success: true,
        data: { id: 'physical-exit-1', smsIntent: { status: 'NEEDS_ATTENTION' } } }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: authorizedExits }) });
  });
  await page.route('**/api/security/canonical-driver-queue**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/admission-options')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {
        internalAssignments: [{ driverId: 'internal-1', vehicleId: 'company-1', assignmentId: 'assignment-1', driverName: 'راننده داخلی', vehicleType: 'کامیون', fleetCode: 'F-101', plate: '11ب111ایران11' }],
        externalDrivers: [{ id: 'external-driver-1', vehicleId: 'external-vehicle-1', assignmentId: 'external-assignment-1', firstName: 'راننده', lastName: 'متفرقه', nationalCode: '0012345678', phone: '09120000000' }],
        externalVehicles: [{ id: 'external-vehicle-1', vehicleType: 'کامیون', plate: '22ج222ایران22' }],
      } }) });
      return;
    }
    if (request.method() === 'POST' && url.pathname.endsWith('/available')) {
      canonicalTurns = canonicalTurns.map((turn) => turn.id === 'turn-1' ? { ...turn, status: 'AVAILABLE_FOR_LOADING' } : turn);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: canonicalTurns[0] }) });
      return;
    }
    if (request.method() === 'POST' && url.pathname.endsWith('/close-without-loading')) {
      canonicalTurns = [];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { id: 'turn-1', status: 'CLOSED_WITHOUT_LOADING' } }) });
      return;
    }
    if (request.method() === 'POST' && url.pathname.endsWith('/void')) {
      voids += 1;
      canonicalTurns = [];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { id: 'turn-2', status: 'VOIDED' } }) });
      return;
    }
    if (request.method() === 'POST' && url.pathname.endsWith('/canonical-driver-queue')) {
      admissions += 1;
      const data = request.postDataJSON();
      if (data.source === 'CUSTOMER_PICKUP') {
        expect(data).toEqual({ source: 'CUSTOMER_PICKUP', vehicleType: 'وانت', plate: '12 ب 345 ایران 67', phone: '09123456789' });
        canonicalTurns = [{ id: 'turn-1', status: 'WAITING_AT_GATE', driverSource: data.source,
          admittedAt: '2026-08-07T08:00:00.000Z', admissionSnapshot: {
            driver: { firstName: 'راننده متفرقه' }, vehicle: { vehicleType: data.vehicleType }, plate: { plate: data.plate },
          } }];
        await route.fulfill({ status: 201, json: { success: true, data: canonicalTurns[0] } });
        return;
      }
      const external = data.source === 'EXTERNAL';
      if (external) expect(request.postDataJSON()).toMatchObject({ source: 'EXTERNAL', driverId: 'external-driver-1', vehicleId: 'external-vehicle-1' });
      canonicalTurns = [{
        id: external ? 'turn-2' : 'turn-1', status: 'WAITING_AT_GATE', driverSource: external ? 'EXTERNAL' : 'INTERNAL', admittedAt: '2026-08-07T08:00:00.000Z',
        admissionSnapshot: { driver: { firstName: 'راننده', lastName: external ? 'متفرقه' : 'داخلی', phone: '09120000000' }, vehicle: { vehicleType: 'کامیون' }, plate: { plate: external ? '22ج222ایران22' : '11ب111ایران11' } },
      }];
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ success: true, data: canonicalTurns[0] }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: canonicalTurns }) });
  });
  await page.route('**/api/security/driver-queue**', (route) => {
    expect(route.request().method()).toBe('GET');
    legacyQueueQueries.push(new URL(route.request().url()).searchParams.get('history') ?? '');
    return route.fulfill({ json: { success: true, data: [{
      id: 'legacy-turn-1', status: 'OUT_OF_QUEUE', enteredAt: '2025-01-01T08:00:00.000Z', historicalOnly: true,
      vehiclePair: { firstName: 'راننده', lastName: 'قدیمی', vehiclePlate: '33د333ایران33' },
    }] } });
  });
  await page.route('**/api/security/vehicle-pairs**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) }));
  await page.route('**/api/security/vehicle-movements**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) }));

  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard/security/vehicles');

  const workspace = page.locator('section.sds-workspace[aria-labelledby]');
  await expect(workspace.getByRole('heading', { name: 'رانندگان حاضر', exact: true })).toBeVisible();
  await workspace.getByRole('button', { name: 'پذیرش راننده', exact: true }).last().click();
  const admission = page.getByRole('dialog', { name: 'پذیرش راننده و خودرو' });
  await admission.getByRole('combobox', { name: 'راننده و خودروی آماده' }).click();
  await page.getByRole('option', { name: /راننده داخلی.*F-101/ }).click();
  await admission.getByRole('button', { name: 'ثبت پذیرش', exact: true }).click();
  await expect.poll(() => admissions).toBe(1);
  const search = workspace.getByRole('searchbox', { name: 'جستجو در صف' });
  await search.fill('۰۹۱۲۰۰۰۰۰۰۰');
  const identity = workspace.getByText(/راننده داخلی · 11ب111ایران11/);
  await expect(identity).toBeVisible();
  await search.fill('بدون نتیجه');
  await expect(identity).toBeHidden();
  await expect(workspace.getByText('راننده‌ای مطابق جستجو پیدا نشد')).toBeVisible();
  await search.fill('');
  await workspace.getByRole('button', { name: 'ورود برای بارگیری', exact: true }).click();
  await expect(workspace.getByText('آماده بارگیری', { exact: true })).toBeVisible();
  await workspace.getByRole('button', { name: 'خروج بدون بارگیری', exact: true }).click();
  const closeWithoutLoading = page.getByRole('dialog', { name: 'خروج بدون بارگیری' });
  await closeWithoutLoading.getByRole('textbox', { name: 'دلیل' }).fill('پایان مراجعه آزمایشی');
  await closeWithoutLoading.getByRole('button', { name: 'تأیید و ثبت', exact: true }).click();
  await workspace.getByRole('button', { name: 'پذیرش راننده', exact: true }).last().click();
  const externalAdmission = page.getByRole('dialog', { name: 'پذیرش راننده و خودرو' });
  await externalAdmission.getByRole('button', { name: 'راننده بیرونی', exact: true }).click();
  await externalAdmission.getByRole('combobox', { name: 'راننده', exact: true }).click();
  await page.getByRole('option', { name: 'راننده متفرقه', exact: true }).click();
  const assignedVehicle = externalAdmission.getByRole('combobox', { name: 'خودرو' });
  await expect(assignedVehicle).toBeDisabled();
  await expect(assignedVehicle).toContainText('22ج222ایران22');
  await externalAdmission.getByRole('button', { name: 'ثبت پذیرش', exact: true }).click();
  await expect.poll(() => admissions).toBe(2);
  await workspace.getByRole('button', { name: 'ابطال پذیرش', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'تأیید ابطال پذیرش' });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('textbox', { name: 'دلیل ابطال' }).fill('ثبت اشتباه برای آزمون');
  expect(voids).toBe(0);
  await confirmation.getByRole('button', { name: 'تأیید ابطال', exact: true }).click();
  await expect.poll(() => voids).toBe(1);
  await workspace.getByRole('button', { name: 'پذیرش راننده', exact: true }).last().click();
  await admission.getByRole('button', { name: 'راننده متفرقه', exact: true }).click();
  await expect(admission.getByRole('combobox', { name: 'هدف ورود' })).toHaveText('بارگیری');
  await expect(admission.getByRole('combobox')).toHaveCount(3);
  await expect(admission.getByRole('textbox')).toHaveCount(4);
  const vehicleType = admission.getByRole('combobox', { name: 'نوع خودرو' });
  await vehicleType.click();
  await expect(page.getByRole('option')).toHaveText(['انتخاب کنید', 'کامیون', 'وانت']);
  await page.getByRole('option', { name: 'وانت', exact: true }).click();
  const plate = admission.getByRole('group', { name: 'شماره پلاک', exact: true });
  await plate.getByRole('textbox', { name: 'شماره پلاک: دو رقم سمت چپ' }).fill('۱۲');
  await plate.getByRole('combobox', { name: 'شماره پلاک: حرف' }).click();
  await page.getByRole('option', { name: 'ب', exact: true }).click();
  await plate.getByRole('textbox', { name: 'شماره پلاک: سه رقم' }).fill('۳۴۵');
  await expect(admission.getByRole('button', { name: 'ثبت پذیرش', exact: true })).toBeDisabled();
  await admission.getByRole('textbox', { name: 'شماره همراه مشتری یا راننده' }).fill('۰۹۱۲۳۴۵۶۷۸۹');
  await expect(admission.getByRole('button', { name: 'ثبت پذیرش', exact: true })).toBeDisabled();
  await plate.getByRole('textbox', { name: 'شماره پلاک: کد ایران' }).fill('۶۷');
  await admission.getByRole('button', { name: 'ثبت پذیرش', exact: true }).click();
  await expect.poll(() => admissions).toBe(3);
  await expect(workspace.getByText('راننده متفرقه · 12 ب 345 ایران 67', { exact: true })).toBeVisible();
  await workspace.getByRole('button', { name: 'ورود برای بارگیری', exact: true }).click();
  await expect(workspace.getByText('آماده بارگیری', { exact: true })).toBeVisible();
  await workspace.getByRole('button', { name: 'خروج مجاز', exact: true }).click();
  await expect(workspace.getByRole('heading', { name: 'خروج مجاز گیت', exact: true })).toBeVisible();
  await expect(workspace.getByText('بارنامه 1000000001', { exact: true })).toBeVisible();
  await expect(workspace.getByText('شماره فاکتور سپیدار', { exact: true })).toBeVisible();
  await expect(workspace.getByText('003658', { exact: true })).toBeVisible();
  await expect(workspace.getByText('3659', { exact: true })).toBeVisible();
  await expect(workspace.getByText('راننده مجاز · 44ه444ایران44', { exact: true })).toBeVisible();
  await expect(workspace.getByText('مجوز معتبر', { exact: true })).toBeVisible();
  await expect(workspace.getByRole('button', { name: 'ثبت خروج', exact: true })).toBeEnabled();
  await workspace.getByRole('button', { name: 'ثبت خروج', exact: true }).click();
  const exitConfirmation = page.getByRole('dialog', { name: 'تأیید خروج فیزیکی' });
  await expect(exitConfirmation).toBeVisible();
  expect(exits).toBe(0);
  await exitConfirmation.getByRole('button', { name: 'ثبت خروج فیزیکی', exact: true }).click();
  await expect.poll(() => exits).toBe(1);
  await expect(workspace.getByText(/نیاز به پیگیری/)).toBeVisible();
  await expect(workspace.getByText('مجوز معتبر برای خروج وجود ندارد', { exact: true })).toBeVisible();
  await workspace.getByRole('button', { name: 'پذیرش راننده', exact: true }).first().click();
  authorizedExits = [{ id: 'authorization-expired', waybillId: 'waybill-expired', dispatchNumber: '1000000002',
    validUntil: '2026-08-07T07:00:00.000Z', admissionSnapshot: { driver: { firstName: 'Expired', lastName: 'Driver' }, plate: { plate: '55E555IR55' } } }];
  await page.reload();
  await workspace.getByRole('button', { name: 'خروج مجاز', exact: true }).click();
  await workspace.getByRole('button', { name: 'ثبت خروج', exact: true }).click();
  await page.getByRole('dialog', { name: 'تأیید خروج فیزیکی' }).getByRole('button', { name: 'ثبت خروج فیزیکی', exact: true }).click();
  await expect.poll(() => failedExits).toBe(1);
  await expect(workspace.getByText(/عملیات انجام نشد\. اطلاعات را بررسی و دوباره تلاش کنید/)).toBeVisible();
  expect(exits).toBe(1);
  await expect(workspace.getByRole('button', { name: 'ثبت خروج', exact: true })).toHaveCount(0);
  expect(legacyQueueQueries).toEqual([]);
  await workspace.getByRole('button', { name: 'سوابق قدیمی', exact: true }).click();
  await expect(workspace.getByRole('heading', { name: 'سوابق صف قدیمی', exact: true })).toBeVisible();
  await expect(workspace.getByText('فقط سابقه', { exact: true })).toBeVisible();
  await expect(workspace.getByText('راننده قدیمی · 33د333ایران33', { exact: true })).toBeVisible();
  await expect.poll(() => [...new Set(legacyQueueQueries)].sort()).toEqual(['false', 'true']);
  await expect(workspace.getByRole('button', { name: 'ابطال پذیرش', exact: true })).toHaveCount(0);
  expect(await workspace.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
  })).toBe(true);
});

test('view-only Guard sees redacted queue state without mutation controls', async ({ page }) => {
  let mutations = 0;
  let admissionOptionRequests = 0;
  await page.route('**/api/workspace-permissions/user-workspaces', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [{ workspace: 'security', permission: 'view' }] }) }));
  await page.route('**/api/security/exit-desk/authorizations**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) }));
  await page.route('**/api/security/canonical-driver-queue**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') mutations += 1;
    if (url.pathname.endsWith('/admission-options')) {
      admissionOptionRequests += 1;
      await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ success: false, error: 'edit required' }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, capabilities: { canEdit: false }, data: [{
      id: 'redacted-turn', status: 'WAITING_AT_GATE', driverSource: 'INTERNAL', admittedAt: '2026-08-07T08:00:00.000Z', redacted: true,
      admissionSnapshot: { driver: { firstName: '', lastName: 'راننده' }, vehicle: { vehicleType: 'کامیون' }, plate: { plate: '********11' }, readiness: { status: 'READY' } }, events: [],
    }] }) });
  });
  await page.route('**/api/security/driver-queue**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) }));
  await page.route('**/api/security/vehicle-pairs**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) }));
  await page.route('**/api/security/vehicle-movements**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) }));

  await login(page, '/dashboard/security');
  await page.goto('/dashboard/security/vehicles');
  const workspace = page.locator('section.sds-workspace[aria-labelledby]');
  await expect(workspace.getByText('راننده · ********11', { exact: true })).toBeVisible();
  await expect(workspace.getByRole('button', { name: 'ثبت پذیرش', exact: true })).toHaveCount(0);
  await expect(workspace.getByRole('button', { name: 'ورود برای بارگیری', exact: true })).toHaveCount(0);
  await expect(workspace.getByRole('button', { name: 'ابطال پذیرش', exact: true })).toHaveCount(0);
  await expect(workspace.getByRole('textbox', { name: 'دلیل' })).toHaveCount(0);
  expect(mutations).toBe(0);
  expect(admissionOptionRequests).toBe(0);
  await expect(workspace.getByText('بخشی از اطلاعات خودرویی دریافت نشد')).toHaveCount(0);
});

test('Guard reads historical pages and visit evidence only on demand and restores the selected row', async ({ page }) => {
  const historyPages: string[] = [];
  const eventTurns: string[] = [];
  const secondaryReads: string[] = [];
  const visit = (id: string, lastName: string, status: string) => ({
    id, status, driverSource: 'INTERNAL', admittedAt: '2026-08-07T08:00:00.000Z',
    admissionSnapshot: { driver: { firstName: 'راننده', lastName }, plate: { plate: 'QA' } },
  });

  await page.route('**/api/security/canonical-driver-queue**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/admission-options')) {
      return route.fulfill({ json: { success: true, data: { internalAssignments: [], externalDrivers: [], externalVehicles: [] } } });
    }
    if (url.pathname.endsWith('/events')) {
      eventTurns.push(url.pathname.split('/').at(-2)!);
      return route.fulfill({ json: { success: true, data: [{ id: 'event-1', eventType: 'VOIDED',
        toStatus: 'VOIDED', recordedAt: '2026-08-07T10:00:00.000Z', reason: 'اصلاح پذیرش آزمایشی' }] } });
    }
    if (url.searchParams.get('history') === 'true') {
      const currentPage = url.searchParams.get('page') || '';
      historyPages.push(currentPage);
      return route.fulfill({ json: { success: true,
        data: [currentPage === '2' ? { ...visit('old-visit', 'سابقه دوم', 'VOIDED'), driverPhone: null } : {
          ...visit('recent-visit', 'سابقه اول', 'EXIT_RECORDED'), sepidarInvoiceNumbers: ['001234', '56789'],
          driverPhone: '09120000001',
        }],
        pagination: { page: Number(currentPage), pageSize: 10, total: 11 },
      } });
    }
    return route.fulfill({ json: { success: true, data: [visit('active-visit', 'حاضر', 'WAITING_AT_GATE')] } });
  });
  await page.route('**/api/security/{driver-queue,vehicle-pairs,vehicle-movements}**', route => {
    const path = new URL(route.request().url()).pathname;
    secondaryReads.push(path);
    return route.fulfill({ json: { success: true, data: path.endsWith('/vehicle-movements') ? [{
      id: 'legacy-exit', movementNumber: 'LEGACY-001', purpose: 'SALES_EXIT', direction: 'OUTBOUND', status: 'EXITED',
      sepidarInvoiceNumbers: ['006543'],
      driverPhone: '09120000003',
    }] : [] } });
  });
  await page.route('**/api/security/exit-desk/authorizations**', route =>
    route.fulfill({ json: { success: true, data: [] } }));

  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard/security/vehicles');
  const workspace = page.locator('section.sds-workspace[aria-labelledby]');
  await expect(workspace.getByText('راننده حاضر · QA', { exact: true })).toBeVisible();
  await expect(workspace.getByRole('button', { name: 'ورود برای بارگیری', exact: true })).toBeEnabled();
  expect(historyPages).toEqual([]);
  expect(eventTurns).toEqual([]);
  expect(secondaryReads).toEqual([]);

  await workspace.getByRole('button', { name: 'سوابق تردد', exact: true }).click();
  await expect(workspace.getByText(/راننده سابقه اول/)).toBeVisible();
  await expect(workspace.getByText('001234', { exact: true })).toBeVisible();
  await expect(workspace.getByText('56789', { exact: true })).toBeVisible();
  await expect(workspace.getByText('006543', { exact: true })).toBeVisible();
  await expect(workspace.getByText('09120000001', { exact: true })).toBeVisible();
  await expect(workspace.getByText('09120000003', { exact: true })).toBeVisible();
  expect(historyPages).toEqual(['1']);
  expect(eventTurns).toEqual([]);

  await workspace.getByRole('button', { name: 'بعدی', exact: true }).click();
  await expect(workspace.getByText(/راننده سابقه دوم/)).toBeVisible();
  await expect(workspace.getByText('شماره تماس راننده ثبت نشده', { exact: true })).toBeVisible();
  await expect(workspace.getByText('001234', { exact: true })).toHaveCount(0);
  const openEvents = workspace.getByRole('button', { name: 'رویدادهای نوبت', exact: true });
  await openEvents.click();
  const dialog = page.getByRole('dialog', { name: 'رویدادهای نوبت' });
  await expect(dialog.getByText('اصلاح پذیرش آزمایشی')).toBeVisible();
  expect(eventTurns).toEqual(['old-visit']);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(openEvents).toBeFocused();
  await expect(workspace.getByText(/راننده سابقه دوم/)).toBeVisible();
  expect(historyPages).toEqual(['1', '2']);
  await expect(workspace.getByRole('button', { name: 'قبلی', exact: true })).toBeEnabled();
});
