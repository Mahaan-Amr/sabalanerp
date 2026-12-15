import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

const followUps = '/dashboard/crm/follow-ups';
const reportId = 'report-1';
const contact = {
  id: 'contact-1',
  firstName: 'آوا',
  lastName: 'رضایی',
  relationshipStage: 'IDENTIFIED',
  relationshipStageVersion: 0,
};
const reviewer = { id: 'reviewer-1', firstName: 'مدیر', lastName: 'فروش' };
const seller = { id: 'seller-1', firstName: 'سارا', lastName: 'فروشنده' };
const happenedAt = '2026-12-10T09:00:00.000Z';

test('a CRM manager applies a reviewed assessment and a seller correction returns to the queue', async ({ page }) => {
  await loginAsAdmin(page);
  const report = {
    id: reportId,
    customer: { ...contact },
    seller,
    summary: 'در جلسه دربارهٔ قیمت صحبت شد.',
    outcome: '',
    workType: '',
    communicationType: 'جلسه حضوری',
    happenedAt,
    reviewStatus: 'PENDING',
    revision: 1,
    canReview: true,
    canCorrect: true,
    canWithdraw: true,
    canApplyAssessment: true,
    attachments: [{ id: 'media-photo', name: 'site.png', mimeType: 'image/png', size: 68, kind: 'IMAGE', withdrawnAt: null }],
    corrections: [] as Array<{ id: string; revision: number; text: string; author: typeof seller; createdAt: string }>,
    reviews: [] as Array<{ id: string; revision: number; assessedStage: string; appliedToRelationship: boolean; reviewer: typeof reviewer; createdAt: string }>,
  };
  await page.route('**/api/crm/follow-ups?*', route => {
    const pending = new URL(route.request().url()).searchParams.get('review') === 'pending';
    const rows = pending && report.reviewStatus !== 'PENDING' ? [] : [report];
    return route.fulfill({ json: { success: true, data: rows, permissions: { canReview: true }, pagination: {
      page: 1, limit: 20, total: rows.length, pages: rows.length,
    } } });
  });
  await page.route(`**/api/crm/follow-ups/${reportId}`, route => route.fulfill({ json: { success: true, data: report } }));
  await page.route(`**/api/crm/follow-ups/${reportId}/attachments/media-photo`, route => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNesAAAAASUVORK5CYII=', 'base64'),
  }));
  await page.route(`**/api/crm/follow-ups/${reportId}/attachments/media-photo/withdraw`, route => {
    expect(route.request().postDataJSON()).toEqual({ reason: 'فایل مربوط به پروژه نیست.' });
    return route.fulfill({ json: { success: true, data: { withdrawnAt: happenedAt } } });
  });
  await page.route('**/api/crm/cancelled-sale-relationship-reviews?*', route => route.fulfill({
    json: { success: true, data: [], pagination: { total: 0 } },
  }));
  await page.route(`**/api/crm/follow-ups/${reportId}/reviews`, async route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({
      revision: 1,
      assessedStage: 'NEGOTIATING',
      applyToRelationship: true,
      relationshipStageVersion: 0,
    });
    report.reviewStatus = 'REVIEWED';
    report.canReview = false;
    report.customer.relationshipStage = 'NEGOTIATING';
    report.customer.relationshipStageVersion = 1;
    report.reviews.push({
      id: 'review-1', revision: 1, assessedStage: 'NEGOTIATING', appliedToRelationship: true, reviewer, createdAt: happenedAt,
    });
    return route.fulfill({ json: { success: true, data: report } });
  });
  await page.route(`**/api/crm/follow-ups/${reportId}/corrections`, async route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ revision: 1, text: 'جلسهٔ بعدی چهارشنبه است.' });
    report.reviewStatus = 'PENDING';
    report.canReview = true;
    report.revision = 2;
    report.corrections.push({
      id: 'correction-1', revision: 2, text: 'جلسهٔ بعدی چهارشنبه است.', author: seller, createdAt: happenedAt,
    });
    return route.fulfill({ json: { success: true, data: report } });
  });

  await page.goto(followUps);
  await page.getByText('صف بررسی', { exact: true }).click();
  await page.getByRole('button', { name: 'بررسی گزارش', exact: true }).click();
  const review = page.getByRole('dialog');
  await review.getByRole('combobox', { name: 'سطح ارزیابی‌شده' }).click();
  await page.getByRole('option', { name: 'در حال مذاکره', exact: true }).click();
  await review.getByRole('checkbox', { name: 'اعمال به سطح فعلی مخاطب' }).check();
  await review.getByRole('button', { name: 'ثبت ارزیابی', exact: true }).click();
  await expect(page.getByText(report.summary, { exact: true })).toHaveCount(0);

  await page.getByText('تاریخچه', { exact: true }).click();
  await page.getByRole('button', { name: 'مشاهده گزارش', exact: true }).click();
  const detail = page.getByRole('dialog');
  await expect(detail.getByText('در حال مذاکره', { exact: true }).first()).toBeVisible();
  await detail.getByRole('button', { name: 'افزودن اصلاحیه', exact: true }).click();
  await detail.getByRole('textbox', { name: 'متن اصلاحیه' }).fill('جلسهٔ بعدی چهارشنبه است.');
  await detail.getByRole('button', { name: 'ثبت اصلاحیه', exact: true }).click();
  if (await detail.isVisible()) await page.keyboard.press('Escape');
  await page.getByText('صف بررسی', { exact: true }).click();
  await page.getByRole('button', { name: 'بررسی گزارش', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('جلسهٔ بعدی چهارشنبه است.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'باز کردن عکس', exact: true }).click();
  await expect(page.getByRole('img', { name: 'site.png' })).toBeVisible();
  await page.getByRole('button', { name: 'قطع دسترسی', exact: true }).click();
  const withdrawal = page.getByRole('dialog', { name: 'قطع دسترسی به پیوست' });
  await withdrawal.getByLabel('دلیل قطع دسترسی').fill('فایل مربوط به پروژه نیست.');
  await withdrawal.getByRole('button', { name: 'تأیید قطع دسترسی', exact: true }).click();
  await expect(page.getByText('دسترسی قطع شده', { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'site.png' })).toHaveCount(0);
});

test('a contact can return to manager review after its only qualifying sale is cancelled', async ({ page }) => {
  await loginAsAdmin(page);
  let pending = true;
  await page.route('**/api/crm/follow-ups?*', route => route.fulfill({
    json: { success: true, data: [], permissions: { canReview: true }, pagination: {
      page: 1, limit: 20, total: 0, pages: 0,
    } },
  }));
  await page.route('**/api/crm/cancelled-sale-relationship-reviews?*', route => route.fulfill({
    json: { success: true, data: pending ? [contact] : [], pagination: { total: pending ? 1 : 0 } },
  }));
  await page.route(`**/api/crm/cancelled-sale-relationship-reviews/${contact.id}`, route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ assessedStage: 'POTENTIAL', relationshipStageVersion: 0 });
    pending = false;
    return route.fulfill({ json: { success: true } });
  });
  await page.goto(followUps);
  await page.getByText('صف بررسی', { exact: true }).click();
  await page.getByRole('button', { name: 'تعیین سطح مخاطب', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'تعیین سطح مخاطب' });
  await dialog.getByLabel('سطح رابطه').selectOption('POTENTIAL');
  await dialog.getByRole('button', { name: 'ثبت ارزیابی', exact: true }).click();
  await expect(page.getByText('بازبینی مخاطبان پس از لغو فروش', { exact: true })).toHaveCount(0);
});
