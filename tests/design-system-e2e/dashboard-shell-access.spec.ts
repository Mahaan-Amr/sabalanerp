import { expect, test, type Page } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test.beforeEach(async ({ page }) => {
  await loginAsAdmin(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
});

async function zoom(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    document.documentElement.style.zoom = '2';
  });
}

test('main menu offers existing admin destinations after authorization', async ({ page }) => {
  await page.goto('/dashboard');
  await zoom(page);
  await page.getByRole('button', { name: 'بازکردن منوی اصلی' }).click();
  const menu = page.locator('#dashboard-sidebar');
  await expect(menu.getByRole('link', { name: 'مشتریان', exact: true })).toHaveAttribute('href', '/dashboard/crm/customers');
  await expect(menu.getByRole('link', { name: 'گزارش‌های مدیریتی' })).toHaveAttribute('href', '/dashboard/admin/reports');
  await expect(menu.locator('a[href="/dashboard/customers"], a[href="/dashboard/reports"]')).toHaveCount(0);
  const report = menu.getByRole('link', { name: 'گزارش‌های مدیریتی' });
  await report.scrollIntoViewIfNeeded();
  await expect(report).toBeInViewport({ ratio: .95 });
  await expect.poll(() => menu.locator('[data-dashboard-drawer-backdrop]').evaluate(backdrop =>
    backdrop.getBoundingClientRect().top)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'بازکردن منوی اصلی' })).toBeFocused();
});

test('denied customer lookup hides the link independently of reporting', async ({ page }) => {
  await page.route('**/api/dashboard/route-availability**', route => {
    const path = new URL(route.request().url()).searchParams.get('path');
    return path === '/dashboard/crm/customers'
      ? route.fulfill({ json: { success: true, data: { allowed: false } } })
      : route.fallback();
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'بازکردن منوی اصلی' }).click();
  const menu = page.locator('#dashboard-sidebar');
  await expect(menu.locator('a[href="/dashboard/admin/reports"]')).toBeVisible();
  await expect(menu.getByRole('link', { name: 'مشتریان', exact: true })).toHaveCount(0);
});

test('future CRM destinations are announced and disabled', async ({ page }) => {
  await page.goto('/dashboard/crm');
  await page.getByRole('button', { name: 'بازکردن منوی اصلی' }).click();
  const menu = page.locator('#dashboard-sidebar');
  for (const label of ['مخاطبین', 'سرنخ‌ها', 'ارتباطات', 'گزارش‌های CRM']) {
    await expect(menu.getByRole('button', { name: label + '؛ به‌زودی' })).toBeDisabled();
    await expect(menu.getByRole('link', { name: label, exact: true })).toHaveCount(0);
  }
});

test('all five mobile destinations remain operable and the last is current at double zoom', async ({ page }) => {
  await page.goto('/dashboard/sales/reports');
  const nav = page.getByRole('navigation', { name: 'ناوبری فروش' });
  const links = nav.getByRole('link');
  await expect(links).toHaveCount(5);
  await zoom(page);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const link of await links.all()) {
      await link.focus();
      await expect(link).toBeFocused();
      await expect(link).toHaveAccessibleName(/.+/);
      await expect.poll(() => link.evaluate(node => {
        const rect = node.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return node instanceof HTMLElement && node.offsetWidth >= 44 && node.offsetHeight >= 44 && rect.left >= 0 &&
          rect.right <= innerWidth && rect.bottom <= innerHeight && node.contains(hit);
      })).toBe(true);
    }
    await links.nth(3).focus();
    await page.keyboard.press('Tab');
    await expect(links.last()).toBeFocused();
    await expect(links.last()).toHaveAttribute('aria-current', 'page');
    await expect(links.last().locator('.sds-mobile-nav-indicator')).toBeVisible();
    await page.keyboard.press('Shift+Tab');
    await expect(links.nth(3)).toBeFocused();
    // At the end of the page the second row must not cover the last action.
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await expect.poll(() => nav.evaluate(bar => {
      const actions = document.querySelectorAll('main button, main a[href], main input');
      return Array.from(actions).every(action =>
        !action.getClientRects().length || action.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top + 1);
    })).toBe(true);
  }
});

test('a zoomed dashboard title has its own row and does not cover controls', async ({ page }) => {
  await page.goto('/dashboard/support/new');
  const bar = page.locator('[data-dashboard-topbar]');
  const heading = bar.getByRole('heading', { level: 1 });
  await expect(heading).toContainText('پشتیبانی');
  await zoom(page);
  await expect.poll(() => heading.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const header = node.closest('header')!;
    const controls = Array.from(header.querySelectorAll('button')).filter(button => button.offsetHeight);
    return rect.width >= innerWidth * .75 && header.getBoundingClientRect().height < innerHeight &&
      controls.length >= 3 && controls.every(button => button.getBoundingClientRect().bottom <= rect.top);
  })).toBe(true);
});

test('the dashboard owns a single main with a named page, the public site keeps its main', async ({ page }) => {
  await page.goto('/dashboard/support/new');
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.locator('main[data-dashboard-main] section.sds-workspace').first()).toHaveAccessibleName(/پشتیبانی/);
  await page.goto('/about');
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.locator('main main')).toHaveCount(0);
});

test('narrow disclosure separates its title and hint, preserving keyboard control', async ({ page }) => {
  await page.goto('/dashboard/crm/potential-projects/create');
  const control = page.getByRole('button', { name: /اطلاعات تکمیلی.*جزئیات/ }).first();
  await expect(control).toBeVisible();
  await zoom(page);
  await expect.poll(() => control.evaluate(button => {
    const title = button.firstElementChild!.getBoundingClientRect();
    const hint = button.lastElementChild!.getBoundingClientRect();
    return title.bottom <= hint.top && button.getBoundingClientRect().height < innerHeight / 2;
  })).toBe(true);
  await control.press('Enter');
  await expect(control).toHaveAttribute('aria-expanded', 'true');
  await control.press('Space');
  await expect(control).toHaveAttribute('aria-expanded', 'false');
  await expect(control).toBeFocused();
});
