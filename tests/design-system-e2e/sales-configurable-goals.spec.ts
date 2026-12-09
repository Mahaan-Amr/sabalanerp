import { expect, test, type Page } from '@playwright/test';
import { runCommitmentsJourney } from './support/commitments-journey';
import { assertNoHorizontalOverflow, loginAsAdmin } from './support/design-system';

async function select(page: Page, field: string, option: string) {
  await page.getByRole('combobox', { name: field, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

async function chooseGoalDate(page: Page, field: string, nextMonth = false) {
  const calendar = page.getByRole('dialog', {name: 'انتخاب تاریخ شمسی', exact: true});
  await expect(calendar).toHaveCount(0);
  await page.getByRole('dialog', {name: 'هدف جدید'}).getByLabel(field, {exact: true}).click();
  if (nextMonth) {
    await calendar.getByRole('button', {name: 'ماه بعد'}).click();
    await calendar.getByRole('gridcell').first().click();
  } else {
    await calendar.getByRole('button', {name: 'امروز'}).click();
  }
}

test('a Sales manager assigns overlapping goals by version and a seller sees only their own goals', async ({page, browser, baseURL}) => {
  const context = await browser.newContext({baseURL, locale: 'fa-IR', timezoneId: 'Asia/Tehran', viewport: {width: 390, height: 844}});
  try {
    await runCommitmentsJourney(page, await context.newPage(), async ({managerPage, sellerPage, sellerName, secondSellerName, outsiderName, indicatorLabel}) => {
      await managerPage.getByRole('button', {name: 'اهداف بازه‌ای'}).click();
      await managerPage.getByRole('button', {name: 'شاخص جدید'}).click();
      const indicator = managerPage.getByRole('dialog', {name: 'شاخص جدید'});
      await indicator.getByLabel('نام شاخص').fill(indicatorLabel);
      await select(managerPage, 'الگوی شاخص', 'تعداد قراردادهای قطعی');
      await indicator.getByRole('button', {name: 'ثبت شاخص'}).click();
      await expect(indicator).toHaveCount(0);
      await managerPage.getByRole('button', {name: 'هدف جدید'}).click();
      const goal = managerPage.getByRole('dialog', {name: 'هدف جدید'});
      await select(managerPage, 'شاخص هدف', indicatorLabel);
      await chooseGoalDate(managerPage, 'شروع بازه');
      await chooseGoalDate(managerPage, 'پایان بازه');
      await expect(goal.getByRole('checkbox', {name: outsiderName})).toHaveCount(0);
      await goal.getByRole('checkbox', {name: sellerName}).check();
      await goal.getByRole('checkbox', {name: secondSellerName}).check();
      const firstTarget = goal.getByRole('textbox', {name: 'هدف · ' + sellerName, exact: true});
      await firstTarget.fill('۲٫۵');
      await expect(firstTarget).toHaveAttribute('aria-invalid', 'true');
      await firstTarget.fill('۲٫۰۰');
      await goal.getByRole('textbox', {name: 'هدف · ' + secondSellerName, exact: true}).fill('۴');
      await goal.getByRole('button', {name: 'بررسی هدف‌ها'}).click();
      await expect(goal.getByText('بازه هدف', {exact: true})).toBeVisible();
      await goal.getByRole('button', {name: 'ثبت هدف‌ها'}).click();
      await expect(goal).toHaveCount(0);
      const sellerGoal = managerPage.getByRole('group', {name: indicatorLabel + ' · ' + sellerName, exact: true});
      await sellerGoal.getByRole('button', {name: 'مقایسه همین بازه'}).click();
      await expect(managerPage.getByRole('group', {name: indicatorLabel + ' · ' + secondSellerName, exact: true})).toContainText('۴ مورد');
      await sellerGoal.getByRole('button', {name: 'ویرایش مقدار هدف'}).click();
      const editor = managerPage.getByRole('dialog', {name: 'ویرایش مقدار هدف'});
      await editor.getByLabel('مقدار هدف').fill('۳٫۰');
      await editor.getByRole('button', {name: 'ثبت تغییر'}).click();
      await expect(sellerGoal).toContainText('۳ مورد');

      const renamed = indicatorLabel + ' تازه';
      await managerPage.getByRole('button', {name: /^شاخص‌ها/}).click();
      await managerPage.getByRole('button', {name: 'ویرایش شاخص'}).click();
      const editIndicator = managerPage.getByRole('dialog', {name: 'ویرایش شاخص'});
      await editIndicator.getByLabel('نام شاخص').fill(renamed);
      await editIndicator.getByRole('button', {name: 'ثبت شاخص'}).click();
      await expect(sellerGoal).toContainText('نسخه شاخص ۱');
      await managerPage.getByRole('button', {name: 'هدف جدید'}).click();
      await select(managerPage, 'شاخص هدف', renamed);
      await chooseGoalDate(managerPage, 'شروع بازه');
      await chooseGoalDate(managerPage, 'پایان بازه', true);
      await goal.getByRole('checkbox', {name: sellerName}).check();
      await goal.getByRole('textbox', {name: 'هدف · ' + sellerName, exact: true}).fill('۵');
      await goal.getByRole('button', {name: 'بررسی هدف‌ها'}).click();
      await goal.getByRole('button', {name: 'ثبت هدف‌ها'}).click();
      const overlappingGoal = managerPage.getByRole('group', {name: renamed + ' · ' + sellerName, exact: true});
      await expect(overlappingGoal).toContainText('نسخه شاخص ۲');
      await sellerGoal.getByRole('button', {name: 'مقایسه همین بازه'}).click();
      await expect(managerPage.getByRole('group', {name: indicatorLabel + ' · ' + secondSellerName, exact: true})).toBeVisible();
      await expect(overlappingGoal).toHaveCount(0);
      await managerPage.getByRole('button', {name: 'حذف فیلتر مقایسه'}).click();
      await expect(overlappingGoal).toBeVisible();

      await sellerPage.reload();
      await sellerPage.getByRole('button', {name: 'اهداف بازه‌ای'}).click();
      const personalGoal = sellerPage.getByRole('group', {name: indicatorLabel + ' · ' + sellerName, exact: true});
      await expect(personalGoal).toContainText('۳ مورد');
      await expect(sellerPage.getByRole('group', {name: renamed + ' · ' + sellerName, exact: true})).toContainText('۵ مورد');
      await expect(sellerPage.getByRole('group', {name: indicatorLabel + ' · ' + secondSellerName, exact: true})).toHaveCount(0);
      await expect(sellerPage.getByRole('button', {name: 'هدف جدید'})).toHaveCount(0);
      await sellerPage.getByRole('button', {name: /^پیشرفت اهداف فروش/}).click();
      const progress = sellerPage.getByRole('region', {name: /^اهداف فروش/});
      await progress.getByRole('button', {name: 'شاخص بعدی · وصول نقدی'}).click();
      await progress.getByRole('button', {name: /^شاخص بعدی · شمار قرارداد آزمون/}).click();
      await expect(progress).toHaveAccessibleName(/تا/);
      await assertNoHorizontalOverflow(sellerPage);
      await sellerPage.getByRole('button', {name: /^پیشرفت اهداف فروش/}).click();
      await personalGoal.getByRole('button', {name: 'ریز عملکرد و سابقه'}).click();
      const history = sellerPage.getByRole('dialog', {name: indicatorLabel, exact: true});
      const revisions = history.getByRole('list').filter({ hasText: '۳ مورد' }).getByRole('listitem');
      await expect(revisions).toHaveCount(2);
      await expect(revisions.nth(0)).toContainText('۳ مورد');
      await expect(revisions.nth(1)).toContainText('۲ مورد');
      await sellerPage.keyboard.press('Escape');

      await overlappingGoal.getByRole('button', {name: 'بایگانی هدف'}).click();
      const archive = managerPage.getByRole('dialog', {name: 'بایگانی هدف'});
      await expect(archive.getByText(/سابقه آن حفظ می‌شود/)).toBeVisible();
      await archive.getByRole('button', {name: 'بایگانی هدف'}).click();
      await expect(overlappingGoal).toHaveCount(0);
      await managerPage.getByRole('checkbox', {name: 'نمایش هدف‌های بایگانی‌شده'}).check();
      await expect(overlappingGoal).toContainText('بایگانی');
      await expect(overlappingGoal.getByRole('button', {name: 'ویرایش مقدار هدف'})).toHaveCount(0);
      await managerPage.getByRole('button', {name: /^شاخص‌ها/}).click();
      await managerPage.getByRole('button', {name: 'بایگانی شاخص'}).click();
      await managerPage.getByRole('dialog', {name: 'بایگانی شاخص'}).getByRole('button', {name: 'بایگانی شاخص'}).click();
      await expect(managerPage.getByRole('button', {name: 'هدف جدید'})).toHaveCount(0);
      await expect(sellerGoal).toContainText('نسخه شاخص ۱');
    });
  } finally { await context.close(); }
});

test('a Sales manager assigns the customer cash collection template to a custom period', async ({page, browser, baseURL}) => {
  const context = await browser.newContext({baseURL, locale: 'fa-IR', timezoneId: 'Asia/Tehran'});
  try {
    await runCommitmentsJourney(page, await context.newPage(), async ({managerPage, sellerName, indicatorLabel}) => {
      await managerPage.getByRole('button', {name: 'اهداف بازه‌ای'}).click();
      await managerPage.getByRole('button', {name: 'شاخص جدید'}).click();
      const indicator = managerPage.getByRole('dialog', {name: 'شاخص جدید'});
      await indicator.getByLabel('نام شاخص').fill(indicatorLabel);
      await select(managerPage, 'الگوی شاخص', 'دریافت نقدی از مشتریان');
      await expect(indicator.getByText(/حداقل.*تومان/)).toBeVisible();
      await indicator.getByRole('button', {name: 'ثبت شاخص'}).click();
      await expect(indicator).toHaveCount(0);

      await managerPage.getByRole('button', {name: 'هدف جدید'}).click();
      const goal = managerPage.getByRole('dialog', {name: 'هدف جدید'});
      await select(managerPage, 'شاخص هدف', indicatorLabel);
      await chooseGoalDate(managerPage, 'شروع بازه');
      await chooseGoalDate(managerPage, 'پایان بازه', true);
      await goal.getByRole('checkbox', {name: sellerName}).check();
      await goal.getByRole('textbox', {name: 'هدف · ' + sellerName, exact: true}).fill('۵۰۰۰');
      await goal.getByRole('button', {name: 'بررسی هدف‌ها'}).click();
      await goal.getByRole('button', {name: 'ثبت هدف‌ها'}).click();
      await expect(goal).toHaveCount(0);
      const saved = managerPage.getByRole('group', {name: indicatorLabel + ' · ' + sellerName, exact: true});
      await expect(saved.getByText('۵٬۰۰۰ تومان', {exact: true}).first()).toBeVisible();
      await expect(saved.getByText('۰ تومان', {exact: true})).toBeVisible();
    });
  } finally { await context.close(); }
});

test('target editing respects percentage caps, growth and decimal precision', async ({page}) => {
  const cases = [
    {templateKey: 'COLLECTION_RATE', unit: 'PERCENT', valid: ['100.000', '0.0100'], invalid: ['100.01', '99.001', '0.000']},
    {templateKey: 'SALES_REALIZATION_COUNT_GROWTH', unit: 'PERCENT', valid: ['125.7500'], invalid: ['125.751']},
    {templateKey: 'FINALIZED_PRODUCT_QUANTITY_M2', unit: 'M2', valid: ['0.000000000001'], invalid: ['0.0000000000010']},
  ];
  await loginAsAdmin(page);
  await page.route('**/configurable/catalog*', route => route.fulfill({json: {
    data: {canManage: true, sellers: [], indicators: [], templates: []},
  }}));
  await page.route('**/configurable/goals?*', route => route.fulfill({json: {data: {
    goals: cases.map(({templateKey, unit}) => ({
      id: templateKey, label: templateKey, templateKey, unit, direction: 'AT_LEAST', editable: true, archived: false,
      sellerName: 'فروشنده', target: '1', actual: null, percentage: null, remaining: null,
      indicatorVersion: 1, version: 1, startsOn: '2026-01-01', endsOn: '2099-12-31',
    })),
  }}}));
  await page.goto('/dashboard/sales/commitments');
  await page.getByRole('button', {name: 'اهداف بازه‌ای'}).click();
  for (const {templateKey, valid, invalid} of cases) {
    await page.getByRole('group', {name: templateKey + ' · فروشنده', exact: true})
      .getByRole('button', {name: 'ویرایش مقدار هدف'}).click();
    const editor = page.getByRole('dialog', {name: 'ویرایش مقدار هدف'});
    const target = editor.getByLabel('مقدار هدف');
    const save = editor.getByRole('button', {name: 'ثبت تغییر'});
    for (const value of invalid) {
      await target.fill(value);
      await expect(save, value).toBeDisabled();
    }
    for (const value of valid) {
      await target.fill(value);
      await expect(save, value).toBeEnabled();
    }
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
  }
});
