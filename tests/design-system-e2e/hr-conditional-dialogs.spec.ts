import { expect, test, type Locator, type Page } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';
import { captureDialog } from './support/dialog-review';

test.use({ actionTimeout: 10_000 });

async function startReadOnlyReview(page: Page) {
  await loginAsAdmin(page);
  await page.route('**/api/**', route =>
    ['GET', 'HEAD', 'OPTIONS'].includes(route.request().method()) ? route.continue() : route.abort());
}

function dialogNamed(page: Page, name: string) {
  return page.getByRole('dialog', { name, exact: true });
}

async function closeDialog(page: Page, dialog: Locator) {
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

test('recruitment decisions, resend and dirty invitation dialogs fit both viewports and themes', async ({ page }, testInfo) => {
  await startReadOnlyReview(page);
  await page.route('**/api/hr/authorization/me', route => route.fulfill({ json: { data: { actionPermissionCodes: ['MANAGE_RECRUITMENT_CASE'] } } }));
  const decision = { version: 2, outcome: 'POSITIVE', explanation: 'در جلسهٔ آزمایشی، تجربه و شرایط جایگاه با توضیح کامل بررسی شد.' };
  await page.route(/\/api\/hr-hiring\/applications(?:\?|$)/, route => route.fulfill({ json: { data: [{
    id: 'dialog-applicant', candidate: { firstName: 'متقاضی', lastName: 'آزمایشی' }, stage: 'APPLIED', position: { title: 'جایگاه آزمون' },
    updatedAt: '2026-12-13T10:00:00Z', decisionDetailsVisible: true,
    decisions: { HR_INTERVIEW: decision }, decisionHistory: { HR_INTERVIEW: [{ ...decision, version: 1 }, decision] },
  }] } }));
  await page.goto('/dashboard/hr/hiring');
  await page.getByRole('button', { name: 'مثبت', exact: true }).click();
  const decisionDialog = dialogNamed(page, 'شرح تصمیم پرونده');
  await expect(decisionDialog.getByText('سابقه نسخه‌ها')).toBeVisible();
  await expect(decisionDialog.getByRole('heading', { name: 'شرح تصمیم پرونده', exact: true })).toHaveCount(1);
  await expect(decisionDialog.getByRole('button', { name: 'بستن', exact: true })).toHaveCount(1);
  await captureDialog(page, decisionDialog, testInfo, 'decision-history');
  await closeDialog(page, decisionDialog);

  await page.getByRole('button', { name: 'سایر عملیات', exact: true }).first().click();
  await page.getByRole('button', { name: 'ارسال مجدد دعوت', exact: true }).click();
  const resend = dialogNamed(page, 'ارسال دوباره دعوت‌نامه');
  await captureDialog(page, resend, testInfo, 'invitation-resend');
  await closeDialog(page, resend);

  await page.getByRole('button', { name: 'ایجاد متقاضی', exact: true }).click();
  const create = dialogNamed(page, 'ایجاد متقاضی و ارسال دعوت');
  await create.getByPlaceholder('نام', { exact: true }).fill('متقاضی آزمایشی');
  await page.keyboard.press('Escape');
  const discard = dialogNamed(page, 'صرف‌نظر از اطلاعات واردشده؟');
  await captureDialog(page, discard, testInfo, 'invitation-discard');
  await discard.getByRole('button', { name: 'ادامه ویرایش' }).click();
  await expect(create.getByPlaceholder('نام', { exact: true })).toHaveValue('متقاضی آزمایشی');
});

test('interview publication and draft navigation warnings fit both viewports and themes', async ({ page }, testInfo) => {
  await startReadOnlyReview(page);
  await page.route('**/api/hr-hiring/interview-criteria', route => route.fulfill({ json: { data: {
    version: 3, canManage: true, criteriaJson: [{ stableId: 'criterion', title: 'همکاری تیمی', description: null, answerType: 'TEXT', isActive: true }],
  } } }));
  await page.goto('/dashboard/hr/interview-criteria');
  await page.getByRole('textbox', { name: 'عنوان معیار ۱' }).fill('همکاری تیمی در موقعیت‌های دشوار');
  await page.getByRole('button', { name: 'انتشار نسخه جدید' }).click();
  const preview = dialogNamed(page, 'مرور پیش از انتشار');
  await captureDialog(page, preview, testInfo, 'criteria-publication');
  await closeDialog(page, preview);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('link', { name: 'داشبورد منابع انسانی', exact: true }).first().click();
  const leave = dialogNamed(page, 'تغییرات منتشرنشده');
  await captureDialog(page, leave, testInfo, 'criteria-unsaved');
  await closeDialog(page, leave);
  await expect(page.getByRole('textbox', { name: 'عنوان معیار ۱' })).toHaveValue('همکاری تیمی در موقعیت‌های دشوار');
});

test('migration reviewer sees the permitted result and required evidence at both widths and themes', async ({ page }, testInfo) => {
  await startReadOnlyReview(page);
  await page.route(/\/api\/hr\/migration\/reconciliation(?:\?|$)/, route => route.fulfill({ json: { data: {
    matchingCount: 1, records: [{ id: 'review-row', sourceId: 'review-fixture', sourceType: 'PERSONNEL',
      primaryState: 'NEUTRAL_HISTORY', attentionFlags: ['POSSIBLE_DUPLICATE_IDENTITY'], cutoverBlocker: true,
      stateVersion: 2, classifiedAt: '2026-12-13T10:00:00Z' }],
  } } }));
  await page.goto('/dashboard/hr/migration/reconciliation');
  await page.getByRole('button', { name: 'ثبت نتیجه بازبینی', exact: true }).click();
  const review = dialogNamed(page, 'ثبت نتیجه بازبینی');
  await expect(review.getByLabel('دلیل و شاهد')).toBeVisible();
  await captureDialog(page, review, testInfo, 'migration-review');
  await closeDialog(page, review);
});

test('archive, restore and permanent deletion safeguards stay within the viewport', async ({ page }, testInfo) => {
  await startReadOnlyReview(page);
  const name = 'پرسنل آزمایشی با نام خانوادگی بلند';
  await page.route(/\/api\/hr\/personnel(?:\?|$)/, route => {
    const archived = new URL(route.request().url()).searchParams.get('archived') === 'true';
    return route.fulfill({ json: { data: [{
      id: 'retention-fixture', firstName: 'پرسنل آزمایشی', lastName: 'با نام خانوادگی بلند',
      archivedAt: archived ? '2026-12-10T09:00:00Z' : null,
      employeeNumber: 'QA-284', hrEmploymentRelationships: [],
      retentionCapabilities: { canArchive: !archived, canRestore: archived, canPermanentlyDelete: true },
    }], meta: { page: 1, total: 1, totalPages: 1 } } });
  });
  await page.route('**/api/hr/personnel/retention-fixture/deletion-preview', route => route.fulfill({
    json: { data: { displayName: name, fingerprint: 'qa-preview-fingerprint', counts: { PersonnelRecords: 3, AttendanceRecords: 11 },
      totalFiles: 2, backupNotice: 'نسخهٔ پشتیبان طبق قواعد نگهداری حفظ می‌شود.' } },
  }));
  await page.goto('/dashboard/hr/personnel?focus=retention-fixture');
  const profile = dialogNamed(page, 'پروندهٔ پرسنل');
  await profile.getByRole('button', { name: 'بایگانی', exact: true }).click();
  const archive = dialogNamed(page, 'بایگانی پرسنل');
  await captureDialog(page, archive, testInfo, 'personnel-archive');
  await closeDialog(page, archive);

  await profile.getByRole('button', { name: 'حذف دائمی', exact: true }).click();
  const deletion = dialogNamed(page, 'حذف دائمی شخص و همه سوابق مرتبط');
  await expect(deletion).toContainText(name);
  await captureDialog(page, deletion, testInfo, 'personnel-deletion');
  await closeDialog(page, deletion);

  await page.goto('/dashboard/hr/personnel?view=archived&focus=retention-fixture');
  await profile.getByRole('button', { name: 'بازیابی از بایگانی', exact: true }).click();
  const restore = dialogNamed(page, 'بازیابی پرسنل از بایگانی');
  await captureDialog(page, restore, testInfo, 'personnel-restore');
  await closeDialog(page, restore);
});

test('conditional duty confirmations retain the same modal presentation as Sales', async ({ page }, testInfo) => {
  await startReadOnlyReview(page);
  await page.goto('/dashboard/sales/products');
  const more = page.getByRole('button', { name: 'سایر عملیات', exact: true }).first();
  const salesDelete = page.getByRole('button', { name: 'حذف', exact: true }).first();
  await more.click();
  await salesDelete.click();
  const salesDialog = dialogNamed(page, 'تأیید حذف محصول');
  const salesPresentation = await salesDialog.locator('xpath=..').getAttribute('data-erp-material');
  await captureDialog(page, salesDialog, testInfo, 'sales-delete-reference');
  await closeDialog(page, salesDialog);

  const base = {
    workspace: 'hr', status: 'OPEN', sourceActionCode: 'QA_REVIEW', sourceVersion: 2, envelopeVersion: 3,
    dueAtDisplay: '۲۲ آذر ۱۴۰۵', overdue: false, fields: { title: 'وظیفهٔ آزمایشی' },
    evidence: [], history: [], allowedActionCodes: [], accessProvenance: [],
    createdAt: '2026-12-13T10:00:00Z', updatedAt: '2026-12-13T10:00:00Z',
  };
  await page.route('**/api/duties/workspaces/hr/duties/review-claim', route => route.fulfill({ json: { data: {
    ...base, id: 'review-claim', access: 'AVAILABLE', claimRequiresReason: true, canReassign: false,
  } } }));
  await page.route('**/api/duties/workspaces/hr/duties/review-reassign', route => route.fulfill({ json: { data: {
    ...base, id: 'review-reassign', access: 'MANAGER_TRIAGE', canReassign: true,
  } } }));
  await page.route('**/api/duties/workspaces/hr/duties/review-reassign/eligible-assignees', route => route.fulfill({ json: { data: [
    { id: 'review-staff', displayName: 'کارشناس آزمایشی عملیات منابع انسانی', username: 'qa-operator' },
  ] } }));
  await page.goto('/dashboard/hr/duties/review-claim');
  await page.getByRole('button', { name: 'دریافت با دسترسی مدیر سیستم', exact: true }).click();
  const claim = dialogNamed(page, 'دریافت با دسترسی مدیر سیستم');
  await expect(claim.locator('xpath=..')).toHaveAttribute('data-erp-material', salesPresentation!);
  await expect(claim.getByRole('button', { name: 'ثبت دلیل و دریافت' })).toBeDisabled();
  await captureDialog(page, claim, testInfo, 'duty-manager-claim');
  await closeDialog(page, claim);

  await page.goto('/dashboard/hr/duties/review-reassign');
  await page.getByRole('combobox', { name: 'مسئول جدید' }).click();
  await page.getByRole('option', { name: /کارشناس آزمایشی/ }).click();
  await page.getByRole('textbox', { name: 'دلیل واگذاری' }).fill('واگذاری آزمایشی برای بررسی ظرفیت، بدون ثبت نهایی');
  await page.getByRole('button', { name: 'واگذاری مجدد', exact: true }).click();
  const reassign = dialogNamed(page, 'تأیید انتقال مسئولیت');
  await expect(reassign).toContainText('کارشناس آزمایشی');
  await captureDialog(page, reassign, testInfo, 'duty-reassign');
  await closeDialog(page, reassign);
});

test('hiring case archive, restore and permanent deletion display separate audit safeguards', async ({ page }, testInfo) => {
  await startReadOnlyReview(page);
  await page.goto('/dashboard/hr/hiring');
  const caseLink = page.locator('a[data-hiring-case]:visible').first();
  const responsePromise = page.waitForResponse(response =>
    response.request().method() === 'GET' && /\/api\/hr-hiring\/applications\/[^/?]+(?:\?|$)/.test(response.url()));
  await caseLink.click();
  const response = await responsePromise;
  const { data } = await response.json();
  const url = new URL(response.url());
  const currentPath = page.url();
  let archived = false;
  const phases = [...data.lifecycle.phases];
  if (!phases.some(phase => phase.id === 'FORMAL_ASSESSMENTS')) {
    phases.push({ ...phases[0], id: 'FORMAL_ASSESSMENTS', number: 3, title: 'ارزیابی‌های رسمی اختیاری' });
    phases.sort((left, right) => left.number - right.number);
  }
  await page.route('**/api/hr-hiring/me/action-permissions', route => route.fulfill({ json: { data: [
    'MANAGE_RECRUITMENT_CASE', 'VIEW_COMPANY_EVALUATION_RESULTS',
    'MANAGE_COMPANY_EVALUATION_PLAN', 'VIEW_FORMAL_ASSESSMENT_RESULTS',
  ] } }));
  await page.route(candidate => candidate.pathname === url.pathname + '/company-evaluations', route => route.fulfill({
    json: { data: [{ id: 'qa-evaluation', type: 'MANAGEMENT_INTERVIEW', occurrenceNumber: 1, status: 'PLANNED' }] },
  }));
  await page.route(candidate => candidate.pathname === url.pathname + '/company-evaluations/eligible-personnel', route => route.fulfill({
    json: { data: [] },
  }));
  await page.route(candidate => candidate.pathname === url.pathname, route => route.fulfill({ json: { data: {
    ...data, lifecycle: { ...data.lifecycle, phases, totalPhases: phases.length },
    formalAssessmentPlans: [{ id: 'qa-plan', status: 'ACTIVE', version: 1, selections: [], results: [{
      id: 'qa-result', assessmentKind: 'EQ', resultVersion: 1, status: 'COMPLETED', resultJson: { score: 85 },
    }] }],
    candidate: { ...data.candidate, firstName: 'متقاضی', lastName: 'آزمایشی نگهداری' },
    archivedAt: archived ? '2026-12-10T09:00:00Z' : null,
    readOnlyArchived: archived,
    retentionCapabilities: { canArchive: !archived, canRestore: archived, canPermanentlyDelete: true },
  } } }));
  await page.route(candidate => candidate.pathname === url.pathname + '/deletion-preview', route => route.fulfill({
    json: { data: { displayName: 'متقاضی آزمایشی نگهداری', fingerprint: 'qa-hiring-preview', counts: { invitations: 2, hiringDecisions: 3 } } },
  }));
  await page.route(candidate => candidate.pathname === url.pathname + '/overview', route => route.fulfill({
    json: { data: { candidateName: 'متقاضی آزمایشی نگهداری', stage: 'CLOSED', outcome: 'REJECTED',
      position: { title: 'جایگاه آزمون' }, informationGroups: [] } },
  }));
  await page.route(candidate => candidate.pathname === url.pathname + '/closure-summary', route => route.fulfill({
    json: { data: { available: true, outcome: 'REJECTED', previousStage: 'APPLIED',
      closedBy: 'بازبین آزمایشی', closedAt: '2026-12-10T09:00:00Z',
      explanation: 'شرح آزمایشی تصمیم و شواهد بررسی پروندهٔ استخدام' } },
  }));
  await page.goto(currentPath);
  await page.getByRole('button', { name: 'جزئیات پایان پرونده', exact: true }).click();
  const closure = dialogNamed(page, 'جزئیات پایان پرونده');
  await captureDialog(page, closure, testInfo, 'hiring-case-closure');
  await closeDialog(page, closure);
  await page.getByRole('button', { name: 'بایگانی', exact: true }).click();
  const archive = dialogNamed(page, 'بایگانی پرونده متقاضی');
  await captureDialog(page, archive, testInfo, 'hiring-case-archive');
  await closeDialog(page, archive);

  await page.getByRole('button', { name: 'حذف دائمی', exact: true }).click();
  const deleteCase = dialogNamed(page, 'حذف دائمی پرونده متقاضی');
  await expect(deleteCase).toContainText('متقاضی آزمایشی نگهداری');
  await captureDialog(page, deleteCase, testInfo, 'hiring-case-delete');
  await closeDialog(page, deleteCase);

  const phaseUrl = new URL(currentPath);
  phaseUrl.searchParams.set('phase', 'COMPANY_EVALUATION_PLAN');
  await page.goto(phaseUrl.href);
  await page.getByRole('button', { name: 'لغو ارزیابی', exact: true }).click();
  const cancel = dialogNamed(page, 'لغو ارزیابی');
  await captureDialog(page, cancel, testInfo, 'hiring-assessment-cancel');
  await closeDialog(page, cancel);

  phaseUrl.searchParams.set('phase', 'FORMAL_ASSESSMENTS');
  await page.goto(phaseUrl.href);
  await page.getByRole('button', { name: /EQ .*نسخه/ }).click();
  const history = page.getByRole('dialog', { name: /تاریخچه EQ/ });
  await captureDialog(page, history, testInfo, 'hiring-assessment-history');
  await closeDialog(page, history);

  archived = true;
  await page.goto(currentPath);
  await page.getByRole('button', { name: 'بازیابی از بایگانی', exact: true }).click();
  const restore = dialogNamed(page, 'بازیابی پرونده از بایگانی');
  await captureDialog(page, restore, testInfo, 'hiring-case-restore');
  await closeDialog(page, restore);
});

test('device comparison mode and receiver credential dialogs work without a physical reader', async ({ page }, testInfo) => {
  await startReadOnlyReview(page);
  await page.route(/\/api\/attendance-device\/state(?:\?|$)/, route => route.fulfill({ json: { data: {
    capabilities: { manage: true, review: false },
    terminals: [{ id: 'terminal-dialog-qa', name: 'دستگاه آزمایشی', mode: 'ACTIVE', mappings: [],
      activatedAt: '2026-12-10T09:00:00Z', lastSeenAt: null, lastReadAt: null, lastReceivedAt: null }],
    punches: [], intervals: [], pendingIntervalsCount: 0, reviewCount: 0, personnel: [], assignees: [], handovers: [],
  } } }));
  await page.route('**/api/attendance-device/terminals', route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ name: 'دستگاه آزمایشی تازه' });
    return route.fulfill({ json: { data: { token: 'fixture-only-not-a-real-credential' } } });
  });
  await page.goto('/dashboard/hr/attendance-devices');
  await page.getByRole('button', { name: 'دریافت مقایسه‌ای', exact: true }).click();
  const comparison = dialogNamed(page, 'دریافت مقایسه‌ای');
  await expect(comparison.getByRole('button', { name: 'ثبت', exact: true })).toBeDisabled();
  await captureDialog(page, comparison, testInfo, 'device-comparison-mode');
  await closeDialog(page, comparison);

  await page.getByRole('button', { name: 'افزودن دستگاه', exact: true }).click();
  const create = dialogNamed(page, 'افزودن دستگاه');
  await create.getByRole('textbox', { name: 'نام دستگاه' }).fill('دستگاه آزمایشی تازه');
  await create.getByRole('button', { name: 'ثبت', exact: true }).click();
  const credential = dialogNamed(page, 'اعتبار دریافت‌کننده');
  await expect(credential.getByRole('textbox', { name: 'اعتبار دستگاه' })).toHaveValue('fixture-only-not-a-real-credential');
  await captureDialog(page, credential, testInfo, 'device-receiver-credential');
  await credential.getByRole('button', { name: 'ثبت کردم؛ بستن' }).click();
  await expect(credential).toBeHidden();
});

test('organization editor and deletion preview fit long RTL fixture data', async ({ page }, testInfo) => {
  await startReadOnlyReview(page);
  await page.route(/\/api\/hr\/foundation(?:\?|$)/, route => route.fulfill({ json: { data: {
    organizationalUnits: [{ id: 'unit-dialog-qa', name: 'واحد آزمایشی برنامه‌ریزی و پشتیبانی عملیات', code: 'QA-UNIT', type: 'DEPARTMENT', isActive: true }],
    jobs: [], positions: [], workplaces: [], costCenters: [],
    capabilities: { canEditFoundation: true, canPermanentlyDeleteFoundation: true },
  } } }));
  await page.route('**/api/hr/foundation/organizational-unit/unit-dialog-qa/dependencies?*', route => route.fulfill({
    json: { data: { eligible: true, resolvable: [] } },
  }));
  await page.goto('/dashboard/hr/structure');
  await page.getByRole('button', { name: 'ویرایش', exact: true }).click();
  const edit = dialogNamed(page, 'ویرایش تعریف سازمانی');
  await captureDialog(page, edit, testInfo, 'structure-editor');
  await closeDialog(page, edit);

  await page.getByRole('button', { name: 'حذف دائمی', exact: true }).click();
  const preview = dialogNamed(page, 'پیش‌نمایش حذف دائمی');
  await expect(preview.getByLabel('کد تأیید')).toBeVisible();
  await expect(preview.getByRole('button', { name: 'حذف دائمی' })).toBeDisabled();
  await captureDialog(page, preview, testInfo, 'structure-deletion-preview');
  await closeDialog(page, preview);
});

test('driver eligibility and biometric deactivation confirmations use synthetic enrollment data', async ({ page }, testInfo) => {
  await startReadOnlyReview(page);
  let status: 'ELIGIBLE' | 'SUSPENDED' | null = 'ELIGIBLE';
  await page.route('**/api/dispatch-master-data/internal-drivers/personnel/person-dialog-qa', route => route.fulfill({ json: {
    data: {
      personnel: { firstName: 'راننده', lastName: 'آزمایشی', employeeNumber: 'QA-284' },
      driver: status ? { id: 'driver-dialog-qa', currentEligibility: { status } } : null,
      activeBiometricEnrollment: status ? { id: 'synthetic-only', templates: [] } : null,
    },
    capabilities: { canManageEligibility: true, canManageBiometricEnrollment: true },
  } }));
  const path = '/dashboard/hr/personnel/person-dialog-qa/driver-eligibility';
  await page.goto(path);
  await page.getByRole('button', { name: 'تغییر وضعیت', exact: true }).click();
  const suspend = dialogNamed(page, 'تعلیق صلاحیت رانندگی');
  await captureDialog(page, suspend, testInfo, 'eligibility-suspend');
  await closeDialog(page, suspend);

  await page.getByRole('button', { name: 'بیومتریک', exact: true }).click();
  await page.getByRole('button', { name: 'غیرفعال‌سازی', exact: true }).click();
  const deactivate = dialogNamed(page, 'غیرفعال‌سازی ثبت بیومتریک');
  await captureDialog(page, deactivate, testInfo, 'biometric-deactivation');
  await closeDialog(page, deactivate);

  status = 'SUSPENDED';
  await page.goto(path);
  await page.getByRole('button', { name: 'تغییر وضعیت', exact: true }).click();
  const restore = dialogNamed(page, 'بازگردانی صلاحیت رانندگی');
  await captureDialog(page, restore, testInfo, 'eligibility-restore');
  await closeDialog(page, restore);

  status = null;
  await page.goto(path);
  await page.getByRole('button', { name: 'تعریف راننده', exact: true }).click();
  const define = dialogNamed(page, 'تعریف راننده داخلی');
  await captureDialog(page, define, testInfo, 'eligibility-create');
  await closeDialog(page, define);
});
