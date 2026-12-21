const assert = require('node:assert/strict');
module.exports = async function allocate(ctx, mode) {
  const { mount, origin, cookies, load, db } = ctx;
  const previous = mode === 'previous';
  const scenario = await require('./seed.cjs')(ctx, mode === 'cheque');
  const { invoice, cheque, id, contractId, newNumber } = scenario;
  const entry = `import Flow from '@/features/accounting/CustomerAllocationWorkspace'
import Op from '@/features/accounting/CustomerAccountOperationFlow'
import Analytics from '@/features/accounting/CustomerAccountAnalytics'
import {AuthProvider} from '@/contexts/AuthContext'
import {accountingAPI} from '@/lib/api'
import {useState,useEffect} from 'react'
const id=${JSON.stringify(id)}
function App() {
  const [account, setAccount] = useState()
  const refresh = async () => setAccount((await accountingAPI.getCustomerWorkspace(id)).data.data)
  useEffect(() => { void refresh() }, [])
  if (!account) return null
  if (location.search === '?analytics') {
    return <Analytics account={account} openEvidence={() => {}} evidenceLoading={false} />
  }
  const ref = new URLSearchParams(location.search).get('reverse')
  if (ref) {
    return <Op kind="REVERSE_ALLOCATION" allocationId={ref} accountId={id}
      account={account} onClose={() => {}} onSaved={async () => {}} />
  }
  return <Flow accountId={id} account={account} onRefresh={refresh} />
}
render(<AuthProvider><App/></AuthProvider>)`;
  await mount({ entry, origin, cookies, previous }, async ({ page, expect }) => {
    await page.setViewportSize({ width: 1360, height: 1460 });
    page.setDefaultTimeout(12000);

    await page.clock.setFixedTime(new Date('2026-10-10T09:00:00Z'));
    const path = '/api/accounting/ledger/customer-accounts/' + encodeURIComponent(id);
    const read = async () => {
      const r = await page.request.get(path);
      assert.equal(r.status(), 200);
      return (await r.json()).data;
    };
    const a = await read();

    await page.goto('/dashboard/accounting/test');
    await page.getByRole('checkbox').first().click();

    const obligation = a.openItems.find((i) => i.sourceKind === (cheque ? 'BOUNCED_CHECK' : 'OPENING'));
    const label =
      obligation.invoiceNumber || obligation.description || obligation.ledgerVoucherId || obligation.id;
    const cash = a.receipts.find((r) => r.amountRials === '5000');
    assert.equal(a.receipts.length, cheque ? 2 : 1);
    if (cheque) {
      assert.equal(obligation.checkInstrumentId, cheque.checkInstrumentId);
      assert.equal(obligation.remainingRials, '3000');
      assert.equal(a.openItems.find((i) => i.id === invoice.id).remainingRials, '1500');
    }
    const btn = (name) => page.getByRole('button', { name, exact: true });
    const field = (name) => page.getByRole('textbox', { name, exact: true });
    for (const [target, value] of previous
      ? [[newNumber, '۱۲۳٫۴']]
      : [
          ['پیش‌دریافت قرارداد ' + a.contracts.find((c) => c.id === contractId).contractNumber, '۲۰۰'],
          [newNumber, '۱۵۰'],
          [label, '۱۰۰'],
        ]) {
      await page.getByRole('checkbox', { name: 'انتخاب ' + target, exact: true }).click();
      await field('تخصیص ' + target).fill(value);
      await expect(field('تخصیص ' + target)).toHaveValue(previous ? '123.4' : value);
    }
    if (previous) await btn('بررسی تخصیص').click();
    else {
      await page.getByRole('button', { name: /^سهم منابع و مانده هر مقصد/ }).click();
      await page.getByRole('button', { name: /^مشخصات ثبت/ }).click();
    }
    const review = page.getByRole('dialog');
    if (!previous)
      for (const expected of [
        '۴۵۰ تومان',
        '۵۰ تومان',
        'مانده فعلی ۳۰۰ تومان',
        'مانده پس از تخصیص ۲۰۰ تومان',
        '۱۴۰۵/۰۷/۱۸',
      ])
        await expect(page.locator('body')).toContainText(expected);
    await field('دلیل / شرح عملیات').fill('آزمون تخصیص ترکیبی');
    await field('مرجع مستندات').fill('مدرک آزمون');
    if (previous) await review.getByRole('checkbox').click();
    else await expect(review).toHaveCount(0);

    const endpoint = origin + path + '/treasury';

    if (!previous) {
      // Lose the request before delivery. A canceled intent must reject even a late POST.
      let canceled;
      await page.route(
        endpoint,
        async (route) => {
          canceled = route.request().postDataJSON();
          await route.abort();
        },
        { times: 1 },
      );
      await btn('ثبت تخصیص').click();
      await expect(btn('لغو درخواست تخصیص')).toBeVisible();
      await page.reload();
      await btn('ادامه بررسی درخواست قبلی').click();

      await btn('لغو درخواست تخصیص').click();
      await expect(review).toHaveCount(0);
      await expect(btn('ثبت تخصیص')).toBeEnabled();
      const stale = await page.request.post(endpoint, { data: canceled });
      assert.equal(stale.status(), 409, await stale.text());
      const clean = await read();
      assert.deepEqual(clean.openItems, a.openItems);
      assert.equal(clean.netBalanceRials, a.netBalanceRials);

      await expect(review).toHaveCount(0);
    }
    // Lose the response after commit, then recover the same command after reload.
    let response, body;
    await page.route(
      endpoint,
      async (route) => {
        body = route.request().postDataJSON();
        response = await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
    await btn(previous ? 'ثبت قطعی تخصیص' : 'ثبت تخصیص').click();
    await expect(btn(previous ? 'تلاش دوباره همان درخواست' : 'بررسی وضعیت درخواست')).toBeVisible();
    assert.ok(response.ok(), await response.text());
    await page.reload();
    await btn('ادامه بررسی درخواست قبلی').click();
    await expect(page.getByRole('dialog')).toContainText(previous ? '۱۲۳٫۴ تومان' : '۴۵۰ تومان');
    await btn('بررسی وضعیت درخواست').click();
    await expect(btn('بررسی وضعیت درخواست')).toHaveCount(0);

    const replay = await page.request.post(endpoint, { data: body });

    assert.ok(replay.ok());
    assert.deepEqual((await replay.json()).data, (await response.json()).data);
    const after = await read();

    if (previous) {
      assert.equal(body.sourceAllocations[0].allocations[0].amountRials, '1234');
      assert.equal(after.netBalanceRials, '-500');
      assert.equal(after.openItems.find((i) => i.invoiceNumber === newNumber).remainingRials, '266');
      return;
    }
    assert.equal(body.occurredAt, '2026-10-10T00:00:00.000Z');
    assert.deepEqual(
      body.designations.map((d) => [d.contractId, d.receiptId, d.amountRials]),
      [[contractId, cash.id, '2000']],
    );
    assert.deepEqual(
      body.sourceAllocations.map((s) => s.allocations.map((l) => l.amountRials).sort()),
      [['1000', '1500']],
    );
    assert.equal(a.netBalanceRials, '-500');

    await require('./reservations.cjs')({
      ...scenario,
      cash,
      obligation,
      label,
      db,
      load,
      read,
      after,
      page,
      expect,
    });
    if (cheque) return;
    const allocationId = (await response.json()).data.allocationIds[0];
    const { sourceAllocations, designations, ...base } = body;
    const denied = await page.request.post(endpoint, {
      data: { ...base, kind: 'REVERSE_ALLOCATION', allocationId, idempotencyKey: require('crypto').randomUUID() },
    });
    assert.equal(denied.status(), 403, await denied.text());
    const changed = await db.workspacePermission.updateMany({
      where: { userId: ctx.f.actor.id, workspace: 'accounting' },
      data: { permissionLevel: 'admin' },
    });
    assert.equal(changed.count, 1);
    await page.goto('/dashboard/accounting/test?reverse=' + allocationId);
    await field('دلیل / شرح عملیات').fill('شرح کامل برگشت تخصیص آزمایش');
    await field('مرجع مستندات').fill('مرجع برگشت آزمایش');
    await page.getByRole('checkbox', { name: /اطلاعات و اثر مالی/ }).click();
    const sent = page.waitForResponse(endpoint);
    await btn('ثبت قطعی').click();
    const reversal = await sent;
    assert.ok(reversal.ok(), await reversal.text());
    const repeated = await page.request.post(endpoint, { data: reversal.request().postDataJSON() });
    assert.deepEqual((await repeated.json()).data, (await reversal.json()).data);
    const amended = await read();
    assert.equal(amended.netBalanceRials, '-500');
    assert.equal(amended.openItems.find((i) => i.invoiceNumber === newNumber).remainingRials, '1500');
    assert.equal(amended.openItems.find((i) => i.sourceKind === 'OPENING').remainingRials, '3000');
  });
};
