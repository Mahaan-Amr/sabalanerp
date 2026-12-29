import { expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousAxeViolations, loginAsAdmin, setTheme, setViewportAndZoom, waitForStableState } from './support/design-system';

test('Partner receipt retains readable 24-hour time through wheel and keyboard edits', async ({ page }) => {
  await loginAsAdmin(page);
  await page.route('**/api/accounting/receivables**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {
      items: [{ id: 'time-picker-receivable', contractId: 'time-picker-contract',
        originalAmount: 1000, paidAmount: 0, remainingAmount: 1000, currency: 'IRR', status: 'OPEN',
        sourceKind: 'PARTNER_INTERNAL_RECORD', partnerActions: { registerReceipt: true },
        contract: { contractNumber: 'time-picker', customer: { displayName: 'آزمون ساعت' } } }],
      page: 1, pageSize: 50, total: 1,
    } }),
  }));
  await page.goto('/dashboard/accounting/receivables');
  await waitForStableState(page);
  await page.getByRole('button', { name: 'ثبت دریافت', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'ثبت دریافت' });
  const amount = dialog.getByRole('textbox', { name: 'مبلغ دریافت' });
  await expect(amount).toHaveClass(/\bsds-field\b/);
  await expect(amount).not.toHaveClass(/rounded-lg/);
  for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await assertNoHorizontalOverflow(page);
      await expect(dialog).toBeVisible();
      await expect(amount).toBeVisible();
    }
  }
  await dialog.getByRole('combobox', { name: 'زمان رخداد' }).click();
  await page.getByRole('option', { name: 'تاریخ و ساعت مشخص' }).click();
  await expect(dialog.getByRole('textbox', { name: 'ساعت رخداد به وقت تهران' })).toHaveCount(0);
  const trigger = dialog.getByRole('button', { name: 'ساعت رخداد به وقت تهران', exact: true });
  await trigger.click();
  const clock = page.getByRole('dialog', { name: 'انتخاب زمان' });
  const units = ['ساعت', 'دقیقه', 'ثانیه'];
  const wheels = clock.getByRole('spinbutton');
  const inputs = clock.getByRole('textbox');
  await expect(wheels).toHaveCount(3);
  await expect(inputs).toHaveCount(3);
  for (const [i, value] of [8, 15, 55].entries()) {
    const wheel = clock.getByRole('spinbutton', { name: units[i] });
    await wheel.press('Home');
    for (let step = 0; step < value; step++) await wheel.press('ArrowUp');
    await expect(wheel).toHaveAttribute('aria-valuenow', String(value));
  }
  await clock.getByRole('button', { name: 'ثبت ساعت' }).click();
  const saved = dialog.getByRole('button', { name: 'ساعت رخداد به وقت تهران 08:15:55' });
  await expect(saved).toContainText('۰۸:۱۵:۵۵');
  await saved.click();
  await expect(inputs.last()).toHaveValue('۵۵');

  for (const width of [390, 320]) {
    await setViewportAndZoom(page, { width, height: 844 }, 2);
    await expect.poll(() => clock.evaluate(panel => {
      const box = panel.getBoundingClientRect();
      return box.left >= -1 && box.right <= innerWidth + 1 && panel.scrollWidth <= panel.clientWidth + 1;
    })).toBe(true);
    for (const [i, text] of ['۰۸', '۱۵', '۵۵'].entries()) {
      await expect(inputs.nth(i)).toHaveValue(text);
      const selected = wheels.nth(i).locator('[data-selected="true"]');
      await expect(selected).toHaveText(text);
      for (const element of [inputs.nth(i), selected]) {
        expect(await element.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
    }
  }
  await setViewportAndZoom(page, { width: 390, height: 844 });
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousAxeViolations(page);
  await inputs.last().fill('60');
  await expect(clock.getByRole('button', { name: 'ثبت ساعت' })).toBeDisabled();
  for (const [i, value] of ['08', '۱۵', '55'].entries()) await inputs.nth(i).fill(value);
  await clock.getByRole('button', { name: 'ثبت ساعت' }).click();
  await expect(saved).toContainText('۰۸:۱۵:۵۵');
});
