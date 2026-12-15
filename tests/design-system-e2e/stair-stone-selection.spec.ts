import { expect, test, type Locator, type Page } from '@playwright/test';
import { loginAsAdmin, seedContractNavigation, assertNoHorizontalOverflow, setTheme } from './support/design-system';

const stones = ['گوهره', 'تراورتن'].map((namePersian, index) => ({
  id: `qa-stair-selection-${index}`, code: `QA-STAIR-${index}`, name: namePersian, namePersian,
  currency: 'تومان', isAvailable: true, cuttingDimensionNamePersian: 'طولی',
  stoneTypeNamePersian: 'مرمریت', widthValue: 40, thicknessValue: 2,
  widthName: '40', thicknessName: '2', mineNamePersian: namePersian,
  finishNamePersian: 'صیقل', colorNamePersian: '', qualityNamePersian: '',
  availableInStairContracts: true, availableInLongitudinalContracts: true
}));

async function expectLensAligned(control: Locator, selected: Locator) {
  await expect.poll(async () => {
    const lensBox = await control.locator('.sds-glass-choice-lens').boundingBox();
    const selectedBox = await selected.boundingBox();
    return lensBox && selectedBox ? Math.abs(lensBox.x + lensBox.width / 2 - selectedBox.x - selectedBox.width / 2) : Infinity;
  }).toBeLessThan(2);
}

async function openProductConfiguration(page: Page, family: 'پله' | 'اسلب' = 'پله') {
  await seedContractNavigation(page, {
    currentStep: 4, wizardData: {
      contractKind: 'standard', contractDate: '1405/07/15', contractNumber: '',
      customerId: '', customer: null, projectId: '', project: null,
      selectedProductTypeForAddition: null, products: [], serviceRows: [], deliveries: [],
      payment: { payments: [], currency: 'تومان', totalContractAmount: 0 }, discount: null, signature: null
    }
  });
  await page.goto('/dashboard/sales/contracts/create?fresh=1&returnTo=contract&step=4');
  const families = page.getByRole('tablist', { name: 'نوع محصول' });
  await expectLensAligned(families, families.getByRole('tab', { name: 'همه', exact: true }));
  const familyTab = families.getByRole('tab', { name: family, exact: true });
  await familyTab.click();
  await expectLensAligned(families, familyTab);
  await page.getByRole('option', { name: /گوهره/ }).first().click();
  return page.getByRole('dialog', { name: 'تنظیمات محصول', exact: true });
}

for (const width of [1280, 390]) {
  test(`stair selection persists across tabs and staging without rewriting summary at ${width}px`, async ({ page }) => {
    await loginAsAdmin(page);
    await page.route('**/api/sales/contract-edit-sessions/**', route => {
      const path = new URL(route.request().url()).pathname;
      const data = path.endsWith('/acquire') ? { session: { leaseToken: 'qa-stair-selection' }, recovery: null } : null;
      return route.fulfill({ json: { success: true, data } });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/api/products?**', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: stones })
    }));
    const dialog = await openProductConfiguration(page);
    const parts = dialog.getByRole('radiogroup', { name: 'انتخاب بخش پله', exact: true });
    const title = dialog.getByLabel('عنوان محصول', { exact: true });
    const stone = dialog.locator('input[name="stone"]');
    for (const name of ['کف پله', 'خیز', 'پاگرد']) {
      await parts.getByRole('radio', { name, exact: true }).click();
      await expect(title).toHaveValue(/گوهره/);
      await expect(stone).toHaveValue(/گوهره/);
    }
    await parts.getByRole('radio', { name: 'کف پله', exact: true }).click();
    await expect(dialog.locator('input[name="length"]')).toHaveCSS('background-image', /linear-gradient/);
    const lengthUnit = dialog.getByRole('radiogroup', { name: 'واحد طول', exact: true });
    const centimeters = lengthUnit.getByRole('radio', { name: 'cm', exact: true });
    const meters = lengthUnit.getByRole('radio', { name: 'm', exact: true });
    await setTheme(page, 'dark');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (const [selected, previous] of [[centimeters, meters], [meters, centimeters]] as const) {
      await selected.click();
      await expect(selected).toHaveAttribute('aria-checked', 'true');
      await expectLensAligned(lengthUnit, selected);
      await expect(selected).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(previous).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await dialog.locator('input[name="length"]').fill('1.35');
    await dialog.locator('input[name="width"]').fill('40');
    await dialog.locator('input[name="quantity"]').fill('2');
    await dialog.locator('input[name="pricePerSquareMeter"]').fill('1000000');
    await dialog.getByRole('button', { name: 'انصراف', exact: true }).click();
    const warning = dialog.locator('[data-stair-discard-confirmation]');
    const resume = warning.getByRole('button', { name: 'ادامه ویرایش', exact: true });
    const discard = warning.getByRole('button', { name: 'دور ریختن کل پیش‌نویس', exact: true });
    for (const theme of ['dark', 'light'] as const) {
      await setTheme(page, theme);
      for (const button of [resume, discard]) {
        await expect(button).toBeVisible();
        const style = await button.evaluate(element => {
          const css = getComputedStyle(element);
          return {
            height: element.getBoundingClientRect().height,
            padding: Math.min(parseFloat(css.paddingInlineStart), parseFloat(css.paddingInlineEnd)),
            radius: parseFloat(css.borderRadius)
          };
        });
        expect(style.height).toBeGreaterThanOrEqual(44);
        expect(style.padding).toBeGreaterThanOrEqual(12);
        expect(style.radius).toBeGreaterThanOrEqual(style.height / 2);
      }
    }
    await expect(resume).toHaveClass(/sds-tone-primary.*sds-action-soft/);
    await expect(discard).toHaveClass(/sds-tone-danger.*sds-action-outline/);
    await assertNoHorizontalOverflow(page);
    await resume.click();
    await expect(warning).toBeHidden();
    await expect(dialog.locator('input[name="length"]')).toHaveValue('1.35');
    await dialog.getByRole('button', { name: 'افزودن این بخش', exact: true }).click();
    await expect(dialog.locator('table tbody tr:has(td:nth-child(3))')).toHaveCount(1);
    const summary = await dialog.locator('table').innerText();
    await expect(stone).toHaveValue(/گوهره/);
    await expect(title).toHaveValue(/گوهره/);
    await expect(dialog.locator('input[name="length"]')).toHaveValue('');
    await expect(dialog.locator('input[name="pricePerSquareMeter"]')).toHaveValue('');
    await parts.getByRole('radio', { name: 'خیز', exact: true }).click();
    await dialog.locator('input[name="length"]').fill('1.2');
    await dialog.locator('input[name="pricePerSquareMeter"]').fill('900000');
    await stone.fill('تراورتن');
    await dialog.getByRole('button', { name: /تراورتن/ }).click();
    for (const name of ['خیز', 'کف پله', 'پاگرد']) {
      await parts.getByRole('radio', { name, exact: true }).click();
      await expect(stone).toHaveValue(/تراورتن/);
      await expect(title).toHaveValue(/تراورتن/);
      await expect(dialog.locator('input[name="length"]')).toHaveValue('');
      await expect(dialog.locator('input[name="pricePerSquareMeter"]')).toHaveValue('');
    }
    expect(await dialog.locator('table').innerText()).toBe(summary);
    await assertNoHorizontalOverflow(page);
    await dialog.getByRole('button', { name: 'اتمام و افزودن به قرارداد', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-contract-row-id]')).toHaveCount(1);
    await expect(page.locator('[data-contract-row-id]')).toContainText('گوهره');
  });
}

test('both stone selectors offer the same eligible catalog results in the same order', async ({ page }) => {
  await loginAsAdmin(page);
  const direct = { ...stones[0], id: 'qa-catalog-direct', fullName: 'سنگ آزمون پله' };
  const fallback = {
    ...stones[1], id: 'qa-catalog-fallback', code: 'QA-CATALOG-FALLBACK',
    fullName: 'سنگ آزمون طولی', availableInStairContracts: false
  };
  const excluded = {
    ...fallback, id: 'qa-catalog-excluded', fullName: 'سنگ آزمون اسلب',
    cuttingDimensionNamePersian: 'اسلب'
  };
  await page.route('**/api/products?**', route => {
    const query = new URL(route.request().url()).searchParams;
    const products = query.get('search') === 'سنگ آزمون'
      ? query.get('contractType') === 'stair' ? [direct] : [direct, fallback, excluded]
      : stones;
    return route.fulfill({ json: { success: true, data: products } });
  });

  const dialog = await openProductConfiguration(page);
  const primary = dialog.locator('input[name="stone"]');
  const candidates = dialog.getByRole('button', { name: /^سنگ آزمون/ });
  await primary.fill('سنگ آزمون');
  await expect(candidates).toHaveText(['سنگ آزمون پله', 'سنگ آزمون طولی']);
  await primary.fill('');

  const layerCount = dialog.locator('label').filter({ hasText: 'تعداد لایه برای هر پله' })
    .locator('..').locator('input');
  await layerCount.fill('1');
  await dialog.getByRole('radiogroup', { name: 'منبع سنگ لایه' })
    .getByRole('radio', { name: 'سنگ جدید', exact: true }).click();
  await dialog.locator('input[name="layerStone"]').fill('سنگ آزمون');
  await expect(candidates).toHaveText(['سنگ آزمون پله', 'سنگ آزمون طولی']);
  await dialog.getByRole('button', { name: 'سنگ آزمون طولی', exact: true }).click();
  await expect(dialog.getByText('کد: QA-CATALOG-FALLBACK')).toBeVisible();
  await expect(dialog.locator('input[name="layerStone"]')).toHaveCount(0);
});


test('Slab cutting method shows one selection surface in the dark product dialog', async ({ page }) => {
  await loginAsAdmin(page);
  await page.route('**/api/products?**', route => route.fulfill({ json: {
    success: true,
    data: [{
      ...stones[0], cuttingDimensionNamePersian: 'اسلب', availableInSlabContracts: true,
      widthValue: 160, lengthValue: 280, motherLengthValue: 280,
    }]
  } }));
  const dialog = await openProductConfiguration(page, 'اسلب');
  await setTheme(page, 'dark');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const control = dialog.getByRole('radiogroup', { name: 'روش محاسبه برش اسلب' });
  const lines = control.getByRole('radio', { name: 'خطوط برش', exact: true });
  const area = control.getByRole('radio', { name: 'مترمربع', exact: true });
  await expect(control).toBeVisible();
  for (const option of [area, lines]) {
    await option.click();
    await expect(option).toHaveAttribute('aria-checked', 'true');
    await expectLensAligned(control, option);
    await expect(lines).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(area).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  }
});

test('Stair and slab configuration use the same glass palette in both themes', async ({ page }) => {
  await loginAsAdmin(page);
  await page.route('**/api/products?**', route => route.fulfill({ json: {
    success: true,
    data: [
      stones[0],
      { ...stones[0], id: 'qa-slab-palette', code: 'QA-SLAB-PALETTE', cuttingDimensionNamePersian: 'اسلب',
        availableInStairContracts: false, availableInSlabContracts: true, widthValue: 160, lengthValue: 280, motherLengthValue: 280 },
    ]
  } }));

  const palette = (dialog: Locator) => dialog.evaluate(element => {
    const panel = element.querySelector(':scope > .sds-neumorphic-card') ?? element;
    const appearance = (part: Element | null) => {
      if (!part) throw new Error('Missing product dialog surface');
      const style = getComputedStyle(part);
      return [style.backgroundColor, style.backgroundImage, style.borderTopColor];
    };
    return {
      panel: appearance(panel),
      header: appearance(panel.querySelector(':scope > header, :scope > .stair-v2-header')),
      footer: appearance(panel.querySelector(':scope > footer, :scope > .stair-v2-footer')),
      field: appearance(panel.querySelector('.sds-field')),
      scrim: appearance(element.parentElement),
    };
  });

  const dialog = await openProductConfiguration(page, 'اسلب');
  await setTheme(page, 'dark');
  const dark = await palette(dialog);
  await setTheme(page, 'light');
  const light = await palette(dialog);
  expect(light.panel).not.toEqual(dark.panel);
  await dialog.getByRole('button', { name: 'بستن', exact: true }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole('tab', { name: 'پله', exact: true }).click();
  await page.getByRole('option', { name: /گوهره/ }).first().click();
  await expect(dialog).toBeVisible();
  expect(await palette(dialog)).toEqual(light);
  await setTheme(page, 'dark');
  expect(await palette(dialog)).toEqual(dark);
});
