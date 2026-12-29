import { expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousAxeViolations, loginAsAdmin, setTheme, setViewportAndZoom } from './support/design-system';

test('contract creation keeps date, customer selection and return navigation intact with readable RTL', async ({ page }, info) => {
  await loginAsAdmin(page);
  const customer = {
    id: 'qa-contract-polish-customer',
    firstName: 'مشتری',
    lastName: 'آزمایشی',
    customerType: 'Individual',
    status: 'Active',
    isBlacklisted: false,
    isLocked: false,
  };
  await page.route('**/api/crm/customer-options?**', route => {
    const params = new URL(route.request().url()).searchParams;
    const id = params.get('id');
    const search = params.get('search');
    const matches = (!id || id === customer.id)
      && (!search || `${customer.firstName} ${customer.lastName}`.includes(search));
    return route.fulfill({ json: { success: true, data: matches ? [{ ...customer, phone: null }] : [] } });
  });
  const projectAddresses = [{ id: 'qa-contract-polish-project', projectName: 'پروژه آزمایشی', address: 'تهران', isActive: true }];
  await page.route(`**/api/crm/customers/${customer.id}/project-addresses`, route => {
    const { projectName, address } = route.request().postDataJSON();
    expect(projectName).toBe('پروژه جدید آزمون');
    expect(address).toBe('نشانی آزمون تهران');
    const project = { id: 'qa-contract-polish-new-project', projectName, address, isActive: true };
    projectAddresses.push(project);
    return route.fulfill({ json: { success: true, data: project } });
  });
  await page.route(`**/api/crm/customers/${customer.id}`, route => route.fulfill({
    json: {
      success: true,
      data: {
        ...customer,
        phoneNumbers: [],
        projectAddresses,
      }
    }
  }));
  await page.goto('/dashboard/sales/contracts/create?fresh=1');
  const workflow = page.locator('section.sds-workspace[aria-labelledby]');
  const warningPalette = () => workflow.evaluate(element => {
    const styles = getComputedStyle(element);
    return ['--sds-warning', '--sds-complement-error-ink'].map(token => styles.getPropertyValue(token).trim());
  });
  const dateTrigger = workflow.getByRole('button', { name: 'تاریخ قرارداد', exact: true }).last();
  const creatorLabel = workflow.getByText('ثبت‌کننده', { exact: true });
  const numberLabel = workflow.getByText('شماره احتمالی قرارداد', { exact: true });
  await expect(dateTrigger).toBeEnabled();
  await expect(creatorLabel).toBeVisible();
  await expect(numberLabel).toBeVisible();
  const firstFieldMs = await page.evaluate(() => performance.now());
  await setViewportAndZoom(page, { width: 1600, height: 1050 });
  await page.evaluate(() => document.fonts.ready);
  const dateBounds = await dateTrigger.boundingBox();
  const contentBounds = await workflow.locator('.step-content-card').boundingBox();
  const creatorBounds = await creatorLabel.boundingBox();
  const numberBounds = await numberLabel.boundingBox();
  expect(dateBounds!.x + dateBounds!.width / 2).toBeGreaterThan(contentBounds!.x + contentBounds!.width / 2);
  expect(numberBounds!.x).toBeLessThan(creatorBounds!.x);
  expect(creatorBounds!.x).toBeLessThan(dateBounds!.x);
  expect(numberBounds!.y).toBeCloseTo(creatorBounds!.y, 0);
  for (const label of [creatorLabel, numberLabel]) {
    const valueBounds = await label.locator('..').getByRole('definition').boundingBox();
    expect(valueBounds!.y + valueBounds!.height / 2).toBeCloseTo(dateBounds!.y + dateBounds!.height / 2, 0);
  }

  await expect(workflow.getByRole('textbox', { name: /شماره احتمالی/ })).toHaveCount(0);
  await expect(workflow.getByText('شماره نهایی هنگام ثبت قرارداد در سرور قطعی می‌شود.')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const next = workflow.getByRole('button', { name: 'ادامه: انتخاب مشتری', exact: true });
  const stages = workflow.getByRole('navigation', { name: 'مراحل ایجاد قرارداد' });
  await expect(stages.getByRole('button')).toHaveCount(7);
  const productStep = stages.getByRole('button', { name: 'انتخاب محصولات', exact: true });
  await expect(productStep).toBeEnabled();
  await productStep.hover();
  const hover = await productStep.evaluate(el => ({
    background: getComputedStyle(el).backgroundColor,
    radius: getComputedStyle(el.querySelector('.sds-workflow-step-icon')!).borderRadius
  }));
  expect(hover.background).toBe('rgba(0, 0, 0, 0)');
  expect(hover.radius).toBe('999px');
  await expect(next).toBeVisible();
  await workflow.getByRole('button', { name: 'تاریخ قرارداد', exact: true }).last().click();
  const calendar = page.getByRole('dialog', { name: 'انتخاب تاریخ شمسی' });
  await expect(calendar).toBeVisible();
  await expect(calendar).toHaveAttribute('data-erp-dropdown-material', 'glass');
  expect((await workflow.locator('.step-content-card').boundingBox())!.height).toBe(contentBounds!.height);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'انتخاب تاریخ شمسی' })).toBeHidden();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => [400, 600, 700].every(weight => document.fonts.check(`${weight} 14px "Yekan Bakh"`, 'قرارداد فروش')))).toBe(true);
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    const [warning, complement] = await warningPalette();
    expect(warning).toBe(complement);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousAxeViolations(page);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: info.outputPath(`create-date-${theme}.png`) });
  }
  const customerStepStartedAt = await page.evaluate(() => performance.now());
  await productStep.click();
  const search = workflow.getByRole('searchbox', { name: 'جستجوی مشتری' });
  await expect(search).toBeEditable();
  await expect(stages.getByRole('button', { name: 'انتخاب مشتری', exact: true })).toHaveAttribute('aria-current', 'step');
  await expect(workflow.getByText('انتخاب مشتری الزامی است', { exact: true }).first()).toBeVisible();
  const customerFieldMs = await page.evaluate(start => performance.now() - start, customerStepStartedAt);
  const customerRows = workflow.getByRole('group', { name: 'انتخاب مشتری', exact: true })
    .getByRole('button').and(page.locator('[aria-pressed]'));
  await expect(customerRows.first()).toBeVisible();
  const firstCustomerReady = await page.evaluate(start => {
    const wizardReads = new Set([
      '/api/dashboard/profile', '/api/departments', '/api/sales/contracts/next-number',
      '/api/crm/customers', '/api/crm/customer-options',
      '/api/products', '/api/cutting-types', '/api/sub-services', '/api/stone-finishings'
    ]);
    const resources = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(
      entry => wizardReads.has(new URL(entry.name).pathname)
    );
    return {
      customerOptionMs: performance.now() - start,
      requests: resources.length,
      transferBytes: resources.reduce((total, entry) => total + entry.transferSize, 0),
      encodedBodyBytes: resources.reduce((total, entry) => total + entry.encodedBodySize, 0)
    };
  }, customerStepStartedAt);
  await info.attach('contract-wizard-browser-loading.json', {
    body: JSON.stringify({ customerSource: 'browser-fixture', firstFieldMs, customerFieldMs, ...firstCustomerReady }),
    contentType: 'application/json'
  });
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousAxeViolations(page);
    await page.screenshot({ path: info.outputPath(`create-customer-${theme}.png`) });
  }
  await search.fill('نام‌ناموجود-پیش‌نمایش-قرارداد-qa');
  await expect(workflow.getByText('مشتری‌ای با این عبارت پیدا نشد', { exact: true })).toBeVisible();
  await search.clear();
  await expect(customerRows.first()).toBeVisible();
  const customerName = await customerRows.first().getByRole('heading').innerText();
  await customerRows.first().click();
  await expect(customerRows.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(customerRows.first()).toHaveClass(/sds-selection-card/);
  await workflow.getByRole('button', { name: 'ادامه: مدیریت پروژه', exact: true }).click();
  await expect(workflow.getByText(`پروژه‌های ${customerName}`, { exact: true })).toBeVisible();
  await expect(workflow.getByRole('button', { name: /پروژه آزمایشی/ })).toHaveClass(/sds-selection-card/);
  const projectPath = `/dashboard/crm/customers/${customer.id}?returnTo=contract&step=3&action=addProject`;
  expect((await page.request.get(projectPath)).ok()).toBe(true);
  await workflow.getByRole('button', { name: 'ایجاد پروژه', exact: true }).click();
  const projectEditor = page.getByRole('dialog', { name: 'افزودن آدرس پروژه' });
  await expect(projectEditor).toHaveAttribute('data-erp-sheet-appearance', 'form');
  await expect(projectEditor.getByRole('button', { name: 'ذخیره و بازگشت به قرارداد' })).toBeInViewport();
  const projectType = projectEditor.getByRole('combobox', { name: 'نوع پروژه' });
  await projectType.click();
  await expect(page.getByRole('listbox', { name: 'نوع پروژه' })).toHaveAttribute('data-erp-dropdown-material', 'glass');
  await page.keyboard.press('Escape');
  await expect(projectEditor).toBeVisible();
  await setViewportAndZoom(page, { width: 390, height: 844 });
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await assertNoHorizontalOverflow(page);
    await expect(projectEditor.getByRole('button', { name: 'ذخیره و بازگشت به قرارداد' })).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`create-project-mobile-${theme}.png`) });
  }
  await projectEditor.getByRole('button', { name: 'انصراف', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard\/sales\/contracts\/create\?returnTo=contract&step=3/);
  await expect(workflow.getByText(`پروژه‌های ${customerName}`, { exact: true })).toBeVisible();
  await workflow.getByRole('button', { name: 'ایجاد پروژه', exact: true }).click();
  await projectEditor.getByRole('textbox', { name: 'نام پروژه', exact: true }).fill('پروژه جدید آزمون');
  await projectEditor.getByRole('textbox', { name: 'آدرس', exact: true }).fill('نشانی آزمون تهران');
  await projectEditor.getByRole('button', { name: 'ذخیره و بازگشت به قرارداد' }).click();
  await expect(workflow.getByRole('button', { name: /پروژه جدید آزمون/ })).toHaveAttribute('aria-pressed', 'true');
  await workflow.getByRole('button', { name: 'قبلی', exact: true }).click();
  await expect(workflow.getByText('مشتری انتخاب شده', { exact: true })).toBeVisible();
  await expect(customerRows.first()).toHaveAttribute('aria-pressed', 'true');
  expect((await page.request.get('/dashboard/crm/customers/create?returnTo=contract&step=2')).ok()).toBe(true);
  await workflow.getByRole('button', { name: 'ایجاد مشتری', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'ایجاد مشتری جدید', exact: true })).toBeVisible();
  const types = page.getByRole('group', { name: 'نوع مشتری', exact: true });
  await expect(types.getByRole('button', { name: 'حقیقی' })).toHaveAttribute('aria-pressed', 'true');
  await types.getByRole('button', { name: 'حقوقی' }).click();
  await expect(types.getByRole('button', { name: 'حقوقی' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'بعدی', exact: true }).click();
  await page.getByRole('combobox', { name: 'دسته‌بندی فعالیت مشتری' }).click();
  await expect(page.getByRole('listbox', { name: 'دسته‌بندی فعالیت مشتری' })).toHaveAttribute('data-erp-dropdown-material', 'glass');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'لغو و بازگشت به قرارداد' }).click();
  await expect(workflow.getByText('مشتری انتخاب شده', { exact: true })).toBeVisible();
  await setViewportAndZoom(page, { width: 390, height: 1000 });
  await setTheme(page, 'dark');
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousAxeViolations(page);
  await page.screenshot({ path: info.outputPath('create-customer-mobile.png'), fullPage: true });
  const picker = stages.getByRole('combobox', { name: /انتخاب مرحله/ });
  await picker.click();
  const stageMenu = page.getByRole('listbox', { name: /انتخاب مرحله/ });
  await expect(stageMenu).toHaveAttribute('data-erp-dropdown-material', 'glass');
  await expect(stageMenu.getByRole('option')).toHaveCount(7);
  await expect(page.getByRole('textbox', { name: 'جستجوی گزینه‌ها' })).toHaveCount(0);
  await expect(stageMenu).toHaveCSS('background-color', /color\(srgb/);
  await expect.poll(() => stageMenu.evaluate(menu => getComputedStyle(menu).backdropFilter)).toMatch(/blur/);
  await expect(stageMenu.locator('feDisplacementMap')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('create-stage-picker-mobile.png'), fullPage: true });
  await stageMenu.getByRole('option', { name: 'تاریخ قرارداد', exact: true }).click();
  await expect(picker).toBeFocused();
  await expect(next).toBeVisible();
  const mobileDateBounds = await dateTrigger.boundingBox();
  const mobileCreatorBounds = await creatorLabel.boundingBox();
  const mobileNumberBounds = await numberLabel.boundingBox();
  expect(mobileCreatorBounds!.y).toBeGreaterThan(mobileDateBounds!.y + mobileDateBounds!.height);
  expect(mobileNumberBounds!.y).toBeCloseTo(mobileCreatorBounds!.y, 0);
  await assertNoHorizontalOverflow(page);
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('create-date-mobile.png'), fullPage: true });
  await setViewportAndZoom(page, { width: 1280, height: 1000 }, 2);
  await assertNoHorizontalOverflow(page);
});
