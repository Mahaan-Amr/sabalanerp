import { expect, test, type Locator, type Page } from '@playwright/test';
import { loginAsAdmin } from './support/design-system';

test.beforeEach(async ({ page }) => {
  await loginAsAdmin(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
});

async function resize(page: Page, width: number, zoom: number) {
  await page.setViewportSize({ width, height: 844 });
  await page.evaluate(async scale => {
    document.documentElement.style.zoom = String(scale);
    await document.fonts.ready;
  }, zoom);
}

async function expectReadable(buttons: Locator, count: number) {
  await expect(buttons).toHaveCount(count);
  await expect.poll(() => buttons.evaluateAll(elements => elements.flatMap(button => {
    const rect = button.getBoundingClientRect();
    const rail = button.parentElement!.getBoundingClientRect();
    const label = button.querySelector('span');
    const squeezed = label && label.offsetHeight > 2 * parseFloat(getComputedStyle(label).lineHeight) + 1;
    const clipped = [rect, ...Array.from(button.children, child => child.getBoundingClientRect())]
      .some(box => box.left < Math.max(rect.left, rail.left, 0) - 1 || box.right > Math.min(rect.right, rail.right, innerWidth) + 1);
    return squeezed || clipped || (button as HTMLElement).offsetWidth < 44 || (button as HTMLElement).offsetHeight < 44 ||
      button.scrollWidth > button.clientWidth + 1 ? [button.textContent] : [];
  }))).toEqual([]);
}

for (const path of ['/dashboard/users/create', '/dashboard/hr/users/create']) {
  test(`${path} keeps workspace choices visible without granting purchasing`, async ({ page }) => {
    await page.route('**/dashboard/route-availability?*', route =>
      new URL(route.request().url()).searchParams.get('path') === '/dashboard/hr/permissions'
        ? route.fulfill({ json: { success: true, data: { allowed: true } } }) : route.fallback());
    let submitted: unknown;
    await page.route('**/api/users', async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      submitted = route.request().postDataJSON().workspacePermissions;
      await route.fulfill({ json: { success: true, data: { id: 'preview-only' } } });
    });
    await page.goto(path);
    const cards = page.locator('form .sds-card').filter({ has: page.getByRole('heading', { name: 'الگوی دسترسی' }) });
    const controls = cards.locator('[role="group"] > button[aria-pressed]');
    await resize(page, 320, 1);
    await expectReadable(controls, 32);
    const edit = controls.filter({ hasText: 'ویرایش' }).first();
    await edit.click();
    for (const width of [320, 390]) {
      await resize(page, width, 2);
      await expectReadable(controls, 32);
      await expect(edit).toHaveAttribute('aria-pressed', 'true');
    }
    await expect(cards.getByText(/پس از ایجاد کاربر.*خرید/)).toBeVisible();
    await expect(cards.getByRole('heading', { name: 'خرید' })).toHaveCount(0);
    await resize(page, 1280, 1);
    for (const [name, value] of Object.entries({
      firstName: 'کاربر', lastName: 'آزمایشی', email: 'preview@example.invalid', username: 'preview_only',
      password: 'Preview-only-123', confirmPassword: 'Preview-only-123',
    })) await page.locator(`form input[name="${name}"]`).fill(value);
    await page.getByRole('button', { name: 'ایجاد کاربر', exact: true }).click();
    await expect.poll(() => submitted).toEqual([{ workspace: 'sales', permissionLevel: 'edit' }]);
  });
}

test('the purchasing hint stays hidden when access administration is denied', async ({ page }) => {
  await page.route('**/dashboard/route-availability?*', route =>
    new URL(route.request().url()).searchParams.get('path') === '/dashboard/hr/permissions'
      ? route.fulfill({ json: { success: true, data: { allowed: false } } }) : route.fallback());
  const decision = page.waitForResponse(response => new URL(response.url()).searchParams.get('path') === '/dashboard/hr/permissions',
    { timeout: 5000 });
  await Promise.all([page.goto('/dashboard/users/create'), decision]);
  await expect(page.getByRole('heading', { name: 'الگوی دسترسی' })).toBeVisible();
  await expect(page.locator('form').getByText(/پس از ایجاد کاربر.*خرید/)).toHaveCount(0);
});

for (const [path, label, count] of [
  ['/dashboard/hr/structure', 'واحدهای سازمانی', 4],
  ['/dashboard/hr/vehicle-operations', 'تخصیص خودرو', 4],
  ['/dashboard/security/external-registry', 'تخصیص خودرو', 4],
  ['/dashboard/security/exceptions', 'مأموریت', 3],
] as const) {
  test(`${path} keeps all destinations readable and keyboard operable`, async ({ page }) => {
    await page.goto(path);
    await resize(page, 390, 2);
    const group = page.locator('main [role=group]').filter({ has: page.getByRole('button', { name: label, exact: true }) }).last();
    const buttons = group.locator(':scope > button[aria-pressed]');
    await expectReadable(buttons, count);
    await buttons.first().focus();
    for (let i = 1; i < count; i++) {
      await page.keyboard.press('Tab');
      await expect(buttons.nth(i)).toBeFocused();
    }
    await page.keyboard.press('Enter');
    await expect(buttons.last()).toHaveAttribute('aria-pressed', 'true');
  });
}

for (const path of ['reviews', 'supervisor']) {
  test(`performance ${path} explains missing rights without requesting details`, async ({ page }) => {
    const reads: string[] = [];
    await page.route('**/hr/personnel-performance/**', route => {
      const url = new URL(route.request().url()).pathname;
      if (url.endsWith('/capabilities')) return route.fulfill({ json: { success: true, capabilities: {} } });
      if (url.includes('/reviews/') || url.includes('/supervisor/')) reads.push(url);
      return route.fulfill({ json: { success: true } });
    });
    await page.goto(`/dashboard/hr/personnel/performance/${path}/sample`);
    await resize(page, 390, 2);
    await expect(page.getByText(/هیچ مجوز فعال برای گردش ارزیابی عملکرد ندارید/)).toBeVisible();
    await expect(page.locator('main [role=group] > button[aria-pressed]')).toHaveCount(0);
    expect(reads).toEqual([]);
  });
}

test('accounting ranges and deadlines keep 44px targets and support dragging', async ({ page }) => {
  await page.goto('/dashboard/accounting');
  const range = page.getByRole('group', { name: 'بازه زمانی نمودار روند مالی' });
  await expectReadable(range.getByRole('button'), 4);
  await expectReadable(page.getByRole('group', { name: 'نوع سررسید' }).getByRole('button'), 3);
  await dragRange(range, page);
  await resize(page, 320, 2);
  await expectReadable(range.getByRole('button'), 4);
  await dragRange(range, page);
});

async function dragRange(range: Locator, page: Page) {
  const from = range.getByRole('button', { name: '۶ ماه' });
  const to = range.getByRole('button', { name: '۳ ماه' });
  await from.click();
  await range.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 });
  await expect(range.locator('.sds-glass-choice')).toHaveAttribute('data-dragging', '');
  await page.mouse.up();
  await expect(to).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => {
    const indicator = (await range.locator('.sds-glass-choice-lens').boundingBox())!;
    const target = (await to.boundingBox())!;
    return Math.max(Math.abs(indicator.x - target.x), Math.abs(indicator.y - target.y));
  }).toBeLessThan(2);
}
