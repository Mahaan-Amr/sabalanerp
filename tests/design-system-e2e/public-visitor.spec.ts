import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { setViewportAndZoom } from './support/design-system';

const destinations = ['/', '/about', '/#features', '/#roadmap', '/contact'];
const pages = ['/', '/about', '/contact'];

async function visit(page: Page, path: string, width: number, zoom = 1) {
  await page.setViewportSize({ width, height: 844 });
  await page.goto(path);
  await setViewportAndZoom(page, { width, height: 844 }, zoom);
  await page.evaluate(() => document.fonts.ready);
}

async function targets(links: Locator) {
  await expect.poll(() => links.evaluateAll(elements => elements.every(element => {
    const { left, right, width, height } = element.getBoundingClientRect();
    const zoom = Number(document.documentElement.style.zoom) || 1;
    return left >= -1 && right <= innerWidth + 1 && Math.min(width, height) >= 44 * zoom - 0.01;
  }))).toBe(true);
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('https://trustseal.enamad.ir/**', route => route.abort());
});

test('public navigation opens by keyboard, provides five destinations and restores focus', async ({ page, browserName }) => {
  for (const width of [390, 768]) {
    for (const path of pages) {
      await visit(page, path, width);
      const toggle = page.getByRole('button', { name: /منوی اصلی/ });
      const nav = page.getByRole('navigation', { name: 'ناوبری اصلی' });
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(nav).toBeHidden();
      await toggle.press('Enter');
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      const links = nav.getByRole('link');
      await expect(links).toHaveCount(5);
      expect(await links.evaluateAll(els => els.map(el => el.getAttribute('href')))).toEqual(destinations);
      await targets(links);
      // WebKit's default keyboard settings use Option+Tab to include links.
      await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
      await expect(links.first()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(nav).toBeHidden();
      await expect(toggle).toBeFocused();
      await toggle.click();
      await page.mouse.click(width - 6, 600);
      await expect(nav).toBeHidden();
    }
  }
});

test('brand keeps its proportions beside the login and navigation controls at high zoom', async ({ page }) => {
  for (const width of [320, 390]) {
    await visit(page, '/about', width, 2);
    const mark = page.locator('header img');
    const box = await mark.boundingBox();
    expect(box?.width).toBe(box?.height);
    expect(box!.width).toBeGreaterThanOrEqual(80);
    await expect(page.locator('header a[href="/login"]')).toBeVisible();
    await expect(page.locator('header button')).toBeVisible();
    await targets(page.locator('header a:visible, header button:visible'));
  }
});

test('desktop header links and login have a 44px touch target', async ({ page }) => {
  await visit(page, '/', 1440);
  await expect(page.locator('header nav a:visible')).toHaveCount(5);
  await targets(page.locator('header a:visible'));
});

test('a long subtitle leaves the menu and login usable on tablet and desktop', async ({ page }) => {
  const subtitle = 'سامانه مدیریت و برنامه‌ریزی فعالیت‌های شرکت سنگ سبلان برای فروشندگان و پشتیبانی در سطح کشور و شعب مختلف';
  for (const width of [480, 768, 1024, 1440]) {
    await visit(page, '/about', width);
    await page.locator('.public-brand-subtitle, .public-menu-subtitle').evaluateAll((elements, text) => {
      elements.forEach(el => { el.textContent = text; });
    }, subtitle);
    const login = page.locator('header a[href="/login"]');
    await expect(login).toHaveCSS('white-space', 'nowrap');
    if (await page.locator('header button').isVisible()) {
      await page.locator('header button').click();
      const bounds = await page.locator('header nav').boundingBox();
      const row = await page.locator('header').boundingBox();
      expect(bounds!.y).toBeGreaterThanOrEqual(row!.y + row!.height - 1);
    }
    await expect(page.locator('header').getByText(subtitle, { exact: true }).filter({ visible: true })).toHaveCount(1);
    await targets(page.locator('header a:visible, header button:visible'));
  }
});

test('footer quick links are individually focusable with full touch targets', async ({ page }) => {
  for (const path of pages) {
    await visit(page, path, 390);
    const links = page.locator('footer a[href^="/"]');
    await expect(links).toHaveCount(6);
    await targets(links);
    for (const link of await links.all()) {
      await link.focus();
      await expect(link).toBeFocused();
    }
  }
});

test('both hero actions stay inside the viewport and stack at 200 percent', async ({ page }) => {
  for (const width of [390, 768]) {
    await visit(page, '/', width, 2);
    const actions = page.locator('main section:first-child a');
    await expect(actions).toHaveCount(2);
    await targets(actions);
    const [first, second] = await actions.evaluateAll(els => els.map(el => el.getBoundingClientRect()));
    expect(second.top).toBeGreaterThanOrEqual(first.bottom);
  }
});

test('contact email stays complete and left-to-right even when the link wraps', async ({ page }) => {
  await visit(page, '/contact', 390);
  const email = page.getByRole('link', { name: 'support@sabalanerp.com' });
  await targets(email);
  await setViewportAndZoom(page, { width: 390, height: 844 }, 2);
  await targets(email);
  await expect(email).toHaveAttribute('href', 'mailto:support@sabalanerp.com');
  await expect(email).toHaveCSS('direction', 'ltr');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('the workflow title follows the page heading without skipping a level', async ({ page }) => {
  await visit(page, '/', 390);
  await expect(page.getByRole('heading', { name: 'از مشتری تا تحویل', level: 2 })).toHaveCount(1);
  expect(await page.locator('h1,h2,h3').evaluateAll(nodes => nodes.slice(0, 2).map(n => n.tagName))).toEqual(['H1', 'H2']);
});

test('the hero remains readable with reduced motion after hydration', async ({ page }) => {
  await visit(page, '/', 390);
  const hero = page.locator('.public-hero-visual');
  await expect(hero).toHaveCSS('opacity', '1');
  await expect(page.locator('main h1').locator('..')).toHaveCSS('opacity', '1');
  expect(await hero.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
});

test('hero animation is finite and stops when the hero leaves the viewport', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await visit(page, '/', 1440);
  const hero = page.locator('.public-hero-visual');
  const running = () => hero.evaluate(el =>
    el.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length);
  await hero.scrollIntoViewIfNeeded();
  await expect.poll(running).toBeGreaterThan(0);
  await page.locator('footer').scrollIntoViewIfNeeded();
  await expect.poll(running).toBe(0);
  await hero.scrollIntoViewIfNeeded();
  await expect.poll(running, { timeout: 6000 }).toBe(0);
});

test('maintenance frame, heading and message fit within the screen', async ({ page }) => {
  await page.setContent(readFileSync('deploy/nginx/maintenance.html', 'utf8'));
  for (const width of [390, 320]) {
    for (const zoom of [1, 2]) {
      await setViewportAndZoom(page, { width, height: 844 }, zoom);
      for (const element of await page.locator('main, main h1, main p').all()) {
        const bounds = await element.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  }
});
