import { chromium, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { withReceiptExercise } from '../backend/src/services/__tests__/customerReceiptExercise';
import { assertHttpReady, inspectLocalComposeProject } from './design-system-e2e-preflight.mjs';

// This runner is deliberately outside the deployed application. Chrome gets
// a fresh context, no existing cookies and no access to the operational API.
async function main() {
  const root = resolve(process.cwd(), '..');
  inspectLocalComposeProject(root);
  const origin = 'http://127.0.0.1:3000';
  await assertHttpReady(origin + '/login', 'sabalanerp-local frontend');
  const interactive = process.argv.includes('--interactive');
  const source = new URL('postgresql://postgres@127.0.0.1:55432/sabalanerp?schema=public&connection_limit=5&pool_timeout=10');
  source.password = process.env.LOCAL_POSTGRES_PASSWORD || 'sabalanerp-local-only';
  await withReceiptExercise(source.href, async ({ id, f, base, headers, sessionId, read }) => {
    const browser = await chromium.launch({ channel: 'chrome', headless: !interactive });
    try {
      const context = await browser.newContext({ locale: 'fa-IR', timezoneId: 'Asia/Tehran', serviceWorkers: 'block' });
      await context.routeWebSocket('**/*', socket => socket.close());
      const account = '/dashboard/accounting/customer-accounts/' + encodeURIComponent(id);
      const ledger = '/api/accounting/ledger';
      const allowed = new URL(base).pathname;
      const profile = (await read()).profile;
      if (!profile) throw new Error('Missing synthetic receipt profile');
      const profileCollections = '/customer-accounts/' + encodeURIComponent(profile.id) + '/collections';
      const statements = ['xlsx', 'pdf'].map(format => '/customer-profiles/' + profile.id + '/export.' + format);
      statements.push('/customer-profiles/' + profile.id + '/statement');
      const user = { id: f.actor.id, firstName: 'حسابدار', lastName: 'آموزشی', role: 'ADMIN', isActive: true };
      await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        const path = url.pathname;
        const method = request.method();
        if (method === 'GET' && (path === account || path.startsWith('/_next/static/') ||
          /\.(woff2?|png|svg|ico)$/.test(path) && !path.startsWith('/api/'))) return route.continue();
        if (!path.startsWith('/api/')) return route.abort();
        if (path.startsWith(ledger + '/')) {
          const endpoint = path.slice(ledger.length);
          const canRead = method === 'GET' && (endpoint === allowed || endpoint === allowed + '/context'
            || endpoint === allowed + '/treasury/allocation-intent' || statements.includes(endpoint)
            || /^\/vouchers\/[a-zA-Z0-9_-]+\/evidence$/.test(endpoint));
          const postPaths = [
            '/treasury', '/treasury/status', '/treasury/allocation-intent', '/treasury/allocation-intent/status',
            '/treasury/allocation-intent/cancel', '/treasury/allocation-intent/reconcile', '/operations', '/opening-attribution', '/collections',
          ];
          const canWrite = method === 'POST' && (endpoint === profileCollections || postPaths.some(suffix => endpoint === allowed + suffix));
          if (!canRead && !canWrite) return route.fulfill({ status: 403, json: { success: false } });
          const response = await fetch(new URL(base).origin + endpoint + url.search, {
            method, headers, redirect: 'error', body: canWrite ? request.postData() : undefined,
          });
          return route.fulfill({ status: response.status, contentType: response.headers.get('content-type') ?? 'application/json',
            body: Buffer.from(await response.arrayBuffer()) });
        }
        if (method !== 'GET') return route.abort();
        const data = path.endsWith('/dashboard/profile')
          ? { ...user, username: user.id, permissions: { features: [], workspaces: [{ workspace: 'accounting', permissionLevel: 'admin' }] } }
          : path.endsWith('/auth/me') ? user : path.endsWith('/workspace-permissions/user-workspaces')
          ? [{ workspace: 'accounting', permission: 'admin' }] : { items: [], total: 0, notifications: [], unreadCount: 0 };
        return route.fulfill({ json: { success: true, data, session: { id: sessionId } } });
      });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      await page.goto(origin + account);
      await expect(page.getByRole('heading', { name: /تمرین حسابداری/ })).toBeVisible({ timeout: 20000 });
      if (interactive) {
        console.log('جلسه تمرینی است. برای پایان و حذف داده‌های تمرین، پنجره را ببندید.');
        await page.waitForEvent('close', { timeout: 0 });
        return;
      }
      await page.getByRole('button', { name: 'سایر عملیات', exact: true }).click();
      for (const name of ['اصلاح دریافت', 'تطبیق ابزار یا اصلاح بانک دریافت']) {
        if (!await page.getByRole('button', { name, exact: true }).isEnabled()) throw new Error('عملیات غیرفعال است ' + name);
      }
      await page.getByRole('button', { name: 'لغو دریافت', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'لغو دریافت' });
      await dialog.getByRole('combobox', { name: 'منبع وجه' }).click();
      await page.getByRole('option', { name: /۵۰۰٬۰۰۰٬۰۰۰/ }).click();
      await expect(dialog.getByText(/بدهکار.*۲۸۰٬۰۰۰ ریال/)).toBeVisible();
      await dialog.getByRole('textbox', { name: 'دلیل / شرح عملیات' }).fill('لغو دریافت تمرینی بدون واریز');
      await dialog.getByRole('textbox', { name: 'مرجع مستندات' }).fill('TRAINING-LOCAL');
      await dialog.getByRole('checkbox', { name: /اطلاعات و اثر مالی/ }).check();
      await dialog.getByRole('button', { name: 'ثبت قطعی', exact: true }).click();
      await expect(dialog).toHaveCount(0, { timeout: 15000 });
      const result = await read();
      expect(result.netBalanceRials).toBe(280000n);
      expect(result.unallocatedCreditRials).toBe(0n);
      await page.getByText('پیگیری وصول', { exact: true }).first().click();
      const note = 'پیگیری آزمایشی مانده پس از لغو دریافت';
      await page.getByRole('textbox', { name: 'نتیجه پیگیری' }).fill(note);
      await page.getByRole('button', { name: 'ثبت پیگیری', exact: true }).click();
      await expect(page.getByText(note, { exact: true })).toBeVisible();
      await page.getByText('دریافت‌ها و چک‌ها', { exact: true }).click();
      await page.getByRole('button', { name: 'سند دریافت', exact: true }).click();
      const document = page.getByRole('dialog', { name: 'سند و مستندات' });
      await document.getByRole('button', { name: 'سند برگشت دریافت' }).click();
      await document.getByRole('button', { name: 'سند اصلی دریافت' }).click();
      await expect(document.getByRole('button', { name: 'سند برگشت دریافت' })).toBeVisible();
      console.log('Customer receipt browser rehearsal passed');
    } finally { await browser.close(); }
  });
}
main().catch(error => { console.error(error); process.exitCode = 1; });
