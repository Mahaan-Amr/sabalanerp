import { chromium, devices, expect, test, webkit } from '@playwright/test';
import { createPartnerFixtures } from '../../packages/partner-sales-contracts/dist/testing';

for (const profile of ['Desktop Chrome', 'Pixel 5', 'iPhone 13'] as const) {
  test(`Public contract and applicant workflows in both themes on ${profile}`, async ({ baseURL }, info) => {
    const browser = profile === 'iPhone 13' ? await webkit.launch({ channel: 'webkit' }) : await chromium.launch({ channel: 'chrome' });
    try {
      for (const theme of ['light', 'dark']) {
        const page = await browser.newPage({ ...devices[profile], baseURL, locale: 'fa-IR',
          reducedMotion: theme === 'dark' ? 'reduce' : 'no-preference' });
        await page.addInitScript(value => {
          localStorage.setItem('theme', value);
          localStorage.setItem('hrApplicantTheme', value);
        }, theme);
        let rejected = false;
        const checkDialog = async (label: string) => {
          const dialog = page.getByRole('dialog');
          await expect(dialog).toBeVisible();
          const box = await dialog.boundingBox();
          const viewport = page.viewportSize()!;
          expect(box!.x).toBeGreaterThanOrEqual(-1);
          expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
          await page.screenshot({ path: info.outputPath(`${label}-${theme}.png`), animations: 'disabled' });
        };
        await page.goto('/contracts/confirm');
        await expect(page.getByRole('button', { name: 'مشاهده قرارداد', exact: true })).toBeVisible();
        await page.screenshot({ path: info.outputPath(`manual-entry-${theme}.png`) });
        const contract = createPartnerFixtures().customer;
        await page.route('**/api/public/contracts/confirm/**', route => {
          if (route.request().url().endsWith('/reject')) rejected = true;
          return route.fulfill({ json: { success: true, data: { contract, verifiedAt: null, sellerFinalized: theme === 'dark',
            decision: rejected ? 'REJECTED' : 'PENDING', banner: null, readOnly: rejected } } });
        });
        await page.goto('/contracts/confirm/public-browser-test-00000000000000001');
        await expect(page.getByRole('heading', { name: 'خلاصه قرارداد' })).toBeVisible();
        const checkLayout = async () => {
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
        };
        await checkLayout();
        await page.screenshot({ path: info.outputPath(`contract-${theme}.png`) });
        const payments = page.getByRole('button', { name: /برنامه پرداخت/ });
        await payments.click();
        await expect(payments).toHaveAttribute('aria-expanded', 'true');
        await page.getByRole('button', { name: 'رد این نسخه', exact: true }).click();
        await expect(page.getByRole('dialog')).toContainText(theme === 'dark'
          ? 'تعهد نهایی‌شده فروشنده به سبلان خودکار لغو نمی‌شود' : 'فروشنده باید نسخه را اصلاح و دوباره برای شما ارسال کند');
        await checkDialog('contract-reject');
        await page.keyboard.press('Escape');
        await expect(page.getByRole('button', { name: 'رد این نسخه', exact: true })).toBeFocused();
        await page.getByRole('button', { name: 'رد این نسخه', exact: true }).click();
        await page.getByRole('button', { name: 'بله، این نسخه رد شود' }).click();
        await expect(page.getByText('رد این نسخه توسط مشتری ثبت شده است.')).toBeVisible();

        await page.route('**/api/hr-hiring/public/**', route => {
          const isVerify = route.request().url().endsWith('/invitations/verify');
          if (isVerify) expect(route.request().postDataJSON().otp).toBe('123456');
          return route.fulfill({ json: { success: true, data: isVerify ? { session: 'qa-session' } :
            { position: { title: 'جایگاه آزمایشی' }, revision: { status: 'DRAFT', dataJson: {} } } } });
        });
        await page.goto('/apply/legacy-test');
        await expect(page).toHaveURL(/\/apply$/);
        await expect(page.getByLabel('شماره همراه')).toBeVisible();
        await page.screenshot({ path: info.outputPath(`applicant-entry-${theme}.png`) });
        await page.getByLabel('شماره همراه').fill('۰۹۱۲۰۰۰۰۰۰۱');
        await page.getByLabel('کد ورود شش‌رقمی').fill('۱۲۳۴۵۶');
        await page.getByRole('button', { name: 'تأیید و ورود' }).click();
        await expect(page.getByRole('heading', { name: 'جایگاه آزمایشی' })).toBeVisible();
        await checkLayout();
        await page.screenshot({ path: info.outputPath(`applicant-${theme}.png`) });
        await page.locator('#applicant-field-birthDate').click();
        await expect(page.getByRole('dialog')).toHaveCSS('backdrop-filter', /blur\(12px\)/);
        await checkDialog('applicant-calendar');
        await page.keyboard.press('Escape');
        const education = page.getByRole('combobox', { name: 'آخرین مقطع' });
        await education.scrollIntoViewIfNeeded();
        const fieldPosition = () => education.evaluate(el => el.getBoundingClientRect().top + window.scrollY);
        const beforeOpening = await fieldPosition();
        await education.click();
        const options = page.getByRole('listbox', { name: 'آخرین مقطع' });
        await expect(options).toHaveAttribute('data-erp-dropdown-material', 'glass');
        await expect(options).toHaveCSS('backdrop-filter', /blur\(12px\)/);
        await expect(options).toHaveCSS('animation-name', theme === 'dark' ? 'none' : 'sds-dropdown-enter');
        expect(Math.abs(await fieldPosition() - beforeOpening)).toBeLessThan(2);
        await page.screenshot({ path: info.outputPath(`applicant-select-${theme}.png`), animations: 'disabled' });
        await page.getByLabel('جستجوی گزینه‌ها').fill('سایر');
        await page.getByRole('option', { name: 'سایر' }).click();
        await expect(page.getByLabel('عنوان مقطع')).toBeVisible();
        await page.getByRole('button', { name: 'ارسال نهایی', exact: true }).click();
        await expect(page.locator('#applicant-field-firstName')).toBeFocused();
        await expect(page.locator('#applicant-field-firstName')).toBeInViewport();
        await page.getByRole('button', { name: 'خروج امن' }).click();
        await checkDialog('applicant-exit');
        await page.getByRole('button', { name: 'ادامه ویرایش' }).click();
        await expect(education).toContainText('سایر');
        await page.close();
      }
    } finally {
      await browser.close();
    }
  });
}

test('manual lookup displays the verification receipt for the reviewed contract', async ({ page }) => {
  let lookups = 0;
  let resends = 0;
  const contract = { id: 'public-qa', contractNumber: 'QA-1001', titlePersian: 'قرارداد آزمایشی',
    currency: 'تومان', totalAmount: 100, contractData: {}, customer: { firstName: 'مشتری' },
    items: [], payments: [], deliveries: [] };
  await page.route('**/api/public/contracts/confirm/**', route => {
    const operation = route.request().url().split('/').pop();
    if (operation === 'lookup') {
      expect(route.request().postDataJSON().contractNumber).toBe(contract.contractNumber);
      lookups++;
      if (lookups === 1) return route.fulfill({ status: 400, json: { error: 'قرارداد یافت نشد' } });
      return route.fulfill({ json: { success: true, data: { contract, status: 'PENDING', contractStatus: 'DRAFT' } } });
    }
    if (operation === 'resend' && ++resends === 1) return route.fulfill({ status: 400, json: { error: 'لطفاً صبر کنید' } });
    if (operation === 'verify' && route.request().postDataJSON().code !== '123456') {
      return route.fulfill({ status: 400, json: { error: 'کد تایید صحیح نیست' } });
    }
    return route.fulfill({ json: { success: true, data: { contractId: contract.id, status: 'APPROVED', verifiedAt: '2026-10-04T11:00:00Z' } } });
  });
  await page.goto('/contracts/confirm');
  await page.getByLabel('شماره قرارداد').fill(contract.contractNumber);
  await page.getByLabel('شماره تماس').fill('09120000001');
  const lookup = page.getByRole('button', { name: 'مشاهده قرارداد' });
  await lookup.click();
  await expect(page.getByText('قرارداد یافت نشد')).toBeVisible();
  await lookup.click();
  const resend = page.getByRole('button', { name: 'ارسال مجدد کد' });
  await resend.click();
  await expect(page.getByText('لطفاً صبر کنید')).toBeVisible();
  await resend.click();
  await expect(page.getByText('کد تایید دوباره ارسال شد')).toBeVisible();
  const code = page.getByLabel('کد تایید', { exact: true });
  await code.fill('000000');
  await code.press('Enter');
  await expect(page.getByText('کد تایید صحیح نیست')).toBeVisible();
  await code.fill('۱۲۳۴۵۶');
  await code.press('Enter');
  await expect(page.getByText(/تایید شده در تاریخ/)).toBeVisible();
  await expect(code).toHaveCount(0);
  expect(lookups).toBe(3);
});

test('applicant can correct only the requested field and decide a submitted offer', async ({ page }) => {
  let submitted = false;
  let accepted = false;
  let correctedCode = '';
  await page.addInitScript(() => sessionStorage.setItem('hrApplicantSession', 'qa-correction'));
  await page.route('**/api/hr-hiring/public/application**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/draft')) {
      const draft = route.request().postDataJSON();
      expect(Object.keys(draft)).toEqual(['postalCode']);
      correctedCode = draft.postalCode;
    } else if (path.endsWith('/submit')) submitted = route.request().postDataJSON().declarationAccepted;
    else if (path.endsWith('/accept')) accepted = route.request().postDataJSON().accepted;
    return route.fulfill({ json: { success: true, data: { position: { title: 'جایگاه آزمایشی' },
      revision: { status: submitted ? 'SUBMITTED' : 'DRAFT', dataJson: { postalCode: correctedCode },
        correctionFieldsJson: ['postalCode'], correctionDetailsJson: [{ fieldKey: 'postalCode', label: 'کد پستی', explanation: 'نشانی جدید' }] },
      compensation: submitted ? { componentsJson: [], totalRials: 10000000, candidateDecision: accepted ? 'ACCEPTED' : null } : undefined } } });
  });
  await page.goto('/apply');
  await expect(page.locator('#applicant-field-firstName')).toBeDisabled();
  await page.getByLabel('کد پستی — نشانی جدید').fill('۱۲۳۴۵۶۷۸۹۰');
  await page.getByRole('button', { name: 'ذخیره پیش‌نویس', exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByText('پیش‌نویس اصلاحات ذخیره شد.')).toBeVisible();
  expect(correctedCode).toBe('1234567890');
  await page.getByLabel('صحت نسخه اصلاح‌شده را تأیید می‌کنم.').check();
  await page.getByRole('button', { name: 'ذخیره و ارسال اصلاحات' }).click();
  await expect(page.getByText('فرم نهایی ثبت شده و تا زمان درخواست اصلاح منابع انسانی قفل است.')).toBeVisible();
  await page.getByRole('combobox', { name: 'تصمیم درباره پیشنهاد همکاری' }).click();
  await page.getByRole('option', { name: 'پذیرش پیشنهاد' }).click();
  const accept = page.getByRole('button', { name: 'پذیرش پیشنهاد', exact: true });
  await expect(accept).toBeDisabled();
  await page.getByLabel('پیشنهاد همکاری را مطالعه کرده‌ام و می‌پذیرم.').check();
  await accept.click();
  await expect(page.getByText('پذیرش پیشنهاد همکاری با موفقیت ثبت شد.')).toBeVisible();
});

test('expired links and closed applicant sessions show the server outcome', async ({ page }) => {
  await page.route('**/api/public/contracts/confirm/**', route =>
    route.fulfill({ status: 400, json: { success: false, error: 'مهلت این لینک پایان یافته است' } }));
  await page.goto('/contracts/confirm/expired-browser-test-0000000000000001');
  await expect(page.getByText('مهلت این لینک پایان یافته است')).toBeVisible();
  await expect(page.getByLabel('کد تایید', { exact: true })).toHaveCount(0);
  await page.addInitScript(() => sessionStorage.setItem('hrApplicantSession', 'qa-closed'));
  await page.route('**/api/hr-hiring/public/application', route => route.fulfill({ status: 403, json: {} }));
  await page.route('**/api/hr-hiring/public/application/closed-state', route => route.fulfill({
    json: { success: true, data: { closed: true, candidateMessageCode: 'APPLICATION_HIRED' } },
  }));
  await page.goto('/apply');
  await expect(page.getByText('فرایند استخدام شما با موفقیت تکمیل شده است.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'ارسال نهایی' })).toHaveCount(0);
});

test('assessment requires a valid score and declining the offer requires a category', async ({ page }) => {
  let completed = false;
  let declined = false;
  await page.addInitScript(() => sessionStorage.setItem('hrApplicantSession', 'qa-assessment'));
  await page.route('**/api/hr-hiring/public/application**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/EQ/result')) {
      expect(route.request().postDataJSON().result.score).toBe('75');
      completed = true;
    }
    if (path.endsWith('/decline')) {
      expect(route.request().postDataJSON()).toEqual({ category: 'ROLE', note: 'شرح کار' });
      declined = true;
    }
    return route.fulfill({ json: { success: true, data: { position: { title: 'پرونده آزمایشی' },
      revision: { status: 'SUBMITTED', dataJson: {} },
      formalAssessments: { planVersion: 1, selections: [{ assessmentKind: 'EQ', completed }] },
      compensation: completed ? { componentsJson: [], totalRials: 10000000,
        candidateDecision: declined ? 'DECLINED' : null, candidateDeclineCategory: 'ROLE' } : undefined } } });
  });
  await page.goto('/apply');
  const score = page.locator('#applicant-field-assessment-EQ');
  await score.fill('۱۰۱');
  const submit = page.getByRole('button', { name: 'ثبت نهایی نتیجه' });
  await expect(submit).toBeDisabled();
  await score.fill('۷۵');
  await submit.click();
  await expect(page.getByText('تکمیل‌شده', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'تصمیم درباره پیشنهاد همکاری' }).click();
  await page.getByRole('option', { name: 'رد پیشنهاد' }).click();
  const decline = page.getByRole('button', { name: 'رد پیشنهاد', exact: true });
  await expect(decline).toBeDisabled();
  await page.getByRole('combobox', { name: 'دلیل رد پیشنهاد' }).click();
  await page.getByRole('option', { name: 'شرح نقش یا مسئولیت‌ها' }).click();
  await page.getByLabel('توضیح تکمیلی (اختیاری)').fill('شرح کار');
  await decline.click();
  await expect(page.getByText('رد پیشنهاد همکاری با موفقیت ثبت شد.')).toBeVisible();
});

test('draft rows, Rial salary and the final declaration survive a failed save', async ({ page }) => {
  let draft = { firstName: 'متقاضی', lastName: 'آزمایشی', alias: 'ندارم', birthDate: '2000-05-01', birthPlace: 'یزد',
    militaryStatus: 'پایان خدمت', fatherName: 'علی', fatherOccupation: 'بازنشسته', maritalStatus: 'SINGLE',
    address: 'نشانی آزمایشی', postalCode: '1234567890', mobile: '09120000000', homePhone: '۰۲۱۱۲۳۴۵۶۷۸', socialMedia: 'ندارم',
    nationalCode: '0013546929', educationLevel: 'BACHELOR', fieldOfStudy: 'مدیریت', graduationYear: '1402', hasSocialSecurityHistory: false,
    desiredSalary: '' };
  let saved = 0;
  let submitted = false;
  await page.addInitScript(() => sessionStorage.setItem('hrApplicantSession', 'qa-draft'));
  await page.route('**/api/hr-hiring/public/application**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/draft')) {
      if (++saved === 1) return route.fulfill({ status: 503, json: { error: 'خطای آزمایشی ذخیره' } });
      draft = route.request().postDataJSON();
    }
    if (path.endsWith('/submit')) submitted = route.request().postDataJSON().declarationAccepted;
    return route.fulfill({ json: { success: true, data: { position: { title: 'جایگاه آزمایشی' },
      revision: { status: submitted ? 'SUBMITTED' : 'DRAFT', dataJson: draft } } } });
  });
  await page.goto('/apply');
  await page.getByRole('combobox', { name: 'وضعیت تأهل' }).click();
  await page.getByRole('option', { name: 'متأهل' }).click();
  await expect(page.getByLabel('تعداد فرزندان')).toBeVisible();
  await page.getByRole('combobox', { name: 'وضعیت تأهل' }).click();
  await page.getByRole('option', { name: 'مجرد' }).click();
  const work = page.getByRole('heading', { name: 'سوابق کار حرفه‌ای' }).locator('xpath=ancestor::div[contains(@class,"sds-card")][1]');
  await work.getByRole('button', { name: 'افزودن ردیف' }).click();
  await expect(work.getByLabel('نام سازمان/شرکت')).toHaveCount(2);
  await work.getByRole('button', { name: 'حذف ردیف' }).last().click();
  await expect(work.getByLabel('نام سازمان/شرکت')).toHaveCount(1);
  const salary = page.getByRole('textbox', { name: 'حقوق پیشنهادی به ریال' });
  await salary.fill('۱۲۳۴۵۶');
  await page.getByRole('button', { name: 'ذخیره پیش‌نویس' }).click();
  await expect(page.getByText('خطای آزمایشی ذخیره')).toBeVisible();
  await expect(salary).not.toHaveValue('');
  await page.getByRole('checkbox', { name: /صحت اطلاعات فوق/ }).check();
  await page.getByRole('button', { name: 'ارسال نهایی', exact: true }).click();
  await expect(page.getByText('فرم نهایی ثبت شده و تا زمان درخواست اصلاح منابع انسانی قفل است.')).toBeVisible();
  expect(draft.homePhone).toBe('02112345678');
  expect(draft.desiredSalary).toBe('123456');
  await expect(salary).toBeDisabled();
});
