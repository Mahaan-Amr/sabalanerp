import { expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousAxeViolations, loginAsAdmin, setTheme, setViewportAndZoom } from './support/design-system';

test('contracts list keeps search, action menus and Persian RTL usable across themes and widths', async ({ page }, testInfo) => {
  await loginAsAdmin(page);
  await page.goto('/dashboard/sales/contracts');
  const search = page.getByRole('searchbox', { name: 'جستجو', exact: true });
  const rows = page.locator('table tbody tr');
  await expect(rows.first()).toBeVisible();
  const number = (await rows.first().locator('td').first().locator('bdi').first().innerText()).trim();
  expect(number).not.toBe('');

  await setViewportAndZoom(page, { width: 1600, height: 1100 });
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByText('جستجو', { exact: true })).toBeVisible();
  await expect(search).toBeVisible();
  const searchBox = await search.boundingBox();
  const status = page.getByRole('combobox', { name: 'وضعیت', exact: true });
  await expect(status).toHaveCSS('font-size', '13px');
  await expect(page.getByRole('columnheader', { name: 'آدرس پروژه', exact: true })).toBeVisible();
  const statusBox = await status.boundingBox();
  await expect(page.getByRole('link', { name: 'ایجاد قرارداد', exact: true })).toHaveClass(/sds-glass-action/);
  const primarySurface = page.getByRole('link', { name: 'ایجاد قرارداد', exact: true }).locator('.sds-glass-action-surface');
  const secondary = page.getByRole('link', { name: 'ایجاد قرارداد مشارکتی', exact: true });
  const primaryBox = await primarySurface.boundingBox();
  const secondaryBox = await secondary.boundingBox();
  expect(primaryBox!.height).toBeGreaterThanOrEqual(44);
  expect(primaryBox!.height).toBe(secondaryBox!.height);
  expect(Math.abs(primaryBox!.y - secondaryBox!.y)).toBeLessThanOrEqual(1);
  const tableTop = (await rows.first().boundingBox())!.y;
  await status.click();
  await expect(page.getByRole('listbox', { name: 'وضعیت', exact: true })).toHaveAttribute('data-erp-dropdown-material', 'glass');
  await expect(page.getByRole('listbox', { name: 'وضعیت', exact: true }).getByRole('option').first()).toHaveCSS('font-size', '13px');
  expect((await rows.first().boundingBox())!.y).toBe(tableTop);
  await page.keyboard.press('Escape');
  expect(searchBox!.width).toBeGreaterThan(statusBox!.width * 1.5);
  const firstRow = rows.first();
  const viewContract = firstRow.getByRole('link', { name: 'مشاهده', exact: true });
  await expect(viewContract).toHaveAttribute('href', /\/dashboard\/sales\/contracts\//);
  await expect(viewContract).toHaveClass(/sds-action-compact/);
  expect((await viewContract.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const more = firstRow.getByRole('button', { name: 'سایر عملیات', exact: true });
  await more.click();
  await expect(page.getByRole('dialog', { name: 'سایر عملیات', exact: true })).toHaveAttribute('data-erp-dropdown-material', 'glass');
  await expect(page.getByRole('dialog').getByRole('button', { name: 'دانلود PDF', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'سایر عملیات', exact: true })).toBeHidden();
  await expect(more).toBeFocused();

  await search.fill(number.replace(/[0-9]/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]));
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator('td').first()).toContainText(number);
  await search.clear();
  await expect(rows).toHaveCount(10);
  await search.blur();

  for (const theme of ['dark', 'light'] as const) {
    await setTheme(page, theme);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousAxeViolations(page);
    await page.screenshot({ path: testInfo.outputPath(`contracts-${theme}-desktop.png`) });
  }
  await setTheme(page, 'dark');
  await setViewportAndZoom(page, { width: 390, height: 1000 });
  await assertNoHorizontalOverflow(page);
  await expect(search).toBeVisible();
  await expect(page.getByText('آدرس پروژه', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  const mobileMore = page.getByRole('button', { name: 'سایر عملیات', exact: true }).filter({ visible: true }).first();
  await mobileMore.scrollIntoViewIfNeeded();
  await mobileMore.click();
  await expect(page.getByRole('dialog', { name: 'سایر عملیات', exact: true })).toHaveAttribute('data-erp-dropdown-material', 'glass');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await assertNoSeriousAxeViolations(page);
  await page.screenshot({ path: testInfo.outputPath('contracts-dark-mobile.png') });
  await setViewportAndZoom(page, { width: 1280, height: 1000 }, 2);
  await assertNoHorizontalOverflow(page);
});

test('long glass choices search Persian text and digits without changing the selected value', async ({ page }) => {
  await loginAsAdmin(page);
  await setViewportAndZoom(page, { width: 390, height: 844 });
  await page.route(url => url.pathname === '/api/sales/commitments', route => {
    const month = new URL(route.request().url()).searchParams.get('month') ?? '1405-09';
    return route.fulfill({ json: { success: true, data: {
      month, refreshedAt: '2026-12-01T10:00:00Z', sellerId: 'test-seller',
      locked: false, canManage: false, sellers: [], metrics: [], commitments: [],
    } } });
  });
  await page.goto('/dashboard/sales/commitments');
  await setTheme(page, 'dark');
  const month = page.getByRole('combobox', { name: 'ماه شمسی' });
  await month.click();
  const menu = page.getByRole('listbox', { name: 'ماه شمسی' });
  await expect(menu.getByRole('option')).toHaveCount(12);
  const search = page.getByRole('textbox', { name: 'جستجوی گزینه‌ها' });
  await expect(search).toBeFocused();
  await search.fill('شهريور');
  await expect(menu.getByRole('option')).toHaveText('شهریور');
  const selected = page.waitForRequest(request => new URL(request.url()).searchParams.get('month') === '1405-06');
  await search.press('ArrowDown');
  await search.press('Enter');
  await selected;
  await expect(month).toHaveText('شهریور');

  const year = page.getByRole('combobox', { name: 'سال', exact: true });
  await year.click();
  await search.fill('1405');
  await expect(page.getByRole('listbox', { name: 'سال' }).getByRole('option')).toHaveText('۱۴۰۵');
  await search.press('Escape');
  await expect(year).toBeFocused();
});
