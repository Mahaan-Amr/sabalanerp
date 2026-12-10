import { expect, test, type Page } from '@playwright/test';
import { runCommitmentsJourney } from './support/commitments-journey';
import { assertNoHorizontalOverflow } from './support/design-system';

async function select(page: Page, field: string, value: string) {
  await page.getByRole('combobox', {name: field, exact: true}).click();
  await page.getByRole('option', {name: value, exact: true}).click();
}

test('a team shares a monthly and ranged goal while a seller sees only their own breakdown', async ({page, browser, baseURL}) => {
  const context = await browser.newContext({baseURL, locale: 'fa-IR', timezoneId: 'Asia/Tehran', viewport: {width: 390, height: 844}});
  try {
    await runCommitmentsJourney(page, await context.newPage(), async ({
      managerPage, sellerPage, sellerName, secondSellerName, outsiderName, indicatorLabel, revokeManagerSalesAccess,
    }) => {
      await managerPage.setViewportSize({width: 390, height: 844});
      const create = async (name: string, indicator: string, target: string, portion: string, ranged: boolean) => {
        await managerPage.getByRole('button', {name: 'هدف تیمی جدید', exact: true}).click();
        const dialog = managerPage.getByRole('dialog', {name: 'هدف تیمی جدید', exact: true});
        await dialog.getByLabel('عنوان هدف تیمی').fill(name);
        await select(managerPage, 'شاخص هدف تیمی', indicator);
        if (ranged) {
          for (const field of ['شروع بازه', 'پایان بازه']) {
            await dialog.getByLabel(field, {exact: true}).click();
            await managerPage.getByRole('dialog', {name: 'انتخاب تاریخ شمسی', exact: true})
              .getByRole('button', {name: 'امروز'}).click();
          }
        }
        await expect(dialog.getByRole('checkbox', {name: outsiderName})).toHaveCount(0);
        await dialog.getByRole('checkbox', {name: sellerName}).check();
        await dialog.getByRole('checkbox', {name: secondSellerName}).check();
        await dialog.getByLabel('هدف کل تیم · حداقل').fill(target);
        await dialog.getByLabel(`هدف فردی · ${sellerName}`).fill(portion);
        await assertNoHorizontalOverflow(managerPage);
        await dialog.getByRole('button', {name: 'ثبت هدف تیمی', exact: true}).click();
        await expect(dialog).toHaveCount(0);
        await expect(managerPage.getByRole('heading', {name, exact: true})).toBeVisible();
      };
      const monthly = 'هدف تیمی ماهانه آزمون';
      await create(monthly, 'مبلغ قراردادهای قطعی', '20000000000', '15000000000', false);
      await expect(managerPage.getByRole('heading', {name: secondSellerName, exact: true, level: 4})).toBeVisible();
      await sellerPage.reload();
      await expect(sellerPage.getByRole('heading', {name: monthly, exact: true})).toBeVisible();
      await expect(sellerPage.getByText('۱۲۰٪', {exact: true})).toBeVisible();
      await expect(sellerPage.getByRole('heading', {name: sellerName, exact: true})).toBeVisible();
      await expect(sellerPage.getByRole('heading', {name: secondSellerName, exact: true})).toHaveCount(0);
      await assertNoHorizontalOverflow(sellerPage);

      await managerPage.getByRole('button', {name: 'اهداف بازه‌ای', exact: true}).click();
      await managerPage.getByRole('button', {name: 'شاخص جدید', exact: true}).click();
      const indicator = managerPage.getByRole('dialog', {name: 'شاخص جدید', exact: true});
      await indicator.getByLabel('نام شاخص').fill(indicatorLabel);
      await select(managerPage, 'الگوی شاخص', 'تعداد قراردادهای قطعی');
      await indicator.getByRole('button', {name: 'ثبت شاخص', exact: true}).click();
      await expect(indicator).toHaveCount(0);
      const ranged = 'هدف تیمی بازه‌ای آزمون';
      await create(ranged, indicatorLabel, '3', '1', true);
      await revokeManagerSalesAccess();
      await sellerPage.reload();
      await expect(sellerPage.getByRole('heading', {name: monthly, exact: true})).toBeVisible();
      await expect(sellerPage.getByText('۱۲۰٪', {exact: true})).toBeVisible();
      await sellerPage.getByRole('button', {name: 'اهداف بازه‌ای', exact: true}).click();
      await expect(sellerPage.getByRole('heading', {name: ranged, exact: true})).toBeVisible();
      await expect(sellerPage.getByText('۳۳٫۳۳٪', {exact: true})).toBeVisible();
      await expect(sellerPage.getByRole('heading', {name: secondSellerName, exact: true})).toHaveCount(0);
      await assertNoHorizontalOverflow(sellerPage);
    });
  } finally {await context.close();}
});
