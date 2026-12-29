import { expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, loginAsAdmin, setTheme, setViewportAndZoom } from './support/design-system';

test('Logistics records multiple project products with direct and line-based quantities at 390px', async ({ page }, testInfo) => {
  const visit = {
    id: 'return-506', driverSource: 'PERSONAL_PICKUP', status: 'WAITING_AT_GATE', projectReturnStatus: 'AWAITING_RECEIPT',
    driverName: 'راننده آزمون', vehicleType: 'سواری', plate: '12 ب 345 ایران 67', admittedAt: '2026-11-25T08:00:00.000Z',
  };
  const linearCalculation = { rows: [{ length: '1.2', pieceCount: '2' }, { length: '0.7', pieceCount: '2' }], pieceCount: '4' };
  const projects = [{ projectId: 'project-506', projectName: 'پروژه سپید' }, { projectId: 'project-507', projectName: 'پروژه دوم' }];
  const direct = { productId: 'product-506', configurationKey: 'a'.repeat(64), unit: 'squareMeter', healthyQuantity: '35', damagedQuantity: '5' };
  const linear = { productId: 'product-507', configurationKey: 'b'.repeat(64), unit: 'meter', healthyQuantity: '13.5', damagedCalculation: linearCalculation, effectiveWidthMeters: '0.4' };
  const receipt = {
    operationStatus: 'ACTIVE', canManage: true, operational: { canEdit: true, canRequestRework: true }, versions: [], operations: [],
    id: 'case-506', customerId: 'customer-506', customerName: 'مشتری آزمون', createdAt: visit.admittedAt,
    visit: { ...visit, projectReturnStatus: 'RECEIVED' },
    version: {
      id: 'version-506', number: 1, submittedAt: visit.admittedAt,
      projects,
      items: [
        { ...direct, id: 'item-506', productName: 'سنگ گرانیت سپید', productCode: 'RETURN-506', healthyAreaSquareMeters: '35', damagedAreaSquareMeters: '5' },
        { ...linear, id: 'item-507', productName: 'سنگ طولی', productCode: 'LINEAR-507', damagedQuantity: '3.8', healthyAreaSquareMeters: '5.4', damagedAreaSquareMeters: '1.52',
          productDetails: { tools: [], finishings: [], motherWidthMeters: null, requestedWidthMeters: '0.3' } },
      ],
    },
  };
  const reviewReturnModal = async (name: string, label?: string) => {
    if (label) await page.getByRole('button', { name: label, exact: true }).click();
    const modal = page.getByRole('dialog', { name, exact: true });
    await expect(modal).toHaveAttribute('data-erp-sheet-appearance', 'form');
    for (const width of [1440, 390]) {
      await setViewportAndZoom(page, { width, height: 844 });
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        await assertNoHorizontalOverflow(page);
        await modal.screenshot({ path: testInfo.outputPath(`${name}-${width}-${theme}.png`) });
      }
    }
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
  };
  let persisted = false;
  await page.route(/\/api\/logistics\/project-return-visits(?:[/?]|$)/, route => route.fulfill({
    json: { success: true, data: persisted ? [] : [visit], capabilities: { canCancel: true } },
  }));
  await page.route(/\/api\/logistics\/stone-returns(?:[/?]|$)/, route => route.fulfill({
    json: { success: true, data: { items: [], nextCursor: null, canRecord: true } },
  }));
  await page.route(/\/api\/logistics\/project-returns(?:[/?]|$)/, async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'POST') {
      expect(req.postDataJSON()).toEqual({
        visitId: visit.id, customerId: receipt.customerId, projectIds: ['project-506', 'project-507'],
        items: [direct, linear],
      });
      persisted = true;
      return route.fulfill({ status: 201, json: { success: true, data: receipt } });
    }
    if (url.pathname.endsWith('/customers')) return route.fulfill({
      json: { success: true, data: [{ id: receipt.customerId, label: receipt.customerName }, { id: 'alternate-customer', label: 'مشتری دیگر' }] },
    });
    if (url.pathname.endsWith('/projects')) return route.fulfill({
      json: { success: true, data: projects.map(({ projectId, projectName }) => ({ id: projectId, label: projectName })) },
    });
    if (url.pathname.endsWith('/products')) {
      expect(url.searchParams.get('customerId')).toBe(receipt.customerId);
      expect(url.searchParams.getAll('projectId')).toEqual(['project-506', 'project-507']);
      const entries = receipt.version.items.map(({ productId, productName, productCode, unit, configurationKey }) => ({ productId, productName, productCode, unit, configurationKey }));
      return route.fulfill({ json: { success: true,
        data: entries.filter(item => {
          const search = url.searchParams.get('search') || '';
          return item.productName.includes(search) || item.productCode.includes(search);
        }),
      } });
    }
    if (url.pathname.endsWith('/case-506')) {
      expect(persisted).toBe(true);
      return route.fulfill({ json: { success: true, data: receipt } });
    }
    return route.fulfill({ json: { success: true, data: { items: persisted ? [receipt] : [], nextCursor: null } } });
  });

  await loginAsAdmin(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard/logistics/returns');
  await page.getByRole('link', { name: 'ثبت دریافت', exact: true }).click();
  await expect(page.getByRole('combobox', { name: /مرحلهٔ ۱ از ۳، مشتری و پروژه/ })).toBeVisible();
  await expect(page.getByRole('combobox', { name: /راننده و خودرو/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'مرحله قبل', exact: true })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'انتخاب مشتری', exact: true }).click();
  await page.getByRole('option', { name: 'مشتری آزمون', exact: true }).click();
  await page.getByRole('combobox', { name: 'انتخاب پروژه', exact: true }).click();
  await page.getByRole('option', { name: 'پروژه سپید', exact: true }).click();
  await page.getByRole('combobox', { name: 'انتخاب پروژه', exact: true }).click();
  await page.getByRole('option', { name: 'پروژه دوم', exact: true }).click();
  await page.getByRole('button', { name: 'مرحله بعد', exact: true }).click();
  await page.getByRole('combobox', { name: 'جست‌وجوی محصول پروژه', exact: true }).click();
  await page.getByRole('textbox', { name: 'جستجوی گزینه‌ها', exact: true }).fill('سپید');
  await page.getByRole('option', { name: /سنگ گرانیت سپید/ }).click();
  const area = page.getByRole('group', { name: 'مقدار سالم سنگ گرانیت سپید' });
  await area.getByRole('button', { name: 'خط راس', exact: true }).click();
  await page.getByRole('textbox', { name: 'عرض مادر (متر)' }).fill('۰٫۴');
  await area.getByRole('textbox', { name: 'طول قطعه (متر) · ردیف 1' }).fill('۱٫۲');
  await area.getByRole('textbox', { name: 'تعداد · ردیف 1' }).fill('۵');
  await expect(area.getByText('۲٫۴ مترمربع', { exact: true })).toBeVisible();
  await area.getByRole('button', { name: 'مقدار مستقیم', exact: true }).click();
  await page.getByRole('textbox', { name: /مقدار سالم/ }).fill('۳۵');
  await expect(page.getByRole('textbox', { name: /مقدار آسیب‌دیده/ })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'آسیب‌دیده دارد' }).check();
  await page.getByRole('textbox', { name: /مقدار آسیب‌دیده/ }).fill('۵');
  await page.getByRole('combobox', { name: 'جست‌وجوی محصول پروژه', exact: true }).click();
  await page.getByRole('textbox', { name: 'جستجوی گزینه‌ها', exact: true }).fill('طولی');
  await page.getByRole('option', { name: /سنگ طولی/ }).click();
  const width = page.getByRole('textbox', { name: 'عرض مادر (متر)', exact: true });
  const healthy = page.getByRole('group', { name: 'مقدار سالم سنگ طولی' });
  await healthy.getByRole('textbox', { name: /مقدار سالم/ }).fill('۱۳٫۵');
  await width.fill('۰٫۴');
  await expect(healthy.getByText('۵٫۴ مترمربع', { exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: 'آسیب‌دیده دارد' }).last().check();
  const length = page.getByRole('group', { name: 'مقدار آسیب‌دیده سنگ طولی' });
  await length.getByRole('button', { name: 'خط راس', exact: true }).click();
  await length.getByRole('textbox', { name: 'طول قطعه (متر) · ردیف 1' }).fill('۱٫۲');
  await length.getByRole('textbox', { name: 'تعداد · ردیف 1' }).fill('۲');
  await length.getByRole('button', { name: 'افزودن ردیف خط رأس' }).click();
  await length.getByRole('textbox', { name: 'طول قطعه (متر) · ردیف 2' }).fill('۰٫۷');
  await length.getByRole('textbox', { name: 'تعداد · ردیف 2' }).fill('۲');
  await expect(length.getByRole('textbox', { name: /اضافه|کسر/ })).toHaveCount(0);
  await expect(length.getByText('۱٫۵۲ مترمربع', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'مرحله قبل', exact: true }).click();
  await reviewReturnModal('حذف پروژه', 'حذف پروژه سپید');
  await page.getByRole('combobox', { name: 'انتخاب مشتری', exact: true }).click();
  await page.getByRole('option', { name: 'مشتری دیگر', exact: true }).click();
  await reviewReturnModal('تغییر مشتری');
  await page.getByRole('button', { name: 'مرحله بعد', exact: true }).click();
  await page.getByRole('button', { name: 'مرحله بعد', exact: true }).click();
  await expect(page.getByText('پروژه سپید، پروژه دوم', { exact: true })).toBeVisible();
  await expect(page.getByText(/^۳٫۸.*متر طول/)).toBeVisible();
  await expect(page.getByText('۵٫۴ مترمربع', { exact: true })).toBeVisible();
  await expect(page.getByText('۱٫۵۲ مترمربع', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'ثبت نهایی دریافت', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard\/logistics\/returns\/project\/case-506$/);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'رسید مرجوعی پروژه' })).toBeVisible();
  await expect(page.getByText('سنگ گرانیت سپید', { exact: true })).toBeVisible();
  await expect(page.getByText('۳۵ مترمربع', { exact: true })).toBeVisible();
  await expect(page.getByText('۵ مترمربع', { exact: true })).toBeVisible();
  await expect(page.getByText(/^۳٫۸.*متر طول/)).toBeVisible();
  await expect(page.getByText('۵٫۴ مترمربع', { exact: true })).toBeVisible();
  await expect(page.getByText('۱٫۵۲ مترمربع', { exact: true })).toBeVisible();
  await reviewReturnModal('لغو پروندهٔ مرجوعی', 'لغو پرونده');
  await reviewReturnModal('درخواست بررسی حسابداری', 'درخواست بررسی حسابداری');
  await page.route('**/api/accounting/project-returns/case-506', route => route.fulfill({
    json: { success: true, data: {
      receipt, allocationStatus: 'RECEIVED', correctionBlocks: [], draft: null, prior: null, canAllocate: false,
      postingBlock: { code: 'ALLOCATION_INCOMPLETE', message: 'تخصیص ناقص است.' },
      items: receipt.version.items.map(item => ({ ...item, candidates: [], rows: [], agreedUnitRateRials: null,
        allocatedQuantity: '0', unallocatedQuantity: item.healthyQuantity, hasUnlinkedOriginals: false })),
    } },
  }));
  await page.goto('/dashboard/accounting/returns/project/case-506');
  await expect(page.getByRole('heading', { name: 'رسیدگی مرجوعی پروژه' })).toBeVisible();
  await expect(page.getByText('۵٫۴ مترمربع', { exact: true })).toBeVisible();
  await expect(page.getByText('۱٫۵۲ مترمربع', { exact: true })).toBeVisible();
  const damagedRows = page.getByRole('table', { name: 'خط رأس آسیب‌دیده' }).getByRole('row');
  await expect(damagedRows).toHaveCount(3);
  await expect(damagedRows.nth(1).getByRole('cell')).toHaveText(['۱٫۲', '۰٫۴', '۰٫۳', '۲', '۰٫۹۶']);
  await expect(damagedRows.nth(2).getByRole('cell')).toHaveText(['۰٫۷', '۰٫۴', '۰٫۳', '۲', '۰٫۵۶']);
  await expect(page.getByRole('table', { name: 'خط رأس سالم' })).toHaveCount(0);
  expect(await page.locator('section.sds-workspace[aria-labelledby]').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});
