import { expect, test } from '@playwright/test';
import { loginAsAdmin, setTheme } from './support/design-system';

test('applicant invitation keeps all assessment options in view on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginAsAdmin(page);
  await page.goto('/dashboard/hr/hiring');
  await page.getByRole('button', { name: 'ایجاد متقاضی', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'ایجاد متقاضی و ارسال دعوت' });
  const assessment = dialog.getByRole('group', { name: 'گزینه‌ها', exact: true }).filter({
    has: page.getByRole('button', { name: 'بدون ارزیابی رسمی', exact: true }),
  });
  const labels = ['هنوز تصمیم نگرفته‌ام', 'انتخاب آزمون‌ها', 'بدون ارزیابی رسمی'];
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expect(assessment).toBeVisible();
    const trackBounds = (await assessment.boundingBox())!;
    for (const name of labels) {
      const button = assessment.getByRole('button', { name, exact: true });
      const bounds = (await button.boundingBox())!;
      expect(bounds.x, name).toBeGreaterThanOrEqual(trackBounds.x - 1);
      expect(bounds.x + bounds.width, name).toBeLessThanOrEqual(trackBounds.x + trackBounds.width + 1);
    }
  }
  await assessment.getByRole('button', { name: 'انتخاب آزمون‌ها', exact: true }).click();
  await expect(dialog.getByText('روش اجرای مشترک برای همهٔ آزمون‌های انتخاب‌شده')).toBeVisible();
  await assessment.getByRole('button', { name: 'بدون ارزیابی رسمی', exact: true }).click();
  await expect(dialog.getByText('روش اجرای مشترک برای همهٔ آزمون‌های انتخاب‌شده')).toBeHidden();
});
