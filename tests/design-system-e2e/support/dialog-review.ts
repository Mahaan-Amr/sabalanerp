import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { setTheme } from './design-system';

export async function captureDialog(page: Page, dialog: Locator, testInfo: TestInfo, name: string) {
  await expect(dialog).toBeVisible();
  const originalViewport = page.viewportSize();
  const originalTheme = await page.locator('html').getAttribute('data-theme');
  for (const width of [1440, 390]) {
    const height = width === 390 ? 844 : 900;
    await page.setViewportSize({ width, height });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      const bounds = await dialog.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(-1);
      expect(bounds!.y).toBeGreaterThanOrEqual(-1);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height + 1);
      await dialog.screenshot({ path: testInfo.outputPath(`${name}-${width}-${theme}.png`) });
    }
  }
  if (originalViewport) await page.setViewportSize(originalViewport);
  if (originalTheme === 'light' || originalTheme === 'dark') await setTheme(page, originalTheme);
}
