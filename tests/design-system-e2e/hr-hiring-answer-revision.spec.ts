import { expect, test, type Locator, type Page } from '@playwright/test';
import { loginAsAdmin, setTheme } from './support/design-system';

const viewports = [{ width: 373, height: 854 }, { width: 1440, height: 900 }];

async function checkDialogGeometry(page: Page, dialog: Locator) {
  const size = page.viewportSize()!;
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(size.width + 1);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(size.height + 1);
  await expect.poll(() => dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
}

test('recruitment filter toolbar and portal fit the reported phone and a laptop in both themes', async ({ page }, testInfo) => {
  await loginAsAdmin(page);
  await page.goto('/dashboard/sales/products');
  await page.getByRole('button', { name: 'سایر عملیات', exact: true }).first().click();
  await page.getByRole('button', { name: 'حذف', exact: true }).first().click();
  const sales = page.getByRole('dialog', { name: 'تأیید حذف محصول' });
  await expect(sales).toBeVisible();

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await checkDialogGeometry(page, sales);
      await sales.screenshot({ path: testInfo.outputPath(`sales-${viewport.width}-${theme}.png`) });
    }
  }
  const salesMaterial = await sales.locator('xpath=..').getAttribute('data-erp-material');

  await page.route(/\/api\/hr-hiring\/applications(?:\?|$)/, route => route.fulfill({ json: { data: [{
    id: 'queue-fixture', candidate: { firstName: 'متقاضی', lastName: 'آزمایشی', mobile: '09000000001' },
    position: { title: 'جایگاه آزمون' }, stage: 'APPLIED',
  }] } }));
  await page.goto('/dashboard/hr/hiring');
  const search = page.getByRole('searchbox', { name: 'جست‌وجوی پرونده‌های متقاضیان' });
  const button = page.getByRole('button', { name: 'فیلترها', exact: true });
  const dialog = page.getByRole('dialog', { name: 'فیلترهای صف جذب' });

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await expect(search).toBeVisible();
      const bounds = (await search.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
      await expect(page.getByRole('link', { name: 'متقاضی آزمایشی' })).toBeVisible();
      await button.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`queue-${viewport.width}-${theme}.png`) });
      await button.click();
      await expect(dialog).toBeVisible();
      if (salesMaterial) await expect(dialog.locator('xpath=..')).toHaveAttribute('data-erp-material', salesMaterial);
      await checkDialogGeometry(page, dialog);
      await dialog.screenshot({ path: testInfo.outputPath(`filters-${viewport.width}-${theme}.png`) });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }
  }

  await button.click();
  await dialog.getByRole('combobox', { name: 'نیاز به اقدام' }).click();
  await page.getByRole('option', { name: 'مسدود', exact: true }).click();
  await expect(page).not.toHaveURL(/attention=BLOCKED/);
  await dialog.getByRole('button', { name: 'اعمال فیلتر' }).click();
  await expect(page).toHaveURL(/attention=BLOCKED/);
  await expect(dialog).toBeHidden();
  await button.click();
  await expect(dialog.getByRole('combobox', { name: 'نیاز به اقدام' })).toContainText('مسدود');
  await dialog.getByRole('button', { name: 'پاک‌کردن فیلترها' }).click();
  await expect(page).not.toHaveURL(/attention=/);
});

test('one saved interview answer opens prefilled and saves a revision without draft calls', async ({ page }, testInfo) => {
  await loginAsAdmin(page);
  const permissions = ['MANAGE_RECRUITMENT_CASE', 'VIEW_INITIAL_INTERVIEW_REPORT', 'RECORD_INITIAL_INTERVIEW'];
  await page.route('**/api/hr-hiring/me/action-permissions', route => route.fulfill({ json: { data: permissions } }));

  const phaseId = 'INITIAL_HR_REVIEW';
  const id = 'answer-revision-fixture';
  const titles = ['ارزش‌های محیط کار مطلوب', 'ارزش قابل ایجاد برای سازمان'];
  const original = 'پیشرفت محیط سازمانی و استقبال از ایده‌های جدبد';
  const corrected = 'پیشرفت محیط سازمانی و استقبال از ایده‌های جدید';
  const unchanged = 'مسئولیت‌پذیری و تعهد به کار';
  const personalityTitle = 'نتایج آزمون‌های DISC، BIG FIVE و EQ';
  const evidenceJson = {
    schemaVersion: 2, criteriaTemplateVersion: 1, customCriteria: [],
    criteriaSnapshot: [
      ...titles.map((title, index) => ({
        stableId: `criterion-${index}`, title, answerType: 'TEXT', order: index + 1, isActive: true, allowUnassessed: false,
      })),
      { stableId: 'personality', title: personalityTitle, answerType: 'PERSONALITY_TEST_SUMMARY', order: 3, isActive: true, allowUnassessed: false },
    ],
    state: {
      answers: {
        'criterion-0': { text: original },
        'criterion-1': { text: unchanged },
        personality: { personalityTestSummary: { discResult: 'Di', discNotProvided: false, bigFiveResult: '', eqResult: 'خلاصه آزمایشی' } },
      },
      decision: 'POSITIVE', decisionReason: 'جمع‌بندی آزمایشی ثبت شده',
    },
  };
  const lastDecision = { kind: 'HR_INTERVIEW', version: 3, outcome: 'POSITIVE', explanation: evidenceJson.state.decisionReason, evidenceJson };
  let decisions = [lastDecision];
  let draftRequests = 0;
  let revisionRequests = 0;

  await page.route(`**/api/hr-hiring/applications/${id}/initial-interview/draft`, route => {
    draftRequests += 1;
    return route.abort();
  });
  await page.route(`**/api/hr-hiring/applications/${id}`, route => route.fulfill({ json: { data: {
    id, candidate: { firstName: 'پرونده', lastName: 'آزمایشی', mobile: '09000000002' },
    position: { title: 'جایگاه آزمون' }, stage: 'APPLIED', initialInterviewDraft: null,
    hiringDecisions: decisions,
    lifecycle: { currentPhaseId: phaseId, currentPhaseNumber: 1, totalPhases: 1, terminal: false, phases: [{
      id: phaseId, title: 'بررسی اولیه منابع انسانی', number: 1, status: 'ACTION_REQUIRED',
      blockers: [], requiredComplete: 1, requiredTotal: 2, primaryAction: null, secondaryActions: [],
    }] },
  } } }));
  await page.route(`**/api/hr-hiring/applications/${id}/decisions/HR_INTERVIEW`, route => {
    revisionRequests += 1;
    const { answerRevision, outcome } = route.request().postDataJSON();
    expect(outcome).toBe('POSITIVE');
    expect(answerRevision).toMatchObject({ criterionId: 'criterion-0', expectedVersion: 3, answer: { text: corrected } });
    const updated = structuredClone(lastDecision);
    updated.version += 1;
    updated.evidenceJson.state.answers['criterion-0'].text = answerRevision.answer.text;
    decisions = [updated, lastDecision];
    return route.fulfill({ status: 201, json: { data: updated } });
  });

  await page.goto(`/dashboard/hr/hiring/${id}?phase=${phaseId}`);
  const edit = page.getByText(original, { exact: true }).locator('..')
    .getByRole('button', { name: 'ویرایش پاسخ', exact: true });
  const dialog = page.getByRole('dialog', { name: 'ویرایش پاسخ مصاحبه', exact: true });
  const answer = dialog.getByPlaceholder('پاسخ متقاضی را ثبت کنید');
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await edit.click();
      await expect(answer).toHaveValue(original);
      await expect(dialog.getByRole('button', { name: 'ذخیره اصلاح' })).toBeDisabled();
      await checkDialogGeometry(page, dialog);
      await dialog.screenshot({ path: testInfo.outputPath(`edit-${viewport.width}-${theme}.png`) });
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      await page.getByText(personalityTitle, { exact: false }).locator('..')
        .getByRole('button', { name: 'ویرایش پاسخ', exact: true }).click();
      await expect(dialog.getByRole('textbox', { name: 'تیپ شخصیتی DISC' })).toHaveValue('Di');
      await expect(dialog.getByRole('textbox', { name: 'خلاصه نتیجه EQ (اختیاری)' })).toHaveValue('خلاصه آزمایشی');
      await checkDialogGeometry(page, dialog);
      await dialog.screenshot({ path: testInfo.outputPath(`edit-personality-${viewport.width}-${theme}.png`) });
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
  }

  await edit.click();
  await answer.fill(corrected);
  await dialog.getByRole('button', { name: 'ذخیره اصلاح' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(corrected, { exact: true })).toBeVisible();
  await expect(page.getByText(unchanged, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'نمایش نسخه‌های قبلی' }).click();
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  expect(revisionRequests).toBe(1);
  expect(draftRequests).toBe(0);
});
