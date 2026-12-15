import { captureDialog } from './support/dialog-review';
import { expect, test, type Page } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousAxeViolations,
  assertVisibleFocus,
  loginAsAdmin,
  setViewportAndZoom,
} from './support/design-system';

const representativeCatalogManifest = {
  schemaVersion: 1,
  catalog: {
    stableKey: 'PERF_ROLE_CATALOG_E2E', versionCode: 'E2E_V1', lifecycle: 'DRAFT',
    importIdentity: 'PERF-ROLE-CATALOG:E2E:V1', contentHash: 'a'.repeat(64),
    contentHashMethod: 'SHA256_CANONICAL_JSON_EXCLUDING_CATALOG_CONTENT_HASH',
  },
  source: { provenanceCategory: 'LOCAL', asOf: '2026-09-09T00:00:00.000Z', references: ['e2e-controlled-source'], extractedFacts: true },
  review: { contentOrigin: 'COMPANY_CONTROLLED_SOURCE', status: 'BUSINESS_REVIEW_PENDING' },
  applicabilitySnapshotContract: {
    schemaVersion: 1, container: '__applicability', snapshotVersion: 'PERSONNEL_PERFORMANCE_ASSIGNMENT_FACTS_V1',
    sourceVersions: 'REQUIRED_MAP_OF_FACT_TO_STABLE_SOURCE_VERSION', effectiveAt: 'REQUIRED_ISO_TIMESTAMP', unknown: 'BLOCK',
  },
  applicabilityDictionary: [{
    fact: 'positionId', type: 'ID', operators: ['EQUALS', 'IN'], unknown: 'BLOCK',
    source: 'PERIOD_EFFECTIVE_ASSIGNMENT', sourceVersion: 'PERF_APPLICABILITY_V1',
  }],
  evidenceDictionary: [], jobs: [], positions: [],
};

const mockPolicyApi = async (page: Page, canManage = true, includeLifecycle = false) => {
  await page.route('**/api/hr/personnel-performance/**', async (route) => {
    const url = new URL(route.request().url());
    const body = url.pathname.endsWith('/capabilities')
      ? { success: true, capabilities: canManage ? { MANAGE_PERFORMANCE_POLICY: true, VIEW_PERFORMANCE_HISTORY: true } : {} }
      : url.pathname.endsWith('/owner-references') ? { success: true, references: {
          jobs: [
            { id: 'job-safe-1', title: 'کارشناس حسابداری', isActive: true },
            { id: 'job-retired-1', title: 'شغل قدیمی', isActive: false },
          ],
          positions: [{ id: 'position-safe-1', title: 'کارشناس دریافتنی', isActive: true, jobId: 'job-safe-1' }],
        } }
      : url.pathname.endsWith('/catalog-import/preview') ? { success: true, preview: {
          importIdentity: 'catalog-v1', contentHash: 'a'.repeat(64), importable: true, warnings: [],
          criterionCount: 2, templateCount: 2, reviewStatus: 'BUSINESS_REVIEW_PENDING', publicationTriggered: false,
          compositions: [{ jobReferenceCode: 'JOB-1', positionReferenceCode: 'POSITION-1', jobSharePercent: '80.00', addendumSharePercent: '20.00', basis: 'JOB_WITH_POSITION_ADDENDUM' }],
        } }
        : url.pathname.endsWith('/criteria') ? { success: true, criteria: [{
            id: 'catalog-criterion-v1', version: 1, lifecycle: 'DRAFT', conceptCode: 'CATALOG_CRITERION',
            content: { titleFa: 'معیار پیشنهادی کاتالوگ', catalogSource: { reviewStatus: 'BUSINESS_REVIEW_PENDING' } },
          }, ...(includeLifecycle ? [
            { id: 'qa-draft', version: 1, lifecycle: 'DRAFT', conceptCode: 'QA_DRAFT', content: { titleFa: 'معیار پیشنهادی آزمون' } },
            { id: 'qa-scheduled', version: 2, lifecycle: 'SCHEDULED', conceptCode: 'QA_SCHEDULED', effectiveFrom: '2027-01-03T00:00:00Z', content: { titleFa: 'معیار زمان‌بندی‌شدهٔ آزمون' } },
            { id: 'qa-active', version: 3, lifecycle: 'ACTIVE', conceptCode: 'QA_ACTIVE', effectiveFrom: '2026-10-01T00:00:00Z', content: { titleFa: 'معیار فعال آزمون' } },
          ] : [])] }
        : url.pathname.endsWith('/templates') ? { success: true, templates: [] }
          : url.pathname.endsWith('/policies') ? { success: true, policies: [] }
            : { success: true };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
};

test('performance policy administration sheets are RTL, accessible, responsive, and validation-safe', async ({ page }, testInfo) => {
  await loginAsAdmin(page);
  await mockPolicyApi(page);
  await page.goto('/dashboard/hr/personnel/performance-policies');
  await expect(page.getByRole('heading', { name: 'معیارها و سیاست‌های عملکرد' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  await page.getByRole('button', { name: 'معیار جدید' }).click();
  const criterionDialog = page.getByRole('dialog', { name: 'ساخت نسخه معیار' });
  await captureDialog(page, criterionDialog, testInfo, 'policy-criterion');
  await expect(criterionDialog).toBeVisible();
  await expect(criterionDialog.getByText('عنوان فارسی معیار الزامی است.')).toBeVisible();
  await expect(criterionDialog.getByRole('button', { name: 'ذخیره پیش‌نویس' })).toBeDisabled();
  await criterionDialog.getByRole('combobox', { name: 'واقعیت کنترل‌شده کاربردپذیری' }).selectOption('hasSafetyDuty');
  await expect(criterionDialog.getByRole('combobox', { name: 'مقدار بله/خیر' })).toHaveValue('true');
  await criterionDialog.getByRole('combobox', { name: 'واقعیت کنترل‌شده کاربردپذیری' }).selectOption('jobId');
  await criterionDialog.getByRole('combobox', { name: 'شغل مجاز' }).click();
  await expect(page.getByRole('option', { name: /کارشناس حسابداری/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /شغل قدیمی · بازنشسته\/غیرفعال/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await criterionDialog.getByRole('combobox', { name: 'واقعیت کنترل‌شده کاربردپذیری' }).selectOption('responsibilityCodes');
  await expect(criterionDialog.getByRole('textbox', { name: 'مقادیر مجاز' })).toBeVisible();
  await assertVisibleFocus(criterionDialog.getByRole('textbox', { name: 'عنوان فارسی' }));
  await assertNoSeriousAxeViolations(page);
  await setViewportAndZoom(page, { width: 390, height: 844 }, 2);
  await assertNoHorizontalOverflow(page);
  await page.keyboard.press('Escape');
  await expect(criterionDialog).toBeHidden();
  await setViewportAndZoom(page, { width: 1440, height: 900 }, 1);
  await page.getByRole('button', { name: 'ثبت تأیید کسب‌وکاری' }).click();
  const approvalDialog = page.getByRole('dialog', { name: 'تأیید کسب‌وکاری محتوای کاتالوگ' });
  await captureDialog(page, approvalDialog, testInfo, 'catalog-business-approval');
  await approvalDialog.getByRole('textbox', { name: 'دلیل قابل حسابرسی' }).fill('بازبینی کسب‌وکاری معیار پیشنهادی');
  const approvalRequest = page.waitForRequest((request) => request.method() === 'POST'
    && request.url().endsWith('/api/hr/personnel-performance/catalog-import/criteria/catalog-criterion-v1/approve'));
  await approvalDialog.getByRole('button', { name: 'ثبت تأیید' }).click();
  expect((await approvalRequest).postDataJSON()).toEqual({ reason: 'بازبینی کسب‌وکاری معیار پیشنهادی' });
  await expect(approvalDialog).toBeHidden();

  await page.getByRole('button', { name: 'الگو و افزوده' }).click();
  await page.getByRole('button', { name: 'الگوی جدید' }).click();
  const templateDialog = page.getByRole('dialog', { name: 'ساخت پیش‌نویس الگو' });
  await captureDialog(page, templateDialog, testInfo, 'policy-template');
  await templateDialog.getByRole('combobox', { name: 'شغل' }).click();
  await expect(page.getByRole('option', { name: /کارشناس حسابداری/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /شغل قدیمی · بازنشسته\/غیرفعال/ })).toBeVisible();

  await page.getByRole('option', { name: /کارشناس حسابداری/ }).click();
  await expect(templateDialog.getByText('جمع وزن دسته‌ها: ۱۰۰٪')).toBeVisible();
  await templateDialog.getByRole('button', { name: 'افزودن معیار به دسته اصلی' }).click();
  await expect(templateDialog.getByText('جمع وزن معیارهای دسته اصلی: ۱۰۰٪')).toBeVisible();
  await templateDialog.getByRole('button', { name: 'افزودن دسته وزنی' }).click();
  await expect(templateDialog.getByText('عنوان دسته الزامی است.')).toBeVisible();
  await expect(templateDialog.getByRole('button', { name: 'ساخت الگو' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(templateDialog).toBeHidden();
  await page.getByRole('button', { name: 'درون‌ریزی کاتالوگ نقش' }).click();
  const catalogDialog = page.getByRole('dialog', { name: 'پیش‌نمایش و درون‌ریزی کاتالوگ نقش' });
  await captureDialog(page, catalogDialog, testInfo, 'catalog-import');
  await expect(catalogDialog.getByText('این عملیات فقط DRAFT می‌سازد.')).toBeVisible();
  await catalogDialog.getByRole('textbox', { name: 'manifest نسخه‌دار کاتالوگ' }).fill(JSON.stringify(representativeCatalogManifest));
  const catalogPreviewRequest = page.waitForRequest((request) => request.method() === 'POST'
    && request.url().endsWith('/api/hr/personnel-performance/catalog-import/preview'));
  await catalogDialog.getByRole('button', { name: 'بررسی کاتالوگ' }).click();
  const postedCatalog = (await catalogPreviewRequest).postDataJSON() as typeof representativeCatalogManifest;
  expect(postedCatalog.schemaVersion).toBe(1);
  expect(postedCatalog.catalog.lifecycle).toBe('DRAFT');
  expect(postedCatalog.applicabilitySnapshotContract.snapshotVersion).toBe('PERSONNEL_PERFORMANCE_ASSIGNMENT_FACTS_V1');
  expect(postedCatalog.applicabilityDictionary[0]).toMatchObject({ fact: 'positionId', sourceVersion: 'PERF_APPLICABILITY_V1' });
  await expect(catalogDialog.getByText('شغل 80.00٪ · افزوده جایگاه 20.00٪')).toBeVisible();
  await expect(catalogDialog.getByRole('button', { name: 'ساخت پیش‌نویس‌ها' })).toBeEnabled();
  const catalogApplyRequest = page.waitForRequest((request) => request.method() === 'POST'
    && request.url().endsWith('/api/hr/personnel-performance/catalog-import/apply'));
  await catalogDialog.getByRole('button', { name: 'ساخت پیش‌نویس‌ها' }).click();
  expect((await catalogApplyRequest).postDataJSON()).toEqual(representativeCatalogManifest);
  await expect(catalogDialog).toBeHidden();

  await setViewportAndZoom(page, { width: 1440, height: 900 }, 1);
  await page.getByRole('button', { name: 'سیاست‌های سازمانی' }).click();
  await page.getByRole('button', { name: 'نسخه سیاست جدید' }).click();
  const policyDialog = page.getByRole('dialog', { name: 'ساخت پیش‌نویس سیاست' });
  await captureDialog(page, policyDialog, testInfo, 'policy-version');
  await expect(policyDialog.getByRole('spinbutton', { name: 'مرز پایین امتیاز' })).toHaveCount(5);
  await expect(policyDialog.getByRole('textbox', { name: 'معنای فارسی سطح' })).toHaveCount(5);
  await policyDialog.getByRole('spinbutton', { name: 'مرز پایین امتیاز' }).nth(1).fill('0');
  await expect(policyDialog.getByText('مقادیر سیاست با قواعد انتشار سازگار نیست')).toBeVisible();
  await expect(policyDialog.getByRole('button', { name: 'ساخت نسخه' })).toBeDisabled();
  await policyDialog.getByRole('spinbutton', { name: 'مرز پایین امتیاز' }).nth(1).fill('25');
  await expect(policyDialog.getByRole('button', { name: 'ساخت نسخه' })).toBeEnabled();
  const policyRequest = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/hr/personnel-performance/policies'));
  await policyDialog.getByRole('button', { name: 'ساخت نسخه' }).click();
  const postedPolicy = (await policyRequest).postDataJSON() as { content: { thresholds: Array<{ minimum: string; maximumExclusive?: string }> } };
  expect(postedPolicy.content.thresholds[0].maximumExclusive).toBe('25.000000');
  expect(postedPolicy.content.thresholds[1].minimum).toBe('25.000000');
});

test('performance policy administration hides mutation controls without its independent permission', async ({ page }) => {
  await loginAsAdmin(page);
  await mockPolicyApi(page, false);
  await page.goto('/dashboard/hr/personnel/performance-policies');
  await expect(page.getByText('مجوز مستقل مدیریت سیاست عملکرد برای این صفحه فعال نیست.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'معیار جدید' })).toHaveCount(0);
});

test('retired dashboard prototypes redirect to canonical production surfaces', async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto('/dashboard/hr/personnel/performance-analytics-prototype');
  await expect(page).toHaveURL(/\/dashboard\/hr\/personnel\/performance\/insights$/);
  await page.goto('/dashboard/hr/personnel/performance-criteria-prototype');
  await expect(page).toHaveURL(/\/dashboard\/hr\/personnel\/performance-policies$/);
  await page.goto('/dashboard/hr/personnel/performance-badge-prototype');
  await expect(page).toHaveURL(/\/dashboard\/hr\/personnel$/, { timeout: 60_000 });
});

test('criteria publication rejects a missing or non-future effective date', async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto('/prototype/performance-criteria?variant=D');
  await page.getByRole('button', { name: 'ساخت معیار جدید' }).click();
  const editor = page.getByRole('dialog', { name: 'ساخت معیار جدید' });
  await editor.getByRole('textbox', { name: 'سهم این معیار' }).fill('۳۰');
  await editor.getByRole('textbox', { name: 'توضیح امتیاز ۵' }).fill('رفتار برجسته و کاملاً قابل مشاهده');
  await editor.getByRole('button', { name: 'بررسی نهایی' }).click();
  const review = page.getByRole('dialog', { name: 'بررسی نهایی' });
  await review.getByRole('textbox', { name: 'تاریخ اثر' }).fill('');
  await review.getByRole('button', { name: 'زمان‌بندی نسخه' }).click();
  await expect(page.getByText('تاریخ اثر باید یک تاریخ معتبر در آینده باشد.')).toBeVisible();
  await expect(review).toBeVisible();
});

test('criteria version lifecycle confirmations preserve effective date and audit reason controls', async ({ page }, testInfo) => {
  await loginAsAdmin(page);
  await mockPolicyApi(page, true, true);
  await page.goto('/dashboard/hr/personnel/performance-policies');
  for (const [action, title, artifact] of [
    ['پیش‌نمایش و انتشار', 'پیش‌نمایش و زمان‌بندی انتشار', 'criterion-schedule'],
    ['لغو زمان‌بندی', 'لغو نسخه زمان‌بندی‌شده', 'criterion-cancel-schedule'],
    ['بازنشسته‌کردن', 'بازنشسته‌کردن نسخه فعال', 'criterion-retire'],
  ]) {
    await page.getByRole('button', { name: action, exact: true }).click();
    const modal = page.getByRole('dialog', { name: title, exact: true });
    await captureDialog(page, modal, testInfo, artifact);
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
  }
});
