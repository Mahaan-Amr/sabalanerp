import { test } from '@playwright/test';
import { runCommitmentsJourney } from './support/commitments-journey';

test('a scoped manager assigns monthly targets and a seller reconciles 120% achievement', async ({page, browser, baseURL}) => {
  const seller = await browser.newContext({baseURL, locale: 'fa-IR', timezoneId: 'Asia/Tehran', viewport: {width: 390, height: 844}});
  try {
    await runCommitmentsJourney(page, await seller.newPage());
  } finally {await seller.close();}
});
