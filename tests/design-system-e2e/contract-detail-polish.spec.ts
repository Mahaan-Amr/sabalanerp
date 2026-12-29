import { expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousAxeViolations, loginAsAdmin, setTheme, setViewportAndZoom } from './support/design-system';

// Read-only acceptance against the local contract used to approve the design.
const contractId = process.env.CONTRACT_DETAIL_QA_ID || 'cmtzjrcoo006euxbvpwmqt8c4';

test('local contract detail preserves output choices, mounted seller selection and RTL across tabs', async ({ page }, info) => {
  await loginAsAdmin(page);
  await page.goto(`/dashboard/sales/contracts/${contractId}`);
  await expect(page.getByRole('heading', { name: 'مشخصات قرارداد', exact: true })).toBeVisible();
  await setViewportAndZoom(page, { width: 1600, height: 1200 });
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('[data-dashboard-topbar]').getByRole('heading', { level: 1 })).toContainText('قرارداد');
  const header = page.locator('section.sds-workspace[aria-labelledby] > header');
  await expect(header.getByLabel('خلاصه قرارداد', { exact: true })).toContainText('مبلغ کل');
  await expect(header.locator('.sds-record-overview-icon')).toHaveCount(3);
  await expect(page.getByRole('group', { name: 'گزینه‌ها', exact: true })).toHaveClass(/sds-segmented-toolbar/);
  const output = page.getByRole('button', { name: /خروجی قرارداد/ });
  await expect(output).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'دانلود PDF', exact: true })).toBeHidden();
  await output.click();
  const printVersion = page.getByRole('combobox', { name: 'نسخه چاپ', exact: true });
  await printVersion.click();
  const printPopover = page.getByRole('listbox', { name: 'نسخه چاپ', exact: true });
  await expect(printPopover).toHaveAttribute('data-erp-dropdown-material', 'glass');
  await printPopover.getByRole('option', { name: 'خلاصه قرارداد', exact: true }).click();
  await expect(printVersion).toContainText('خلاصه قرارداد');
  await expect(page.getByRole('button', { name: 'دانلود PDF', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'پرینت', exact: true })).toBeVisible();
  await printVersion.click();
  await printPopover.getByRole('option', { name: 'قرارداد با جزئیات کامل', exact: true }).click();

  const disclosure = page.getByRole('button', { name: /تغییر مسئول فروش قرارداد/ });
  const seller = page.getByRole('combobox', { name: 'مسئول فروش جدید', exact: true });
  await expect(seller).toBeHidden();
  await disclosure.click();
  await expect(seller).toBeVisible();
  await seller.click();
  const sellerPopover = page.getByRole('listbox', { name: 'مسئول فروش جدید', exact: true });
  const firstSeller = sellerPopover.getByRole('option').nth(1);
  const sellerName = (await firstSeller.innerText()).trim();
  await firstSeller.click();
  await disclosure.click();
  await expect(seller).toBeHidden();
  await disclosure.click();
  await expect(seller).toContainText(sellerName);
  await seller.click();
  await sellerPopover.getByRole('option', { name: 'انتخاب فروشنده جدید', exact: true }).click();
  await disclosure.click();
  await expect(page.getByRole('button', { name: 'ثبت مسئول فروش', exact: true })).toBeHidden();

  for (const [tab, heading] of [['اقلام و تحویل', 'اقلام قرارداد'], ['وضعیت مالی', 'وضعیت حسابداری'], ['سوابق', 'تاریخچه']] as const) {
    await page.getByRole('button', { name: new RegExp(`^${tab}`) }).click();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await expect(printVersion).toBeVisible();
    await expect(page.getByRole('button', { name: 'دانلود PDF', exact: true })).toBeVisible();
  }
  await page.getByRole('button', { name: 'خلاصه', exact: true }).click();
  await expect(printVersion).toContainText('قرارداد با جزئیات کامل');
  await expect(page.getByText('مهلت ثبت اولین رکورد مالی', { exact: true })).toBeVisible();
  await expect(page.getByLabel('خلاصه قرارداد', { exact: true })).toContainText('مبلغ کل');
  await output.click();
  await expect(printVersion).toBeHidden();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => [400, 600, 700].every(weight => document.fonts.check(`${weight} 14px "Yekan Bakh"`, 'قرارداد فروش')))).toBe(true);

  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await page.evaluate(() => scrollTo(0, 0));
    await page.mouse.move(0, 0);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousAxeViolations(page);
    await page.screenshot({ path: info.outputPath(`contract-detail-${theme}.png`), fullPage: true });
  }
  await setViewportAndZoom(page, { width: 390, height: 1000 });
  const tabs = page.getByRole('group', { name: 'گزینه‌ها', exact: true }).getByRole('button');
  expect(await tabs.evaluateAll(items => items.length === 4 && items.every(item => {
    const bounds = item.getBoundingClientRect();
    const group = item.parentElement!.getBoundingClientRect();
    return bounds.left >= group.left && bounds.right <= group.right;
  }))).toBe(true);
  await setTheme(page, 'dark');
  await assertNoHorizontalOverflow(page);
  await disclosure.scrollIntoViewIfNeeded();
  await disclosure.click();
  await expect(seller).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await disclosure.click();
  await assertNoSeriousAxeViolations(page);
  await page.evaluate(() => scrollTo(0, 0));
  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await assertNoHorizontalOverflow(page);
    await page.screenshot({ path: info.outputPath(`contract-detail-mobile-${theme}.png`), fullPage: true });
  }
  await setViewportAndZoom(page, { width: 1280, height: 1000 }, 2);
  await assertNoHorizontalOverflow(page);
});

test('ordinary Sales item cards use the shared glass surface and show one total on mobile', async ({ page }, info) => {
  await loginAsAdmin(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(`**/api/sales/contracts/${contractId}`, async route => {
    const response = await route.fetch();
    const { data: contract, ...payload } = await response.json();
    await route.fulfill({ response, json: { ...payload, data: {
      ...contract,
      status: 'SIGNED',
      isInactive: false,
      currency: 'ریال',
      contractData: { ...contract.contractData, products: [
        { namePersian: 'سنگ آزمایشی', quantity: 8, squareMeters: 4, unitPrice: 2400000, totalPrice: 19200000 },
      ] },
    } } });
  });
  await page.goto(`/dashboard/sales/contracts/${contractId}`);
  await page.getByRole('button', { name: /^اقلام و تحویل/ }).click();
  const itemName = page.getByRole('heading', { name: 'سنگ آزمایشی', exact: true, level: 3 });
  await expect(itemName).toBeVisible();
  const item = itemName.locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " sds-card ")][1]');
  for (const field of ['تعداد', 'متراژ درخواستی', 'قیمت واحد', 'جمع']) {
    await expect(item.getByText(field, { exact: true })).toHaveCount(1);
  }
  await expect(item.getByRole('button', { name: 'درخواست خرید' })).toBeVisible();
  await expect(item.getByText(/^۱۹[٬,]۲۰۰[٬,]۰۰۰ ریال$/)).toHaveCount(1);
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expect(item).toHaveCSS('background-image', /gradient/);
    await assertNoHorizontalOverflow(page);
    await item.screenshot({ path: info.outputPath(`item-card-${theme}.png`) });
  }
});

test('shipment quantities keep the same record values in the desktop table and mobile cards', async ({ page }) => {
  await loginAsAdmin(page);
  await page.route('**/api/shipment-quantities/contracts/qa-responsive-shipment', route => route.fulfill({
    json: { success: true, data: {
      cutoff: '2026-12-01',
      totalsByUnit: [],
      rows: [{
        contractId: 'qa-responsive-shipment',
        contractItemId: 'item-1',
        productRowId: 'row-1',
        contractNumber: 'QA-009',
        productName: 'سنگ نمای ورودی',
        unit: 'meter',
        quantities: { contracted: '12.5', finalizedReserved: '6.5', physicallyDispatched: '2', availableToLoad: '4' },
        health: 'CURRENT',
        healthReasons: [],
        hasNegativeAvailability: false,
      }],
    } },
  }));
  await page.goto('/dashboard/sales/contracts/qa-responsive-shipment/shipment-quantities');
  await expect(page.getByRole('heading', { name: 'وضعیت ارسال قرارداد' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'سنگ نمای ورودی' })).toContainText('۱۲٫۵');
  await setViewportAndZoom(page, { width: 390, height: 900 });
  await expect(page.getByRole('table')).toBeHidden();
  await expect(page.getByText('سنگ نمای ورودی', { exact: false }).filter({ visible: true })).toBeVisible();
  await expect(page.getByText('۱۲٫۵', { exact: true }).filter({ visible: true })).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await assertNoHorizontalOverflow(page);
  }
});
