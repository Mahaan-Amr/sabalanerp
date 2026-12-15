import { expect, test, type Locator, type Page } from '@playwright/test';

const login = async (page: Page) => {
  await page.goto('/login');
  await page.locator('input[name="identifier"]').fill(process.env.DESIGN_SYSTEM_E2E_ADMIN_USERNAME || 'admin');
  await page.locator('input[name="password"]').fill(process.env.DESIGN_SYSTEM_E2E_ADMIN_PASSWORD || 'admin123');
  await page.locator('form').getByRole('button', { name: 'ورود' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 15_000 });
};

const backgroundAlpha = async (locator: Locator) =>
  locator.evaluate((element) => {
    const color = getComputedStyle(element).backgroundColor;
    if (color === 'transparent') return 0;
    const channels = color.match(/[\d.]+/g)?.map(Number) || [];
    return channels.length === 4 ? channels[3] : 1;
  });

const verticalCenter = async (locator: Locator) => {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!.y + box!.height / 2;
};

const contrastAgainst = async (locator: Locator, backgroundSelector: string) =>
  locator.evaluate((element, selector) => {
    const parseColor = (color: string) => {
      const values = color.match(/[\d.]+/g)?.map(Number) || [];
      if (color.startsWith('color(srgb')) {
        return {
          channels: values.slice(0, 3).map((value) => value * 255),
          alpha: values[3] ?? 1,
        };
      }
      return { channels: values.slice(0, 3), alpha: values[3] ?? 1 };
    };
    const composite = (
      foreground: { channels: number[]; alpha: number },
      background: { channels: number[]; alpha: number },
    ) => {
      const alpha = foreground.alpha + background.alpha * (1 - foreground.alpha);
      return {
        channels: foreground.channels.map(
          (channel, index) =>
            (channel * foreground.alpha +
              background.channels[index] * background.alpha * (1 - foreground.alpha)) /
            alpha,
        ),
        alpha,
      };
    };
    const renderedBackground = (target: Element) => {
      const layers: Element[] = [];
      for (let current: Element | null = target; current; current = current.parentElement) {
        layers.push(current);
      }
      return layers.reverse().reduce(
        (background, layer) =>
          composite(parseColor(getComputedStyle(layer).backgroundColor), background),
        { channels: [255, 255, 255], alpha: 1 },
      ).channels;
    };
    const luminance = (channels: number[]) => {
      const linear = channels.map((channel) => {
        const value = channel / 255;
        return value <= 0.03928
          ? value / 12.92
          : Math.pow((value + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    };
    const background = element.closest(selector);
    if (!background) throw new Error(`Missing contrast background: ${selector}`);
    const foregroundLuminance = luminance(parseColor(getComputedStyle(element).color).channels);
    const backgroundLuminance = luminance(renderedBackground(background));
    const lighter = Math.max(foregroundLuminance, backgroundLuminance);
    const darker = Math.min(foregroundLuminance, backgroundLuminance);
    return (lighter + 0.05) / (darker + 0.05);
  }, backgroundSelector);

test('dashboard navigation stays contained and aligned across desktop and mobile', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  const profileResponse = await page.request.get('/api/dashboard/profile');
  await expect(profileResponse).toBeOK();
  const profile = await profileResponse.json();
  profile.data.personnelId ??= 'sales-shell-badge-fixture';
  await page.route('**/api/dashboard/profile', route => route.fulfill({ json: profile }));
  await page.route('**/api/hr/personnel-performance/badge/me', route => route.fulfill({
    json: { badge: { state: 'UNEVALUATED', levelCode: 'COMPANION', labelFa: 'همراه', meaningFa: 'با ماست', officialResult: false, version: 1 } },
  }));
  await page.goto('/dashboard/sales');

  const sidebar = page.locator('[data-dashboard-sidebar]');
  const topbar = page.locator('[data-dashboard-topbar]');
  const footer = sidebar.locator('.sds-dashboard-sidebar-footer');
  const accountTrigger = footer.getByRole('button', { name: 'حساب کاربری' });
  const accountMenu = page.getByRole('menu', { name: 'حساب کاربری' });
  await expect(topbar.getByRole('button', { name: 'حساب کاربری' })).toHaveCount(0);
  await expect(sidebar).toBeVisible();
  const topbarBox = await topbar.boundingBox();
  const desktopSidebarBox = await sidebar.boundingBox();
  expect(topbarBox).not.toBeNull();
  expect(desktopSidebarBox).not.toBeNull();
  expect(topbarBox!.x).toBe(0);
  expect(topbarBox!.width).toBe(1440);
  expect(desktopSidebarBox!.y).toBe(topbarBox!.y + topbarBox!.height + 8);
  expect(await backgroundAlpha(sidebar)).toBeLessThanOrEqual(0.05);
  const desktopRail = sidebar.locator('.sds-dashboard-rail');
  expect(await backgroundAlpha(desktopRail)).toBeLessThanOrEqual(0.05);
  await accountTrigger.click();
  await expect(accountMenu.getByRole('menuitem', { name: /نشان رشد: همراه/ })).toBeVisible();
  expect((await accountMenu.boundingBox())!.y).toBeLessThan((await accountTrigger.boundingBox())!.y);
  await page.keyboard.press('Escape');
  await expect(accountTrigger).toBeFocused();
  const railSections = sidebar.locator('.sds-dashboard-rail > [data-sidebar-section]');
  expect(await railSections.count()).toBeGreaterThanOrEqual(3);
  expect(await railSections.evaluateAll((sections) => {
    const rail = sections[0]?.parentElement;
    if (!rail) return false;
    const railColor = getComputedStyle(rail).backgroundColor;
    return sections.every((section) => {
      const color = getComputedStyle(section).backgroundColor;
      return color === 'rgba(0, 0, 0, 0)' || color === 'transparent' || color === railColor;
    });
  })).toBe(true);
  const desktopShellDecoration = await sidebar.evaluate((element) => {
    const style = getComputedStyle(element);
    return { borderLeftWidth: style.borderLeftWidth, boxShadow: style.boxShadow };
  });
  expect(desktopShellDecoration.borderLeftWidth).toBe('0px');
  expect(desktopShellDecoration.boxShadow).toBe('none');
  await expect(sidebar.locator('[data-dashboard-sidebar-surface]')).toHaveCount(0);

  const collapsedSidebarBox = await sidebar.boundingBox();
  expect(collapsedSidebarBox).not.toBeNull();
  expect(collapsedSidebarBox!.width).toBe(80);

  const collapsedTheme = sidebar.getByRole('button', { name: /فعال‌کردن حالت/ });
  const collapsedLogout = sidebar.getByRole('button', { name: 'خروج' });
  const collapsedThemeBox = await collapsedTheme.boundingBox();
  const collapsedLogoutBox = await collapsedLogout.boundingBox();
  expect(collapsedThemeBox).not.toBeNull();
  expect(collapsedLogoutBox).not.toBeNull();
  expect(collapsedThemeBox!.width).toBe(collapsedLogoutBox!.width);
  expect(collapsedThemeBox!.height).toBe(collapsedLogoutBox!.height);
  const activeCollapsedItem = sidebar.locator('a[aria-current="page"]').first();
  const activeCollapsedItemBox = await activeCollapsedItem.boundingBox();
  const activeCollapsedIconBox = await activeCollapsedItem.locator('.sds-dashboard-nav-icon').boundingBox();
  expect(activeCollapsedItemBox).not.toBeNull();
  expect(activeCollapsedIconBox).not.toBeNull();
  expect(Math.abs(
    activeCollapsedItemBox!.x + activeCollapsedItemBox!.width / 2 -
      (activeCollapsedIconBox!.x + activeCollapsedIconBox!.width / 2),
  )).toBeLessThanOrEqual(1);
  const collapsedRows = sidebar.getByRole('navigation', { name: 'ناوبری فضای کاری' }).locator(':scope > div > div');
  expect(await collapsedRows.evaluateAll((rows) => rows.every((row) => {
    const icon = row.querySelector<HTMLElement>('.sds-dashboard-nav-icon');
    if (!icon) return true;
    const rowBox = row.getBoundingClientRect();
    const iconBox = icon.getBoundingClientRect();
    return Math.abs(
      rowBox.left + rowBox.width / 2 - (iconBox.left + iconBox.width / 2),
    ) <= 1;
  }))).toBe(true);

  const railHandle = sidebar.getByRole('button', { name: 'بازکردن منو' });
  const glassHandle = railHandle.locator('.sds-dashboard-sidebar-handle-surface');
  await expect(railHandle).toHaveAttribute('aria-expanded', 'false');
  const handleBox = (await glassHandle.boundingBox())!;
  expect(handleBox.height).toBeGreaterThan(handleBox.width * 1.5);
  await expect(glassHandle).toHaveCSS('backdrop-filter', /blur\(/);
  await railHandle.click();
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(256);
  expect(await backgroundAlpha(desktopRail)).toBeGreaterThan(0.95);
  const expandedThemeBox = await sidebar.getByRole('button', { name: /فعال‌کردن حالت/ }).boundingBox();
  const expandedLogoutBox = await sidebar.getByRole('button', { name: 'خروج' }).boundingBox();
  expect(expandedThemeBox).not.toBeNull();
  expect(expandedLogoutBox).not.toBeNull();
  expect(Math.abs(
    expandedThemeBox!.y + expandedThemeBox!.height / 2 -
      (expandedLogoutBox!.y + expandedLogoutBox!.height / 2),
  )).toBeLessThanOrEqual(1);

  const workspaceTrigger = sidebar.locator('button[aria-haspopup="listbox"]');
  const triggerLabel = workspaceTrigger.getByText('فروش', { exact: true });
  const triggerIcons = workspaceTrigger.locator('svg');
  await expect(triggerIcons).toHaveCount(2);
  const triggerCenters = await Promise.all([
    verticalCenter(triggerIcons.nth(0)),
    verticalCenter(triggerLabel),
    verticalCenter(triggerIcons.nth(1)),
  ]);
  expect(Math.max(...triggerCenters) - Math.min(...triggerCenters)).toBeLessThanOrEqual(2);
  const triggerLabelBox = await triggerLabel.boundingBox();
  const triggerChevronBox = await triggerIcons.nth(1).boundingBox();
  expect(triggerLabelBox).not.toBeNull();
  expect(triggerChevronBox).not.toBeNull();
  expect(triggerChevronBox!.x).toBeLessThan(triggerLabelBox!.x);
  await workspaceTrigger.click();
  const workspaceChoices = sidebar.getByRole('listbox', { name: 'فضای کاری' });
  const workspaceSurface = sidebar.locator('[data-erp-dropdown-material="glass"]').filter({
    has: page.getByRole('listbox', { name: 'فضای کاری' }),
  });
  await expect(workspaceSurface).toHaveCSS('backdrop-filter', /blur\(/);
  const workspaceChoice = workspaceChoices.getByRole('button').first();
  const choiceCenters = await Promise.all([
    verticalCenter(workspaceChoice.locator('svg')),
    verticalCenter(workspaceChoice.locator('strong')),
  ]);
  expect(Math.max(...choiceCenters) - Math.min(...choiceCenters)).toBeLessThanOrEqual(2);
  await sidebar.getByRole('button', { name: 'بستن فهرست فضاهای کاری' }).click({ position: { x: 2, y: 2 } });
  const contracts = sidebar.getByRole('button', { name: /قراردادها/ });
  await expect(contracts).toBeVisible();
  await expect(contracts).toHaveCSS('background-image', 'none');
  await expect(contracts).toHaveCSS('border-top-width', '0px');
  await expect(workspaceTrigger).toHaveCSS('background-image', 'none');

  const contractLabel = contracts.getByText('قراردادها', { exact: true });
  const contractIcons = contracts.locator('svg');
  await expect(contractIcons).toHaveCount(2);
  const rowCenters = await Promise.all([
    verticalCenter(contractIcons.nth(0)),
    verticalCenter(contractLabel),
    verticalCenter(contractIcons.nth(1)),
  ]);
  expect(Math.max(...rowCenters) - Math.min(...rowCenters)).toBeLessThanOrEqual(3);

  await contracts.click();
  const allContracts = sidebar.getByRole('link', { name: /همه قراردادها/ });
  await expect(allContracts).toBeVisible();
  const childCenters = await Promise.all([
    verticalCenter(allContracts.locator('svg').first()),
    verticalCenter(allContracts.getByText('همه قراردادها', { exact: true })),
  ]);
  expect(Math.max(...childCenters) - Math.min(...childCenters)).toBeLessThanOrEqual(3);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const salesDashboard = sidebar.getByRole('link', { name: 'داشبورد فروش', exact: true });
  await salesDashboard.hover();
  expect(await contrastAgainst(salesDashboard, '.sds-dashboard-rail')).toBeGreaterThanOrEqual(4.5);

  const workspaceNavigation = sidebar.getByRole('navigation', { name: 'ناوبری فضای کاری' });
  const logout = sidebar.getByRole('button', { name: 'خروج' });
  await expect(workspaceNavigation).toBeVisible();
  await expect(logout).toBeVisible();
  const navigationBox = await workspaceNavigation.boundingBox();
  const logoutBox = await logout.boundingBox();
  expect(navigationBox).not.toBeNull();
  expect(logoutBox).not.toBeNull();
  expect(navigationBox!.y + navigationBox!.height).toBeLessThanOrEqual(logoutBox!.y);

  await sidebar.getByRole('button', { name: 'فعال‌کردن حالت روشن' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await backgroundAlpha(sidebar)).toBeLessThanOrEqual(0.05);
  await expect(workspaceNavigation).toBeVisible();
  await expect(logout).toBeVisible();

  await sidebar.getByRole('button', { name: 'جمع‌کردن منو' }).click();
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(80);
  expect(await backgroundAlpha(sidebar)).toBeLessThanOrEqual(0.05);
  await expect(sidebar.getByRole('button', { name: 'خروج' })).toBeVisible();
  await contracts.click();
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(256);
  await expect(allContracts).toBeVisible();

  const topbarBrand = topbar.getByRole('img', { name: 'Sabalan ERP' });
  await expect(topbarBrand).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const hamburger = topbar.locator('button[aria-label="بازکردن منوی اصلی"]');
  await expect(topbarBrand).toBeHidden();

  await hamburger.click();
  await expect(sidebar).toBeVisible();
  await expect(sidebar.getByRole('img', { name: 'Sabalan ERP' })).toBeVisible();
  await expect(sidebar).toHaveAccessibleName('فروش');
  await expect(sidebar).toHaveAttribute('aria-modal', 'true');
  const closeDrawer = sidebar.getByRole('button', { name: 'بستن منوی اصلی' });
  await expect(closeDrawer).toBeFocused();
  await expect.poll(() => sidebar.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  const backdrop = sidebar.locator('[data-dashboard-drawer-backdrop]');
  await expect(backdrop).toHaveCSS('backdrop-filter', /blur\(/);
  await expect(page.locator('[data-dashboard-content]')).toHaveCSS('filter', 'none');
  await expect(sidebar).toHaveCSS('filter', 'none');
  await expect(sidebar).toHaveCSS('border-radius', '0px');
  await expect(sidebar).toHaveCSS('border-left-width', '0px');
  expect(await backgroundAlpha(backdrop)).toBeLessThan(0.95);
  const primaryAction = sidebar.locator('.sds-dashboard-sidebar-footer').getByRole('link', { name: 'ایجاد قرارداد' });
  await expect(primaryAction).toHaveAttribute('href', '/dashboard/sales/contracts/create');
  await expect(sidebar.getByRole('button', { name: /فعال‌کردن حالت/ })).toBeVisible();
  const mobileLogout = sidebar.getByRole('button', { name: 'خروج' });
  await expect(mobileLogout).toBeInViewport();

  await page.setViewportSize({ width: 390, height: 540 });
  const footerPosition = () => footer.evaluate(element => ({
    top: element.getBoundingClientRect().top,
    height: element.getBoundingClientRect().height,
  }));
  const footerBeforeScroll = await footerPosition();
  const scrollRegion = sidebar.locator('.sds-dashboard-sidebar-navigation');
  await expect.poll(() => scrollRegion.evaluate(element => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop;
  })).toBeGreaterThan(0);
  expect(await footerPosition()).toEqual(footerBeforeScroll);

  await sidebar.getByRole('button', { name: 'فعال‌کردن حالت تیره' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await backgroundAlpha(backdrop)).toBeLessThan(0.95);
  await expect(mobileLogout).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(sidebar).toBeHidden();
  await expect(hamburger).toBeFocused();
  await expect(hamburger).toHaveAttribute('aria-expanded', 'false');
  await page.setViewportSize({ width: 390, height: 844 });
  await hamburger.click();
  await page.mouse.click(8, 705);
  await expect(sidebar).toBeHidden();
  await expect(page.locator('[data-dashboard-content]')).toHaveCSS('filter', 'none');

  await hamburger.click();
  await accountTrigger.click();
  await expect(accountMenu.getByRole('menuitem')).toHaveCount(5);
  await page.keyboard.press('End');
  await expect(accountMenu.getByRole('menuitem', { name: 'خروج' })).toBeFocused();
  await page.keyboard.press('Home');
  const badgeTrigger = accountMenu.getByRole('menuitem', { name: /نشان رشد: همراه/ });
  await expect(badgeTrigger).toBeFocused();
  await expect(badgeTrigger.getByText('همراه', { exact: true })).toHaveCount(0);
  const badgeBox = (await badgeTrigger.boundingBox())!;
  const identityBox = (await accountMenu.locator('.sds-account-menu-identity').boundingBox())!;
  expect(badgeBox.x + badgeBox.width / 2).toBeLessThan(identityBox.x + identityBox.width / 2);
  expect(badgeBox.y).toBeLessThan(identityBox.y + identityBox.height / 2);
  await page.keyboard.press('ArrowDown');
  await expect(accountMenu.getByRole('menuitem', { name: 'امور شخصی' })).toBeFocused();
  await badgeTrigger.click();
  const badgeDialog = page.getByRole('dialog', { name: 'خلاصه نشان رشد' });
  await expect(badgeDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(badgeDialog).toBeHidden();
  await expect(sidebar).toBeVisible();
  await expect(accountTrigger).toBeFocused();
  await accountTrigger.click();
  await page.keyboard.press('Escape');
  await expect(accountMenu).toBeHidden();
  await expect(accountTrigger).toBeFocused();
  await expect(sidebar).toBeVisible();

  await page.unrouteAll({ behavior: 'wait' });
  await page.goto('/dashboard/sales/contracts?status=DRAFT');
  await hamburger.click();
  const contractsToggle = workspaceNavigation.getByRole('button', { name: 'قراردادها', exact: true });
  await expect(contractsToggle).toHaveAttribute('aria-expanded', 'false');
  await contractsToggle.click();
  await expect(contractsToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(contractsToggle.locator('.sds-dashboard-chevron')).toHaveCSS('transform', 'matrix(-1, 0, 0, -1, 0, 0)');
  await expect(workspaceNavigation.getByRole('link', { name: 'پیش‌نویس‌ها' })).toHaveAttribute('aria-current', 'page');
  await expect(workspaceNavigation.locator('[aria-current="page"]')).toHaveCount(1);
  await expect(workspaceNavigation.locator('.sds-dashboard-submenu[data-expanded] .sds-dashboard-nav-row').first()).toHaveCSS('border-top-width', '0px');
  await contractsToggle.click();
  await expect(workspaceNavigation.getByRole('link', { name: 'پیش‌نویس‌ها' })).toHaveCount(0);
});

test('Sales landing groups its destinations and adapts the glass action and compact navigation', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await page.route('**/api/dashboard/route-availability?*', route => route.fulfill({ json: { success: true, data: { allowed: true } } }));
  await page.route('**/api/sales/commercial-settings', route => route.fulfill({ json: { success: true, data: { canManage: true } } }));
  await page.route('**/api/sales/commitments/personal', route => route.fulfill({
    json: { success: true, data: { month: '1405-09', commitments: [
      { metric: 'FINALIZED_CONTRACT', label: 'قرارداد قطعی', percentage: 35, actualToman: '3500000', remainingToman: '6500000' },
    ] } },
  }));
  let inquiryStatus = 200;
  await page.route('**/api/partner/workspaces/query-v2', route => {
    if (route.request().postDataJSON().summaryOnly !== true) return route.continue();
    return route.fulfill({
      status: inquiryStatus,
      json: inquiryStatus === 200
        ? { success: true, data: { schemaVersion: 2, purpose: 'RESPONDER_WORKSPACE', actorId: 'local-sales-user', inquiries: [], contractCounts: { pending: 3, answered: 0, history: 0 } } }
        : { success: false, code: inquiryStatus === 403 ? 'FORBIDDEN' : 'INTEGRITY_CONFLICT', error: 'Test response' },
    });
  });
  await page.goto('/dashboard/sales');

  const main = page.locator('[data-dashboard-main]');
  const landing = main.locator('.sds-landing');
  const topbar = page.locator('[data-dashboard-topbar]');
  const title = topbar.getByRole('heading', { name: 'داشبورد فروش', exact: true, level: 1 });
  const bell = topbar.getByRole('button', { name: /^اعلان‌ها/ });
  await expect(title).toBeVisible();
  await expect(page.getByRole('heading', { name: 'داشبورد فروش', exact: true })).toHaveCount(1);
  await expect(landing.getByRole('heading', { level: 1 })).toHaveCount(0);
  await expect(topbar.getByRole('img', { name: 'Sabalan ERP' })).toBeVisible();
  await expect(bell).toBeVisible();
  expect(Math.abs(await verticalCenter(title) - await verticalCenter(bell))).toBeLessThan(2);
  await expect(landing.getByText('سبلان', { exact: true })).toHaveCount(0);
  const landingBox = await landing.boundingBox();
  const mainBox = await main.boundingBox();
  expect(landingBox).toEqual(mainBox);
  expect(landingBox!.y + landingBox!.height).toBeGreaterThanOrEqual(900);
  const header = await landing.locator('.sds-landing-header').boundingBox();
  const groups = await landing.locator('.sds-landing-groups').boundingBox();
  expect(header).toMatchObject({ x: landingBox!.x, width: landingBox!.width });
  expect(groups!.width).toBe(1152);
  expect(Math.abs(groups!.x + groups!.width / 2 - (landingBox!.x + landingBox!.width / 2))).toBeLessThan(1);
  await expect(landing.getByRole('link', { name: 'داشبورد اصلی' })).toHaveCount(0);
  const titleCenter = await verticalCenter(title);
  expect(titleCenter).toBeLessThan(await verticalCenter(landing.getByRole('link', { name: 'ایجاد قرارداد', exact: true })));
  expect(await contrastAgainst(title, '[data-dashboard-topbar]')).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({ path: testInfo.outputPath('sales-header-laptop-dark.png') });

  await page.getByRole('button', { name: 'فعال‌کردن حالت روشن' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await contrastAgainst(title, '[data-dashboard-topbar]')).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({ path: testInfo.outputPath('sales-header-laptop-light.png') });

  const destinations = [
    ['مشاهده قراردادها', '/dashboard/sales/contracts'],
    ['استعلام‌های همکار', '/dashboard/sales/partner-inquiries?view=pending'],
    ['ایجاد قرارداد', '/dashboard/sales/contracts/create'],
    ['ایجاد مشتری', '/dashboard/crm/customers/create?workspace=sales'],
    ['ایجاد محصول', '/dashboard/sales/products/create'],
    ['گزارش فروش', '/dashboard/sales/reports'],
    ['تنظیمات فروش', '/dashboard/sales/settings'],
    ['قراردادها و پرونده‌های فروش', '/dashboard/sales/partner-cases'],
    ['ثبت حسابداری فروشندگان', '/dashboard/sales/reports?view=accounting-registered&period=month'],
  ] as const;

  for (const [name, href] of destinations) {
    await expect(main.getByRole('link', { name: new RegExp(name) })).toHaveAttribute('href', href);
  }

  const work = main.getByRole('region', { name: 'کارهای فروش' });
  const reports = main.getByRole('region', { name: 'گزارش‌ها و تنظیمات' });
  await expect(work.getByRole('link', { name: /استعلام‌های همکار/ })).toContainText('۳ در انتظار');
  await expect(reports.getByRole('link', { name: 'گزارش فروش' })).toBeVisible();
  const cards = main.locator('.sds-shortcut-list');
  await expect(cards).toHaveCount(2);
  expect(await cards.evaluateAll(elements => elements.every(element => getComputedStyle(element).overflow === 'clip'))).toBe(true);
  const create = main.getByRole('link', { name: 'ایجاد قرارداد', exact: true });
  await expect(create).toHaveAttribute('data-erp-refracting', 'true');
  await expect(create.locator('canvas')).toBeVisible();
  await expect(create).toHaveCSS('min-height', '44px');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const lens = create.locator('canvas');
  const rest = await lens.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  await create.hover();
  await page.mouse.down();
  await expect.poll(() => lens.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())).not.toBe(rest);
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await expect.poll(() => lens.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())).toBe(rest);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const badge of ['عملیات روزانه', 'پرکاربرد', 'CRM', 'کاتالوگ', 'تحلیل']) {
    await expect(main.getByText(badge, { exact: true })).toHaveCount(0);
  }

  await page.setViewportSize({ width: 320, height: 844 });
  const progress = topbar.getByRole('button', { name: /^پیشرفت اهداف فروش/ });
  await progress.click();
  await expect(progress).toHaveAttribute('aria-expanded', 'true');
  await expect(title).toBeVisible();
  const progressPanel = topbar.getByRole('region', { name: /^اهداف فروش/ });
  const [titleBox, progressBox] = await Promise.all([title.boundingBox(), progressPanel.boundingBox()]);
  expect(titleBox!.x).toBeGreaterThanOrEqual(progressBox!.x + progressBox!.width - 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await progress.press('Escape');
  await expect(progress).toHaveAttribute('aria-expanded', 'false');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect(topbar.getByRole('img', { name: 'Sabalan ERP' })).toHaveCount(0);
  await expect(topbar.getByRole('button', { name: 'بازکردن منوی اصلی' })).toBeVisible();
  expect(Math.abs(await verticalCenter(title) - await verticalCenter(bell))).toBeLessThan(2);
  expect(await contrastAgainst(title, '[data-dashboard-topbar]')).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({ path: testInfo.outputPath('sales-header-phone-light.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  const mobileNavigation = page.getByRole('navigation', { name: 'ناوبری فروش' });
  await expect(mobileNavigation).toBeVisible();
  await expect(mobileNavigation.getByRole('link')).toHaveCount(5);
  await expect(mobileNavigation.getByRole('link', { name: 'داشبورد' })).toHaveAttribute('aria-current', 'page');
  await expect(mobileNavigation.getByRole('link', { name: 'قراردادها' })).toHaveAttribute('href', '/dashboard/sales/contracts');
  await expect(mobileNavigation.getByRole('link', { name: 'مشتریان' })).toHaveAttribute('href', '/dashboard/crm/customers?workspace=sales');
  await expect(mobileNavigation.getByRole('link', { name: 'محصولات' })).toHaveAttribute('href', '/dashboard/sales/products');
  await expect(mobileNavigation.getByRole('link', { name: 'گزارش‌ها' })).toHaveAttribute('href', '/dashboard/sales/reports');
  await expect(mobileNavigation).toHaveText('');
  const dock = await mobileNavigation.boundingBox();
  expect(dock).toMatchObject({ width: 250, height: 50 });
  await expect(mobileNavigation.locator('.sds-mobile-nav-surface')).toHaveCSS('backdrop-filter', /blur\(/);
  await expect(mobileNavigation.locator('.sds-mobile-nav-indicator')).toHaveCount(1);
  expect(await mobileNavigation.getByRole('link').evaluateAll(links => links.every(link => {
    const box = link.getBoundingClientRect();
    return box.width >= 44 && box.height >= 44;
  }))).toBe(true);

  await page.locator('[data-dashboard-topbar]').getByRole('button', { name: 'بازکردن منوی اصلی' }).click();
  const mobileSidebar = page.locator('[data-dashboard-sidebar]');
  await mobileSidebar.getByRole('button', { name: 'فعال‌کردن حالت تیره' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await mobileSidebar.getByRole('button', { name: 'بستن منوی اصلی' }).first().click();
  await expect(mobileSidebar).toBeHidden();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect.poll(async () => (await topbar.boundingBox())?.y).toBe(0);
  expect(await contrastAgainst(title, '[data-dashboard-topbar]')).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({ path: testInfo.outputPath('sales-header-phone-dark.png') });

  const finalCard = cards.last();
  await finalCard.scrollIntoViewIfNeeded();
  // A nearest scroll may leave a card behind the fixed mobile bar; verify it is reachable at page end.
  await page.mouse.move(195, 400);
  await page.mouse.wheel(0, 10_000);
  await expect.poll(async () => {
    const card = await finalCard.boundingBox();
    const navigation = await mobileNavigation.boundingBox();
    return card && navigation ? card.y + card.height - navigation.y : Infinity;
  }).toBeLessThanOrEqual(0);
  await expect(finalCard).toBeVisible();
  await expect(mobileNavigation).toBeVisible();
  expect(
    await contrastAgainst(
      cards.filter({ hasText: 'گزارش فروش' }).getByText('گزارش فروش', { exact: true }),
      '.sds-shortcut-list',
    ),
  ).toBeGreaterThanOrEqual(4.5);
  expect(
    await contrastAgainst(
      mobileNavigation.getByRole('link', { name: 'داشبورد' }),
      'a',
    ),
  ).toBeGreaterThanOrEqual(3);

  inquiryStatus = 500;
  await page.reload();
  const inquiryError = work.getByRole('alert');
  await expect(inquiryError).toHaveText('دریافت استعلام‌های همکار ممکن نشد');
  await expect(inquiryError).toHaveCSS('color', 'rgb(243, 165, 178)');
  await expect(work.getByRole('link', { name: /استعلام‌های همکار/ })).toHaveCount(0);
  inquiryStatus = 403;
  const denial = page.waitForResponse(response => response.url().endsWith('/api/partner/workspaces/query-v2') && response.status() === 403);
  await page.reload();
  await denial;
  await expect(work.getByRole('link', { name: 'ایجاد مشتری' })).toBeVisible();
  await expect(inquiryError).toHaveCount(0);

  await mobileNavigation.getByRole('link', { name: 'مشتریان' }).click();
  await expect(page).toHaveURL(/\/dashboard\/crm\/customers\?workspace=sales$/);
  await expect(page.getByRole('navigation', { name: 'ناوبری فروش' }).getByRole('link', { name: 'مشتریان' })).toHaveAttribute('aria-current', 'page');

  await page.goto('/dashboard/crm/customers');
  await expect(page.getByRole('navigation', { name: 'ناوبری فروش' })).toHaveCount(0);
  const customerCollection = page.waitForResponse(response => response.url().includes('/api/crm/customers?') &&
    [200, 304].includes(response.status()));
  await page.goto('/dashboard/crm/customers?workspace=sales');
  await customerCollection;
  const productsLink = page.getByRole('navigation', { name: 'ناوبری فروش' }).getByRole('link', { name: 'محصولات' });
  await expect(productsLink).toHaveAttribute('href', '/dashboard/sales/products');
  await Promise.all([
    page.waitForURL(/\/dashboard\/sales\/products$/),
    productsLink.click(),
  ]);
  await expect(page.getByRole('navigation', { name: 'ناوبری فروش' }).getByRole('link', { name: 'محصولات' })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.dashboard-shell')).toHaveClass(/sds-neumorphic-scope/);
});

test('shared header shows the page title once across workspace dashboards', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await login(page);
  const topbar = page.locator('[data-dashboard-topbar]');
  const routes = [
    { path: '/dashboard/sales/contracts', workspace: 'فروش', title: 'قراردادهای فروش' },
    { path: '/dashboard/hr', workspace: 'منابع انسانی', title: /^(داشبورد|فضای کاری) منابع انسانی$/ },
    { path: '/dashboard/security', workspace: 'گارد', title: 'داشبورد گارد' },
    { path: '/dashboard/logistics', workspace: 'لجستیک', title: 'داشبورد لجستیک' },
    { path: '/dashboard/bi', workspace: 'هوش تجاری', title: 'داشبورد هوش تجاری' },
  ];

  for (const { path, workspace, title } of routes) {
    await page.goto(path);
    const workspaceLabel = topbar.getByText(workspace, { exact: true });
    const heading = topbar.getByRole('heading', { name: title, exact: true, level: 1 });
    await expect(heading).toBeVisible({ timeout: 45_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(workspaceLabel).toHaveCount(0);
    for (const width of path === '/dashboard/sales/contracts' ? [1440, 508, 390] : [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(heading).toHaveCSS('font-size', width === 1440 ? '24px' : '18px');
      const bell = topbar.getByRole('button', { name: /^اعلان‌ها/ });
      await expect(bell).toBeVisible();
      expect(Math.abs(await verticalCenter(heading) - await verticalCenter(bell))).toBeLessThan(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    }
    if (path === '/dashboard/hr') await topbar.screenshot({ path: testInfo.outputPath('shared-header-hr-phone.png') });
  }
});

test('Sales settings use glass fields, actions and a draggable capsule in both themes', async ({ page }) => {
  await login(page);
  await page.goto('/dashboard/sales/settings');
  const scope = page.locator('.dashboard-shell[data-erp-material="glass"]');
  const control = scope.locator('.sds-glass-choice');
  const lens = control.locator('.sds-glass-choice-lens');
  const deadline = control.getByRole('button', { name: 'مهلت قراردادها' });
  const credit = control.getByRole('button', { name: 'اعتبار فروشندگان' });
  await expect(lens).toBeVisible();
  await expect(deadline).toHaveAttribute('aria-pressed', 'true');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => document.documentElement.setAttribute('data-theme', value), theme);
    await expect(scope.getByRole('spinbutton')).toHaveCSS('background-image', /linear-gradient/);
    await expect(scope.getByRole('button', { name: 'ذخیره مهلت' })).toHaveCSS('background-image', /linear-gradient/);
    const start = (await deadline.boundingBox())!;
    const end = (await credit.boundingBox())!;
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 8 });
    await expect(control).toHaveAttribute('data-dragging', '');
    await page.mouse.up();
    await expect(credit).toHaveAttribute('aria-pressed', 'true');
    await credit.press('ArrowRight');
    await expect(deadline).toHaveAttribute('aria-pressed', 'true');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(lens).toHaveCSS('transition-duration', '0s');
  await credit.click();
  await expect(credit).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('the glass capsule follows a touch drag from the selected label without losing capture', async ({ browser, baseURL, browserName }) => {
  test.skip(browserName !== 'chromium', 'Native touch dispatch uses the Chromium input protocol.');
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await login(page);
    await page.goto('/dashboard/sales/settings');
    const control = page.locator('.sds-glass-choice');
    const from = control.getByRole('button', { name: 'مهلت قراردادها' });
    const to = control.getByRole('button', { name: 'اعتبار فروشندگان' });
    const lens = control.locator('.sds-glass-choice-lens');
    const touch = await context.newCDPSession(page);
    await expect(from).toHaveAttribute('aria-pressed', 'true');
    const start = (await from.boundingBox())!;
    const end = (await to.boundingBox())!;
    const x = start.x + start.width / 2;
    const y = start.y + start.height / 2;
    const delta = end.x + end.width / 2 - x;
    const original = (await lens.boundingBox())!.x;
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const fraction of [0.2, 0.4, 0.65, 1]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + delta * fraction, y }] });
    }
    await expect(control).toHaveAttribute('data-dragging', '', { timeout: 2000 });
    await expect.poll(async () => Math.abs((await lens.boundingBox())!.x - original)).toBeGreaterThan(20);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(to).toHaveAttribute('aria-pressed', 'true');
    await expect(control).not.toHaveAttribute('data-dragging', '');
  } finally {
    await context.close();
  }
});

test('the glass switch can be dragged from the thumb and released with touch', async ({ browser, baseURL, browserName }) => {
  test.skip(browserName !== 'chromium', 'Native touch dispatch uses the Chromium input protocol.');
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await login(page);
    await page.goto('/dashboard/security/settings/report-structure');
    await page.getByRole('button', { name: 'دسته‌بندی جدید' }).tap();
    const sheet = page.getByRole('dialog', { name: 'دسته‌بندی جدید' });
    const control = sheet.getByRole('switch', { name: 'استفاده از نوع گزارش' });
    const thumb = control.locator('[data-switch-thumb]');
    await expect(control).toHaveAttribute('aria-checked', 'true');
    const start = (await thumb.boundingBox())!;
    const x = start.x + start.width / 2;
    const y = start.y + start.height / 2;
    const touch = await context.newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const distance of [7, 14, 21, 28]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - distance, y }] });
    }
    await expect(control).toHaveAttribute('data-dragging', '', { timeout: 2000 });
    await expect.poll(async () => (await thumb.boundingBox())!.x).toBeLessThan(start.x - 10);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(control).toHaveAttribute('aria-checked', 'false');
    await expect(control).not.toHaveAttribute('data-dragging', '');
  } finally {
    await context.close();
  }
});
