import { expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, loginAsAdmin } from './support/design-system';

test('Sales price history filters the chart and matching contracts on mobile and desktop', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await loginAsAdmin(page);

  await page.route(/\/api\/sales\/reports\/product-price-history\/products(?:\?|$)/, route => route.fulfill({
    json: {success: true, data: {products: [{id: 'stone-a', code: 'A10', name: 'سنگ آزمایشی'}], hasMore: false}},
  }));
  await page.route(/\/api\/sales\/reports\/product-price-history\?/, route => {
    const query = new URL(route.request().url()).searchParams;
    const filtered = Boolean(query.get('minRate'));
    const distribution = [{minRate: '8000000', maxRate: '8000000', count: 29}];
    if (!filtered) distribution.unshift({minRate: '7500000', maxRate: '7500000', count: 5});
    return route.fulfill({json: {success: true, data: {
      distribution, grouped: false, total: filtered ? 29 : 34, page: 1, pageSize: 25, totalPages: 2,
      rows: [{id: 'row-1', contractId: 'price-history-contract', contractNumber: 'QA-PRICE',
        customer: 'خریدار آزمایشی', sellerName: 'فروشنده آزمایشی', soldAt: '2026-03-20T09:00:00Z',
        baseRateToman: '8000000', canOpenSource: true}],
    }}});
  });

  await page.goto('/dashboard/sales/reports?view=product-price-history&period=week');
  const product = page.getByRole('combobox', {name: 'محصول', exact: true});
  await expect(product).toBeVisible();
  await product.click();
  await page.getByRole('option', {name: /سنگ آزمایشی/}).click();
  const chart = page.getByRole('list', {name: 'توزیع قیمت پایه فروش‌ها به تومان بر متر مربع'});
  await expect(chart.getByText('۷٬۵۰۰٬۰۰۰', {exact: true})).toBeVisible();
  await expect(page.getByText('خریدار آزمایشی', {exact: true}).filter({visible: true})).toBeVisible();
  await assertNoHorizontalOverflow(page);

  await page.getByLabel('کمترین قیمت', {exact: true}).fill('۸۰۰۰۰۰۰');
  await page.getByLabel('بیشترین قیمت', {exact: true}).fill('۹۰۰۰۰۰۰');
  const updated = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/sales/reports/product-price-history' && url.searchParams.get('minRate') === '8000000';
  });
  await page.getByRole('button', {name: 'اعمال بازه قیمت', exact: true}).click();
  const filters = new URL((await updated).url()).searchParams;
  expect(Object.fromEntries(filters)).toMatchObject({
    productId: 'stone-a', minRate: '8000000', maxRate: '9000000', period: 'week', page: '1',
  });
  await expect(chart.getByText('۷٬۵۰۰٬۰۰۰', {exact: true})).toHaveCount(0);
  await expect(chart.getByText('۸٬۰۰۰٬۰۰۰', {exact: true})).toBeVisible();

  await page.setViewportSize({width: 1440, height: 900});
  await expect(page.getByText('فروشنده آزمایشی', {exact: true}).filter({visible: true})).toBeVisible();
  await expect(page.locator('a[href="/dashboard/sales/contracts/price-history-contract"]').filter({visible: true}))
    .toHaveCount(1);
  await assertNoHorizontalOverflow(page);
});
