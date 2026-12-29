import { expect, test, type Locator, type Page } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

const lifecycle = '/dashboard/hr/personnel/performance-lifecycle-prototype';

async function openPrototype(page: Page, path: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  if (path.startsWith('/dashboard/')) await loginAsAdmin(page, path);
  else await page.goto(path);
  await page.evaluate(async () => {
    document.documentElement.style.zoom = '2';
    await document.fonts.ready;
  });
}

async function expectReadable(target: Locator) {
  await expect(target).toBeVisible();
  await expect.poll(() => target.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const card = element.closest('.sds-card')?.getBoundingClientRect();
    const left = Math.max(0, card?.left ?? 0);
    const right = Math.min(innerWidth, card?.right ?? innerWidth);
    return rect.left >= left - 1 && rect.right <= right + 1 &&
      (element as HTMLElement).offsetHeight >= 44 && (element as HTMLElement).offsetWidth >= 44 &&
      [element, ...element.querySelectorAll('span')].every(node => {
        const bounds = node.getBoundingClientRect();
        return bounds.left >= rect.left - 1 && bounds.right <= rect.right + 1 &&
          node.scrollWidth <= node.clientWidth + 1;
      });
  })).toBe(true);
}

test('interview scores fit the available card width at double zoom', async ({ page }) => {
  await openPrototype(page, '/dashboard/hr/hiring/interview-prototype?surface=interview&variant=A');
  const scores = page.getByRole('group', { name: 'امتیاز معیار' }).first();
  await expect(scores).toBeVisible();
  for (const width of [390, 320, 768]) {
    await page.setViewportSize({ width, height: 844 });
    const buttons = scores.getByRole('button');
    await expect(buttons.first()).toBeVisible();
    for (const score of await buttons.all()) await expectReadable(score);
  }
});

for (const path of ['/prototype/hr-interview', '/dashboard/hr/hiring/interview-prototype']) {
  test(`${path} keeps both interview controls reachable across variants at 200%`, async ({ page }) => {
    await openPrototype(page, path + '?surface=history&variant=A');
    const previous = page.getByRole('button', { name: 'طرح قبلی' });
    const next = page.getByRole('button', { name: 'طرح بعدی' });
    for (const [action, variant] of [[previous, 'C'], [next, 'A'], [next, 'B'], [next, 'C']] as const) {
      for (const button of [previous, next]) {
        await expectReadable(button);
        await expect(button).toBeInViewport({ ratio: 1 });
      }
      await action.click();
      await expect(page).toHaveURL(new RegExp(`surface=history&variant=${variant}`));
      await expect(page.getByText(new RegExp(`^${variant} ·`))).toBeVisible();
    }
    await next.press('ArrowLeft');
    await expect(page).toHaveURL(/variant=A/);
    await previous.press('ArrowRight');
    await expect(page).toHaveURL(/variant=C/);
  });
}

test('evaluation prototype keeps each role and the full selected status within its card', async ({ page }) => {
  await openPrototype(page, lifecycle);
  const firstSection = page.getByRole('button', { name: /بخش ۱ · نسخه/ }).first();
  const badge = firstSection.getByText('پذیرفته‌شده', { exact: true });
  await expect(badge).toBeVisible();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => badge.evaluate((element: HTMLElement) => {
      const box = element.getBoundingClientRect();
      const button = element.closest('button')!.getBoundingClientRect();
      return box.left >= Math.max(0, button.left) - 1 && box.right <= Math.min(innerWidth, button.right) + 1 &&
        element.offsetHeight <= 2 * parseFloat(getComputedStyle(element).lineHeight) + 12;
    })).toBe(true);
  }
  const scenario = page.getByRole('combobox', { name: 'وضعیت پرونده برای آزمایش' });
  await expectReadable(scenario);
  const state = page.locator('details').filter({ hasText: 'وضعیت کامل نمونه' });
  const roles = page.getByRole('group', { name: 'نقش نمایشی در نمونه' });
  for (const name of ['سرپرست', 'منابع انسانی', 'هر دو اختیار']) {
    const role = roles.getByRole('button', { name, exact: true });
    await expectReadable(role);
    await role.click();
    await expect(role).toHaveAttribute('aria-pressed', 'true');
    await expect(state).toContainText(`نمای اختیار: ${name}`);
  }
  for (const label of ['پیش‌نویس در جریان', 'بخش پایان‌یافته و آماده ارسال', 'ارسال‌شده و در انتظار بررسی',
    'ردشده و آماده ارسال مجدد', 'پذیرفته‌شده', 'بررسی عقب‌افتاده']) {
    await scenario.click();
    const choice = page.getByRole('option', { name: label, exact: true });
    await choice.click();
    await expect(scenario).toHaveText(label);
    await expect(state).toContainText(`پرونده: ${label}`);
    await expectReadable(scenario);
    await expect(page.getByRole('listbox')).toHaveCount(0);
  }
  await scenario.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  const initialUrl = page.url();
  await scenario.press('ArrowLeft');
  await scenario.press('Escape');
  await expect(page).toHaveURL(initialUrl);
  await expect(scenario).toBeFocused();
  await expect(scenario).toHaveText('بررسی عقب‌افتاده');
  await scenario.press('Enter');
  await scenario.press('ArrowDown');
  await scenario.press('Enter');
  await expect(scenario).toHaveText('پیش‌نویس در جریان');
});

test('narrow interview layouts stay within the page after switching at 320px', async ({ page }) => {
  await openPrototype(page, '/prototype/hr-interview');
  await page.setViewportSize({ width: 320, height: 844 });
  const next = page.getByRole('button', { name: 'طرح بعدی' });
  for (const variant of ['A', 'B', 'C']) {
    await expect(page.getByText(new RegExp(`^${variant} ·`))).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await expectReadable(next);
    if (variant === 'B') {
      await expect(page.getByRole('textbox', { name: 'دلیل ارزیابی آدرس منزل' })).toHaveCount(1);
      await expect(page.getByRole('textbox', { name: 'دلیل ارزیابی حضور با همراه برای مصاحبه' })).toHaveCount(1);
    }
    await next.click();
  }
});

test('the 320px evaluation view wraps the selected status without splitting it into single letters', async ({ page }) => {
  await openPrototype(page, lifecycle);
  await page.setViewportSize({ width: 320, height: 844 });
  const scenario = page.getByRole('combobox', { name: 'وضعیت پرونده برای آزمایش' });
  await expectReadable(scenario);
  await expect.poll(() => scenario.getByText('ارسال‌شده و در انتظار بررسی', { exact: true })
    .evaluate(node => (node as HTMLElement).offsetHeight / parseFloat(getComputedStyle(node).lineHeight))).toBeLessThanOrEqual(5);
});
