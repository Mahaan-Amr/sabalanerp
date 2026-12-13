import { expect, test, type Page, type Locator, type TestInfo } from '@playwright/test';
import { loginAsAdmin, seedContractNavigation, setTheme, setViewportAndZoom, assertNoHorizontalOverflow, assertNoSeriousAxeViolations } from './support/design-system';

const master = ['cut-types', 'stone-materials', 'cut-widths', 'thicknesses', 'mines', 'finish-types', 'colors'];
const catalogs = ['services', 'cutting-types', 'sub-services', 'stair-standard-lengths', 'layer-types', 'stone-finishings'];
const sample = { id: 'inventory-design-fixture', code: 'DS-01', name: 'Sample', namePersian: 'نمونه انبار', description: 'شرح نمونه', isActive: true, value: 40, unit: 'cm', images: [], pricePerMeter: 1000, pricePerSquareMeter: 2000, pricePerLayer: 3000, calculationBase: 'length', calculationUnit: 'squareMeter', label: 'طول نمونه' };

async function fixtures(page: Page) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const parts = url.pathname.split('/').filter(Boolean);
    const resource = parts.at(-1)!;
    if (route.request().method() !== 'GET') return route.continue();
    if (master.includes(resource) && parts.includes('inventory')) {
      const measurement = resource === 'cut-widths' || resource === 'thicknesses'
        ? { value: String(sample.value), unit: sample.unit } : {};
      const { id, code, name, description, isActive } = sample;
      return route.fulfill({ json: { success: true, data: [
        { id, code, name, description, isActive, namePersian: `نمونه ${resource}`, ...measurement },
      ] } });
    }
    if (catalogs.includes(resource)) {
      return route.fulfill({ json: { success: true, data: [{ ...sample, namePersian: `نمونه ${resource}`, name: resource === 'layer-types' ? 'نوع لایه نمونه' : sample.name }] } });
    }
    if (catalogs.includes(parts.at(-2)!) && resource === sample.id) return route.fulfill({ json: { success: true, data: sample } });
    if (resource === 'products' || parts.at(-2) === 'products') {
      const product = { ...sample, namePersian: 'محصول نمونه', basePrice: 8500000, currency: 'IRR', isAvailable: true, stoneTypeNamePersian: 'تراورتن', mineNamePersian: 'عباس‌آباد', finishNamePersian: 'صیقلی', widthValue: 40, thicknessValue: 2, motherLengthValue: 2, preparedSalesUnit: 'count', volumetricSalesUnit: 'ton' };
      return route.fulfill({ json: { success: true, data: resource === 'products' ? [product] : product, pagination: { total: 1, pages: 1 } } });
    }
    return route.continue();
  });
}

test.beforeEach(async ({ page }) => { await loginAsAdmin(page); await fixtures(page); });

test('inventory entry points and catalog lists adapt to compact phones and both themes', async ({ page }, testInfo) => {
  for (const route of ['/dashboard/inventory', '/dashboard/inventory/master-data?section=thicknesses', '/dashboard/inventory/services', '/dashboard/sales/products', '/dashboard/inventory/duties']) {
    await page.goto(route);
    await expect(page.locator('[data-dashboard-page-heading] h1')).toBeVisible();
    if (route === '/dashboard/inventory') {
      await expect(page.getByRole('heading', { name: 'وظایف بین‌واحدی' })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'بخش‌های داده‌های پایه' })).toBeVisible();
      await expect(page.getByRole('link', { name: /عرض برش/ })).toHaveClass(/sds-shortcut-link/);
    }
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await setViewportAndZoom(page, { width: 320, height: 568 });
      await assertNoHorizontalOverflow(page);
    }
    await page.screenshot({ path: testInfo.outputPath(`${route.split('/').at(-1)?.split('?')[0]}-320-dark.png`), fullPage: true });
    for (const width of [768, 1440]) {
      await setViewportAndZoom(page, { width, height: 1000 });
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        await assertNoHorizontalOverflow(page);
      }
    }
    await page.screenshot({ path: testInfo.outputPath(`${route.split('/').at(-1)?.split('?')[0]}-1440-dark.png`), fullPage: true });
  }
});

for (const family of ['services', 'cutting-types', 'sub-services', 'stone-finishings']) {
  test(`${family} create and edit preserve the canonical fields at small sizes`, async ({ page }, info) => {
    for (const suffix of ['create', `edit/${sample.id}`]) {
      await page.goto(`/dashboard/inventory/services/${family}/${suffix}`);
      const form = page.locator('[data-inventory-master-data-kind]');
      await expect(form).toBeVisible();
      await captureInventorySurface(page, info, suffix === 'create' ? 'create' : 'edit', page.getByRole('dialog').first());
      if (family === 'stone-finishings' && suffix.startsWith('edit/')) {
        await page.getByRole('button', { name: 'حذف فرآوری سنگ' }).click();
        const confirmation = page.getByRole('dialog', { name: 'تأیید حذف فرآوری سنگ' });
        await captureInventorySurface(page, info, 'finishing-delete', confirmation);
        await page.keyboard.press('Escape');
        await expect(confirmation).toBeHidden();
      }
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        await setViewportAndZoom(page, { width: 320, height: 568 });
        await assertNoHorizontalOverflow(page);
      }
      await assertNoSeriousAxeViolations(page);
      const submit = form.getByRole('button', { name: /ایجاد|ذخیره|به‌روزرسانی/ });
      await expect(submit).toBeVisible();
      if (suffix.startsWith('edit/')) {
        const name = `ویرایش ${family}`;
        await form.getByRole('textbox', { name: /^نام فارسی/ }).fill(name);
        let saved: unknown;
        await page.route(`**/api/${family}/${sample.id}`, route => {
          if (route.request().method() !== 'PUT') return route.fallback();
          saved = route.request().postDataJSON();
          return route.fulfill({ json: { success: true, data: sample } });
        });
        await submit.click();
        await expect(page).toHaveURL(/\/dashboard\/inventory\/services$/);
        expect(saved).toMatchObject({ namePersian: name, code: sample.code });
      }
    }
  });
}

test('master-data navigation selects the requested category and a pending edit cannot be dismissed', async ({ page }) => {
  let release!: () => void;
  let submitted: unknown;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/inventory/thicknesses/*', async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    submitted = route.request().postDataJSON();
    await gate;
    await route.fulfill({ json: { success: true, data: sample } });
  });
  await page.goto('/dashboard/inventory/master-data?section=thicknesses');
  await setViewportAndZoom(page, { width: 320, height: 568 });
  await page.getByRole('button', { name: 'ویرایش', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'ویرایش ضخامت' });
  await expect(dialog).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousAxeViolations(page);
  try {
    await dialog.getByRole('button', { name: 'ذخیره تغییرات' }).click();
    await expect(dialog.getByRole('button', { name: 'در حال ذخیره…' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    await expect.poll(() => submitted).toMatchObject({
      code: sample.code, namePersian: 'نمونه thicknesses', isActive: true, value: '40', unit: 'cm',
    });
  } finally {
    release();
  }
  await expect(dialog).toBeHidden();
});

test('master-data row operations use the Sales glass dropdown presentation', async ({ page }, testInfo) => {
  await page.goto('/dashboard/inventory/master-data?section=thicknesses');
  await setViewportAndZoom(page, { width: 914, height: 751 });
  await page.getByRole('button', { name: 'سایر عملیات' }).click();
  const menu = page.getByRole('dialog', { name: 'سایر عملیات' });
  await expect(menu).toHaveAttribute('data-erp-dropdown-material', 'glass');
  await expect(menu.getByRole('button', { name: 'غیرفعال کردن' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('master-data-operations-914-dark.png') });
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(page.getByRole('button', { name: 'سایر عملیات' })).toBeFocused();
  await assertNoHorizontalOverflow(page);
});

test('catalog actions use an accessible focused menu and inline layer validation keeps the draft', async ({ page }) => {
  await page.goto('/dashboard/inventory/services');
  await setViewportAndZoom(page, { width: 320, height: 568 });
  await page.getByRole('button', { name: /^نوع لایه/ }).click();
  await page.getByRole('button', { name: 'سایر عملیات' }).click();
  await expect(page.getByRole('dialog', { name: 'سایر عملیات' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'غیرفعال کردن', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'افزودن نوع لایه' }).click();
  const dialog = page.getByRole('dialog', { name: 'افزودن نوع لایه' });
  await dialog.getByRole('textbox', { name: 'نام نوع لایه' }).fill('لایه آزمایشی');
  await dialog.getByRole('button', { name: 'ثبت', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('قیمت هر لایه را وارد کنید');
  await expect(dialog.getByRole('textbox', { name: 'نام نوع لایه' })).toHaveValue('لایه آزمایشی');
  await dialog.getByRole('textbox', { name: /قیمت هر لایه/ }).fill('2500');
  let saved: unknown;
  await page.route('**/api/layer-types', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    saved = route.request().postDataJSON();
    return route.fulfill({ json: { success: true, data: sample } });
  });
  await dialog.getByRole('button', { name: 'ثبت', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(saved).toMatchObject({ name: 'لایه آزمایشی', pricePerLayer: 2500 });
  await assertNoHorizontalOverflow(page);
});

const productStepDraft = {
  currentStep: 4,
  wizardData: {
    contractKind: 'standard', contractDate: '1405/07/15', contractNumber: '',
    customerId: '', customer: null, projectId: '', project: null, selectedProductTypeForAddition: null,
    products: [], serviceRows: [], deliveries: [], payment: { payments: [], currency: 'تومان', totalContractAmount: 0 }, discount: null, signature: null,
  },
};

test('product creation keeps all seven prerequisites while using the Sales step presentation', async ({ page }, info) => {
  await seedContractNavigation(page, productStepDraft);
  await page.goto('/dashboard/sales/contracts/create?fresh=1&returnTo=contract&step=4');
  await page.getByRole('button', { name: 'ایجاد محصول جدید', exact: true }).click();
  await expect(page).toHaveURL(/products\/create\?returnTo=contract&step=4/);
  const progress = page.getByRole('navigation', { name: 'مراحل ایجاد محصول' });
  await expect(progress).toBeVisible();
  for (let index = 0; index < master.length; index++) {
    await setViewportAndZoom(page, { width: 320, height: 568 });
    await expect(progress).toContainText(`مرحلهٔ ${(index + 1).toLocaleString('fa-IR')} از ۷`);
    await page.getByRole('button', { name: new RegExp(`نمونه ${master[index]}`) }).click();
    await assertNoHorizontalOverflow(page);
    if (master[index] === 'cut-widths' || master[index] === 'thicknesses') {
      await expect(page.getByRole('button', { name: new RegExp(`نمونه ${master[index]}`) })).toContainText('۴۰ سانتی‌متر');
    }
    await captureInventorySurface(page, info, `product-step-${index + 1}`, progress);
    if (index < 6) await page.getByRole('button', { name: 'مرحله بعد', exact: true }).click();
  }
  await expect(page.getByRole('button', { name: 'ایجاد محصول', exact: true })).toBeVisible();
  await setTheme(page, 'dark');
  await assertNoSeriousAxeViolations(page);
  await setViewportAndZoom(page, { width: 1440, height: 1000 });
  await expect(progress.locator('[aria-current="step"]')).toHaveCount(1);
  await assertNoHorizontalOverflow(page);
  await page.route('**/api/products', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({ json: { success: true, data: { id: 'inventory-contract-product' } } });
  });
  await page.getByRole('button', { name: 'ایجاد محصول', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'حداقل یک قرارداد باید انتخاب شود' })).toBeVisible();
  await page.getByRole('checkbox', { name: /^طولی/ }).check();
  await page.getByRole('button', { name: 'ایجاد محصول', exact: true }).click();
  await expect(page).toHaveURL(/contracts\/create\?returnTo=contract&step=4/);
  await expect(page.getByRole('tablist', { name: 'نوع محصول' })).toBeVisible();
});

test('shared product detail and editing retain rial prices and sales units on compact phones', async ({ page }) => {
  await page.goto(`/dashboard/sales/products/${sample.id}`);
  await expect(page.getByRole('heading', { name: 'محصول نمونه', exact: true })).toBeVisible();
  await expect(page.getByText('۸٬۵۰۰٬۰۰۰ ریال', { exact: true })).toBeVisible();
  await setViewportAndZoom(page, { width: 320, height: 568 });
  await page.getByRole('button', { name: 'ویرایش', exact: true }).click();
  await expect(page.getByText('قیمت پایه (ریال)', { exact: true })).toBeVisible();
  await expect(page.getByText('واحد فروش محصول آماده', { exact: true })).toBeVisible();
  for (const theme of ['light', 'dark'] as const) { await setTheme(page, theme); await assertNoHorizontalOverflow(page); }
  await assertNoSeriousAxeViolations(page);
});

test('read-only categories preserve the deep link, Persian identity and code search', async ({ page }) => {
  const keys = ['CUT_TYPES', 'STONE_MATERIALS', 'CUT_WIDTHS', 'THICKNESSES', 'MINES', 'FINISH_TYPES', 'COLORS'];
  await page.route('**/api/dashboard/action-availability?workspace=inventory', route => route.fulfill({
    json: { success: true, data: Object.fromEntries(keys.map(key => [`VIEW_${key}`, { enabled: true }])) },
  }));
  await page.goto('/dashboard/inventory/master-data?section=colors');
  const sections = page.getByRole('group', { name: 'گزینه‌ها' });
  for (const [index, section] of master.entries()) {
    await sections.getByRole('button').nth(index).click();
    await expect(page).toHaveURL(new RegExp(`section=${section}$`));
    await expect(page.getByText(`نمونه ${section}`, { exact: true }).last()).toBeVisible();
  }
  const search = page.getByPlaceholder(/جستجو بر اساس کد/);
  await search.fill('نام ناموجود');
  await expect(page.getByText('موردی مطابق جستجو پیدا نشد')).toBeVisible();
  await search.fill(sample.code);
  await expect(page.getByText('نمونه colors', { exact: true }).last()).toBeVisible();
  await expect(page.getByRole('button', { name: /ایجاد مورد جدید|ویرایش|سایر عملیات/ })).toHaveCount(0);
});

test('stair length search, edit sheet and unit selector keep the displayed measure', async ({ page }) => {
  await page.goto('/dashboard/inventory/services');
  await page.getByRole('button', { name: /^طول پله/ }).click();
  const search = page.getByPlaceholder(/جستجو در طول استاندارد/);
  await search.fill('نام ناموجود');
  await expect(page.getByText('موردی یافت نشد')).toBeVisible();
  await search.fill('۴۰');
  await page.getByRole('button', { name: 'ویرایش', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'ویرایش طول استاندارد پله' });
  await expect(dialog.getByRole('spinbutton')).toHaveValue('40');
  await dialog.getByRole('combobox', { name: 'واحد', exact: true }).click();
  await expect(page.getByRole('listbox')).toHaveAttribute('data-erp-dropdown-material', 'glass');
  await page.getByRole('option', { name: 'متر', exact: true }).click();
  let payload: unknown;
  await page.route('**/api/stair-standard-lengths/*', route => {
    payload = route.request().postDataJSON();
    return route.fulfill({ json: { success: true, data: sample } });
  });
  await dialog.getByRole('button', { name: 'ذخیره تغییرات' }).click();
  await expect(dialog).toBeHidden();
  expect(payload).toMatchObject({ value: 40, unit: 'm' });
});

test('minimum sheets preserve the unrestricted value for tools and finishing', async ({ page }) => {
  await page.route('**/api/sub-services/minimum-access', route => route.fulfill({ json: { success: true, data: { canEdit: true } } }));
  await page.goto('/dashboard/inventory/services');
  for (const [family, tab, value] of [['sub-services', 'ابزارها', '0'], ['stone-finishings', 'فرآوری سنگ', '']] as const) {
    await page.getByRole('button', { name: new RegExp(`^${tab}`) }).click();
    await page.getByRole('button', { name: 'سایر عملیات' }).click();
    await page.getByRole('button', { name: 'تغییر حداقل مقدار' }).click();
    const sheet = page.getByRole('dialog', { name: /^حداقل مقدار/ });
    await sheet.getByRole('spinbutton').fill(value);
    let submitted: unknown;
    await page.route(`**/api/${family}/*/minimum`, route => {
      submitted = route.request().postDataJSON();
      return route.fulfill({ json: { success: true, data: sample } });
    });
    await sheet.getByRole('button', { name: 'ذخیره حداقل مقدار' }).click();
    await expect(sheet).toBeHidden();
    expect(submitted).toEqual({ minimumQuantity: value });
  }
});

test('direct inventory duty shows permitted evidence and actions', async ({ page }, info) => {
  await page.route('**/api/duties/workspaces/inventory/duties/fixture', route => route.fulfill({ json: {
    success: true, data: { id: 'fixture', workspace: 'inventory', status: 'OPEN', sourceActionCode: 'REVIEW',
      sourceVersion: 1, access: 'ASSIGNEE', canReassign: true, fields: { title: 'بررسی انبار' }, evidence: [{ kind: 'DOCUMENT' }],
      allowedActionCodes: ['APPROVE'], history: [], accessProvenance: [], dueAtDisplay: '—' },
  } }));
  await page.route('**/api/duties/workspaces/inventory/duties/fixture/eligible-assignees', route => route.fulfill({ json: {
    success: true, data: [{ id: 'alternate', displayName: 'مسئول نمونه', username: 'sample', role: 'EMPLOYEE' }],
  } }));
  await page.goto('/dashboard/inventory/duties/fixture');
  await captureInventorySurface(page, info, 'duty-detail', page.getByRole('heading', { name: 'بررسی انبار' }));
  await expect(page.getByText('سند مجاز', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'تأیید', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'رد', exact: true })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'مسئول جدید' }).click();
  await page.getByRole('option', { name: /مسئول نمونه/ }).click();
  await page.getByRole('textbox', { name: 'دلیل واگذاری' }).fill('دلیل نمونه برای واگذاری');
  await page.getByRole('button', { name: 'واگذاری مجدد', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'تأیید انتقال مسئولیت' });
  await captureInventorySurface(page, info, 'duty-reassignment', confirmation);
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeHidden();
});

test('inventory drawer, product handoff and Sales reference use the shared shell', async ({ page }, info) => {
  for (const width of [390, 1280]) {
    await setViewportAndZoom(page, { width, height: 844 });
    for (const theme of ['light', 'dark'] as const) {
      for (const workspace of ['sales', 'inventory']) {
        await page.goto(`/dashboard/${workspace}`);
        await setTheme(page, theme);
        await expect(page.locator('.sds-landing .sds-shortcut-group').first()).toBeVisible();
        await assertNoHorizontalOverflow(page);
        await page.screenshot({ path: info.outputPath(`${workspace}-${width}-${theme}.png`) });
      }
    }
    if (width === 390) {
      const trigger = page.getByRole('button', { name: 'بازکردن منوی اصلی' });
      await trigger.click();
      const drawer = page.locator('[data-dashboard-sidebar][data-drawer-open]');
      await expect(drawer).toBeVisible();
      const link = drawer.getByRole('link', { name: 'محصولات', exact: true });
      await expect(link).toHaveAttribute('href', '/dashboard/sales/products');
      await link.click();
      await expect(page).toHaveURL(/\/dashboard\/sales\/products$/);
    }
  }
});

test('master-data rejects a failed save in place and explains deactivation', async ({ page }) => {
  await page.route('**/api/inventory/colors/*', route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    return route.fulfill({ status: 422, json: { success: false, error: 'کد تکراری است' } });
  });
  await page.goto('/dashboard/inventory/master-data?section=colors');
  await page.getByRole('button', { name: 'ویرایش', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: /ویرایش رنگ/ });
  await sheet.getByRole('textbox', { name: 'نام فارسی', exact: true }).fill('رنگ آزمایشی');
  await sheet.getByRole('button', { name: 'ذخیره تغییرات' }).click();
  await expect(sheet.getByRole('alert')).toContainText('کد تکراری است');
  await expect(sheet.getByRole('textbox', { name: 'نام فارسی', exact: true })).toHaveValue('رنگ آزمایشی');
  await sheet.getByRole('button', { name: 'انصراف' }).click();
  await page.getByRole('button', { name: 'سایر عملیات' }).click();
  await page.getByRole('button', { name: 'حذف', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'غیرفعال‌سازی داده پایه' });
  await expect(confirmation).toContainText('سوابق مرتبط حفظ خواهند شد');
  await confirmation.getByRole('button', { name: 'انصراف' }).click();
});

test('missing catalog permissions keep unavailable destinations visible without a link', async ({ page }) => {
  await page.route('**/api/dashboard/action-availability?workspace=inventory', route => route.fulfill({ json: { success: true, data: {} } }));
  await page.goto('/dashboard/inventory');
  const landing = page.locator('.sds-landing');
  await expect(landing.getByText('دسترسی داده‌های پایه ندارید')).toBeVisible();
  await expect(landing.getByText('به‌زودی')).toHaveCount(2);
  await expect(landing.getByRole('link', { name: /خدمات|داده‌های پایه/ })).toHaveCount(0);
  await landing.getByRole('link', { name: 'محصولات', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'کاتالوگ محصولات', exact: true })).toBeVisible();
});

test('shared product detail respects a view-only catalog profile', async ({ page }) => {
  const response = await page.request.get('/api/dashboard/profile');
  await expect(response).toBeOK();
  const profile = await response.json();
  profile.data.permissions.features = profile.data.permissions.features.filter((permission: { feature: string }) => permission.feature !== 'sales_products_edit');
  await page.route('**/api/dashboard/profile', route => route.fulfill({ json: profile }));
  await page.goto(`/dashboard/sales/products/${sample.id}`);
  await expect(page.getByRole('heading', { name: 'محصول نمونه', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'ویرایش', exact: true })).toHaveCount(0);
});

for (const catalog of ['products', 'services'] as const) {
  test(`${catalog} Excel import keeps the file on preview error and applies the returned plan once`, async ({ page }) => {
    const endpoint = catalog === 'products' ? '/api/products' : '/api/catalog-excel/services';
    const template = await page.request.get(`${endpoint}/template`);
    await expect(template).toBeOK();
    const file = await template.body();
    expect(file.subarray(0, 2).toString()).toBe('PK');
    const plan = {
      importId: 'inventory-preview-fixture', canApply: true,
      summary: { totalRows: 1, creates: 1, updates: 0, removals: 0, errors: 0, warnings: 0 },
      creates: [{ key: 'preview-1', rowNumber: 2, label: 'قلم نمونه اکسل' }], updates: [], removals: [], errors: [], warnings: [],
    };
    let previews = 0;
    await page.route(`**${endpoint}/import/preview`, route => {
      previews++;
      expect(route.request().postDataBuffer()?.includes(file)).toBe(true);
      return route.fulfill(previews === 1 ? { status: 422, json: { success: false, error: 'خطای پیش‌نمایش' } } : { json: { success: true, data: plan } });
    });
    let applied = 0;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**${endpoint}/import/apply`, async route => {
      expect(route.request().postDataJSON()).toEqual({ importId: plan.importId });
      applied++;
      await pending;
      await route.fulfill({ json: { success: true, data: plan } });
    });
    await page.goto(catalog === 'services' ? '/dashboard/inventory/services' : '/dashboard/sales/products');
    if (catalog === 'products') await page.getByRole('button', { name: 'اقدامات بیشتر' }).click();
    await page.getByRole('button', { name: catalog === 'products' ? 'وارد/صادر کردن' : 'اکسل', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /ورود و خروج/ });
    await dialog.locator('input[type=file]').setInputFiles({ name: 'catalog.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: file });
    const preview = dialog.getByRole('button', { name: 'بررسی و پیش‌نمایش' });
    await preview.click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await preview.click();
    await expect(dialog.getByText('قلم نمونه اکسل')).toBeVisible();
    await dialog.getByRole('button', { name: 'تأیید و اعمال تغییرات' }).click();
    await expect(dialog.getByRole('button', { name: 'در حال اعمال...' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    release();
    await expect(dialog).toBeHidden();
    expect(applied).toBe(1);
  });
}

async function captureInventorySurface(page: Page, info: TestInfo, name: string, surface: Locator, scrollToSurface = false) {
  for (const width of [390, 1280]) {
    await setViewportAndZoom(page, { width, height: 844 });
    for (const theme of ['light', 'dark'] as const) {
      await expect(surface).toBeVisible();
      await setTheme(page, theme);
      if (scrollToSurface) await surface.scrollIntoViewIfNeeded();
      await assertNoHorizontalOverflow(page);
      const bounds = await surface.boundingBox();
      expect(bounds?.x).toBeGreaterThanOrEqual(-1);
      expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(width + 1);
      await page.screenshot({ path: info.outputPath(`${name}-${width}-${theme}.png`), animations: 'disabled' });
    }
  }
}

test('visual matrix for master-data and service catalogs and their overlays', async ({ page }, info) => {
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const dialog = (name: RegExp) => page.getByRole('dialog', { name });
  const capture = (name: string, surface: Locator) => captureInventorySurface(page, info, name, surface);
  const close = async (surface: Locator) => {
    await page.keyboard.press('Escape');
    await expect(surface).toBeHidden();
  };
  await page.route('**/api/sub-services/minimum-access', route => route.fulfill({ json: { success: true, data: { canEdit: true } } }));
  for (const section of master) {
    await page.goto(`/dashboard/inventory/master-data?section=${section}`);
    await capture(section, button('ویرایش').first());
    if (section === 'cut-widths' || section === 'thicknesses') {
      await expect(page.getByText('۴۰ سانتی‌متر', { exact: true }).filter({ visible: true })).toBeVisible();
    }
  }
  await page.goto('/dashboard/inventory/master-data?section=cut-widths');
  await button(/ایجاد مورد جدید/).click();
  const masterCreate = dialog(/افزودن عرض برش/);
  await capture('master-create', masterCreate);
  await masterCreate.getByRole('combobox', { name: 'واحد', exact: true }).click();
  const units = page.getByRole('listbox');
  await expect(units.getByRole('option', { name: 'سانتی‌متر', exact: true })).toBeVisible();
  await capture('master-units-menu', units);
  await page.keyboard.press('Escape');
  await expect(units).toBeHidden();
  await close(masterCreate);
  await button('ویرایش').click();
  await capture('master-edit', dialog(/ویرایش/));
  await close(dialog(/ویرایش/));
  await button('سایر عملیات').click();
  await button('حذف').click();
  await capture('master-deactivate', dialog(/غیرفعال‌سازی/));
  await close(dialog(/غیرفعال‌سازی/));

  await page.goto('/dashboard/inventory/services');
  const sections = ['خدمات', 'انواع ابزار', 'ابزارها', 'طول پله', 'نوع لایه', 'فرآوری سنگ'];
  for (const [index, section] of sections.entries()) {
    await button(new RegExp(`^${section}`)).click();
    await capture(`service-${catalogs[index]}`, button('ویرایش').first());
    if (section === 'ابزارها' || section === 'فرآوری سنگ') {
      await button('سایر عملیات').click();
      await button('تغییر حداقل مقدار').click();
      await capture(`minimum-${catalogs[index]}`, dialog(/حداقل مقدار/));
      await close(dialog(/حداقل مقدار/));
    }
    if (section === 'طول پله' || section === 'نوع لایه') {
      await button(/^افزودن/).click();
      await capture(`create-${catalogs[index]}`, dialog(/افزودن/));
      await close(dialog(/افزودن/));
      await button('ویرایش').click();
      await capture(`edit-${catalogs[index]}`, dialog(/ویرایش/));
      await close(dialog(/ویرایش/));
    }
  }
  await button('سایر عملیات').click();
  await button('حذف').click();
  await capture('service-delete', dialog(/تأیید حذف/));
  await close(dialog(/تأیید حذف/));
  await button('اکسل').click();
  await capture('service-excel', dialog(/ورود و خروج/));
});

test('visual matrix for Sales product and inventory duty routes and overlays', async ({ page }, info) => {
  const capture = (name: string, surface: Locator) => captureInventorySurface(page, info, name, surface);
  const heading = page.locator('[data-dashboard-page-heading] h1');
  for (const [name, path] of [['duty-queue', 'inventory/duties'], ['products', 'sales/products'], ['product-wizard', 'sales/products/create'], ['product-detail', `sales/products/${sample.id}`]]) {
    await page.goto(`/dashboard/${path}`);
    await capture(name, heading);
  }
  await page.getByRole('button', { name: 'ویرایش', exact: true }).click();
  await captureInventorySurface(page, info, 'product-edit', page.getByText('قیمت پایه (ریال)', { exact: true }), true);
  await page.goto('/dashboard/sales/products');
  await page.getByRole('button', { name: 'اقدامات بیشتر' }).click();
  await page.getByRole('button', { name: 'وارد/صادر کردن' }).click();
  const excel = page.getByRole('dialog', { name: /ورود و خروج/ });
  await capture('product-excel', excel);
  await page.keyboard.press('Escape');
  await expect(excel).toBeHidden();
  await page.getByRole('button', { name: 'سایر عملیات' }).click();
  await page.getByRole('button', { name: 'حذف', exact: true }).click();
  await capture('product-delete', page.getByRole('dialog', { name: 'تأیید حذف محصول' }));
});

test('visual matrix for the Sales list, detail and contract product stage references', async ({ page }, info) => {
  const person = { id: 'reference-person', firstName: 'کاربر', lastName: 'نمونه', username: 'sample' };
  const contract = {
    id: 'inventory-sales-reference', contractNumber: '100001', title: 'Sample',
    titlePersian: 'قرارداد نمونه', status: 'DRAFT', currency: 'IRR', totalAmount: 25000000,
    createdAt: '2026-12-01', updatedAt: '2026-12-01',
    customer: person, createdByUser: person, responsibleSeller: person, responsibleSellerSource: 'MIGRATED_CREATOR',
    department: { id: 'sales', name: 'Sales', namePersian: 'فروش' },
    contractData: { products: [] },
  };
  await page.route('**/api/sales/contracts?*', route => route.fulfill({ json: {
    success: true, data: [contract], pagination: { page: 1, pages: 1, total: 1 },
  } }));
  await page.route(`**/api/sales/contracts/${contract.id}`, route => route.fulfill({ json: { success: true, data: contract } }));
  await page.goto('/dashboard/sales/contracts');
  await captureInventorySurface(page, info, 'sales-contracts', page.getByText('قرارداد نمونه', { exact: true }).filter({ visible: true }).first());
  await page.goto(`/dashboard/sales/contracts/${contract.id}`);
  await captureInventorySurface(page, info, 'sales-contract-detail', page.getByText('قرارداد نمونه', { exact: true }).filter({ visible: true }).first());
  await seedContractNavigation(page, productStepDraft);
  await page.goto('/dashboard/sales/contracts/create?fresh=1&returnTo=contract&step=4');
  await captureInventorySurface(page, info, 'sales-contract-product-stage', page.getByRole('tablist', { name: 'نوع محصول' }));
});

test('product status success stays readable in all layouts and the catalog export is valid XLSX', async ({ page }, info) => {
  const exportResponse = await page.request.get('/api/products/export');
  await expect(exportResponse).toBeOK();
  expect((await exportResponse.body()).subarray(0, 2).toString()).toBe('PK');

  let updates = 0;
  await page.route(`**/api/products/${sample.id}`, route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    expect(route.request().postDataJSON()).toEqual({ isActive: false });
    updates++;
    return route.fulfill({ json: { success: true, data: { ...sample, isActive: false } } });
  });
  await page.goto('/dashboard/sales/products');
  for (const width of [390, 1280]) {
    await setViewportAndZoom(page, { width, height: 844 });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.getByRole('button', { name: 'سایر عملیات' }).click();
      await page.getByRole('button', { name: 'غیرفعال کردن' }).click();
      const confirmation = page.getByRole('dialog', { name: 'عملیات موفق' });
      await expect(confirmation).toContainText('با موفقیت تغییر کرد');
      await assertNoHorizontalOverflow(page);
      await page.screenshot({ path: info.outputPath(`product-success-${width}-${theme}.png`), animations: 'disabled' });
      await confirmation.getByRole('button', { name: 'باشه' }).click();
      await expect(confirmation).toBeHidden();
    }
  }
  expect(updates).toBe(4);
});

test('Sales and inventory share the drawer and account menu in both themes', async ({ page }, info) => {
  for (const workspace of ['sales', 'inventory']) {
    await page.goto(`/dashboard/${workspace}`);
    const drawer = page.locator('[data-dashboard-sidebar]');
    const account = page.getByRole('menu', { name: 'حساب کاربری' });
    for (const width of [390, 1280]) {
      await setViewportAndZoom(page, { width, height: 844 });
      for (const theme of ['light', 'dark'] as const) {
        const mobile = width === 390;
        if (mobile) await page.getByRole('button', { name: 'بازکردن منوی اصلی' }).click();
        await setTheme(page, theme);
        await expect(drawer).toBeInViewport();
        await page.screenshot({ path: info.outputPath(`${workspace}-drawer-${width}-${theme}.png`), animations: 'disabled' });
        await page.getByRole('button', { name: 'حساب کاربری', exact: true }).click();
        await expect(account).toHaveAttribute('data-erp-dropdown-material', 'glass');
        await expect(account).toBeInViewport({ ratio: 1 });
        await assertNoHorizontalOverflow(page);
        await page.screenshot({ path: info.outputPath(`${workspace}-account-${width}-${theme}.png`), animations: 'disabled' });
        await page.keyboard.press('Escape');
        await expect(account).toBeHidden();
        if (mobile) await page.getByRole('button', { name: 'بستن منوی اصلی' }).click();
      }
    }
  }
});

test('Sales and inventory row menus fit and return focus at each size and theme', async ({ page }, info) => {
  for (const [name, path] of [
    ['sales', '/dashboard/sales/products'],
    ['master', '/dashboard/inventory/master-data?section=cut-widths'],
    ['services', '/dashboard/inventory/services'],
  ]) {
    await page.goto(path);
    for (const width of [390, 1280]) {
      await setViewportAndZoom(page, { width, height: 844 });
      for (const theme of ['light', 'dark'] as const) {
        const trigger = page.getByRole('button', { name: 'سایر عملیات', exact: true });
        await expect(trigger).toBeVisible();
        await setTheme(page, theme);
        await trigger.click();
        const menu = page.getByRole('dialog', { name: 'سایر عملیات' });
        await expect(menu).toHaveAttribute('data-erp-dropdown-material', 'glass');
        await expect(menu).toBeInViewport({ ratio: 1 });
        await page.screenshot({ path: info.outputPath(`${name}-row-menu-${width}-${theme}.png`), animations: 'disabled' });
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        await expect(trigger).toBeFocused();
      }
    }
  }
});
