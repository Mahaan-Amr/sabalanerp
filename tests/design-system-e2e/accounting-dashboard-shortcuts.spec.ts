import { expect, test } from '@playwright/test';
import { installAccountingSessionFixture } from '../accounting-ledger-e2e/support/accountingSessionFixture';

const groupNames = ['بررسی و پیگیری', 'دریافت و پرداخت', 'ثبت و دارایی', 'گزارش و تنظیمات'];
const metricsTitle = 'سایر شاخص‌های عملیاتی و مبنای ارقام';
const counts = { all: 0, receivable: 0, check: 0 };

for (const mobile of [false, true]) {
  test.describe(mobile ? 'mobile shortcuts' : 'desktop shortcuts', () => {
    test.use({
      viewport: mobile ? { width: 390, height: 744 } : { width: 1440, height: 900 },
      hasTouch: mobile,
      isMobile: mobile,
      reducedMotion: mobile ? 'reduce' : 'no-preference',
    });

    test.beforeEach(async ({ page }) => {
      await installAccountingSessionFixture(page);
      await page.addInitScript(theme => localStorage.setItem('theme', theme), mobile ? 'light' : 'dark');
      await page.route(/\/api\/accounting\/dashboard(?:\?|$)/, route => route.fulfill({
        json: { success: true, data: { workspace: {
          queues: { contracts: [] },
          deadlines: {
            selection: { due: '', deadlineType: 'all' },
            typeCounts: counts,
            bucketCounts: { overdue: counts, next7: counts, days8to30: counts, later30: counts },
            items: [],
            total: 0,
          },
        } } },
      }));
      await page.goto('/dashboard/accounting');
    });

    test('only one anchored group opens and the dashboard stays in place', async ({ page }) => {
      const triggers = groupNames.map(name => page.getByRole('button', { name, exact: true }));
      const followingSection = page.getByRole('button', { name: new RegExp(metricsTitle) });
      await expect(followingSection).toBeVisible();
      await triggers[0].evaluate(trigger => trigger.parentElement?.scrollIntoView({ block: 'center' }));
      const geometry = () => Promise.all([
        ...triggers.map(trigger => trigger.boundingBox()),
        followingSection.boundingBox(),
        page.evaluate(() => [window.scrollY, document.documentElement.scrollHeight]),
      ]);
      const initialGeometry = await geometry();
      const clickGroup = (index: number) => mobile ? triggers[index].tap() : triggers[index].click();
      const menus = page.locator('[data-erp-anchored-actions]');
      await expect(menus).toHaveCount(0);

      for (const [index, name] of groupNames.entries()) {
        await clickGroup(index);
        const menu = page.getByRole('dialog', { name, exact: true });
        await expect(menu).toBeVisible();
        await expect(menu).toHaveAttribute('data-erp-dropdown-material', 'glass');
        await expect(menus).toHaveCount(1);
        await expect(page.getByRole('button', { expanded: true, name, exact: true })).toBeVisible();
        if (index > 0) {
          await expect(page.getByRole('dialog', { name: groupNames[index - 1], exact: true })).toHaveCount(0);
          await expect(triggers[index - 1]).toHaveAttribute('aria-expanded', 'false');
        }
        expect(await geometry()).toEqual(initialGeometry);
        const menuBox = (await menu.boundingBox())!;
        const viewport = page.viewportSize()!;
        expect(menuBox.x).toBeGreaterThanOrEqual(0);
        expect(menuBox.y).toBeGreaterThanOrEqual(0);
        expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(viewport.width);
        expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(viewport.height);
        for (const trigger of triggers) {
          const box = (await trigger.boundingBox())!;
          expect(menuBox.y + menuBox.height <= box.y || menuBox.y >= box.y + box.height).toBeTruthy();
        }
      }

      const reports = page.getByRole('dialog', { name: groupNames[3], exact: true });
      const lastLink = reports.getByRole('link', { name: 'تنظیمات حسابداری' });
      await expect(lastLink).toHaveAttribute('href', '/dashboard/accounting/settings');
      await page.keyboard.press('End');
      await expect(lastLink).toBeFocused();
      await expect(lastLink).toBeInViewport();
      await page.keyboard.press('Escape');
      await expect(menus).toHaveCount(0);
      await expect(triggers[3]).toBeFocused();
      expect(await geometry()).toEqual(initialGeometry);

      await clickGroup(0);
      await clickGroup(0);
      await expect(menus).toHaveCount(0);
      await clickGroup(1);
      await followingSection.evaluate(button => button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
      await expect(menus).toHaveCount(0);
      expect(await geometry()).toEqual(initialGeometry);
    });

    test('opening operational metrics scrolls to the title and focuses the revealed panel', async ({ page }) => {
      const trigger = page.getByRole('button', { name: new RegExp(metricsTitle) });
      const panel = page.getByRole('region', { name: metricsTitle, exact: true });
      await expect(trigger).toBeVisible();
      await expect(panel).toBeHidden();
      const before = await trigger.evaluate(button => {
        window.scrollBy(0, button.getBoundingClientRect().top - window.innerHeight * 0.75);
        return button.getBoundingClientRect().top;
      });

      if (mobile) await trigger.tap();
      else {
        await trigger.evaluate(button => button.focus({ preventScroll: true }));
        await page.keyboard.press('Enter');
      }

      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await expect(panel).toBeFocused();
      await expect.poll(() => trigger.evaluate(button => button.getBoundingClientRect().top)).toBeLessThan(before - 48);
      await expect(trigger).toBeInViewport();
      await expect(panel.getByRole('button', { name: 'دفترکل و کدینگ' })).toBeInViewport();

      if (mobile) await trigger.tap();
      else await trigger.click();
      await expect(panel).toBeHidden();
      await expect(trigger).toBeFocused();
    });
  });
}
