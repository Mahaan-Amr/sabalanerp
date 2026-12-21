const assert = require('node:assert/strict');
module.exports = async function operationForms({ origin, cookies, db, mount, f }, scenario) {
  const accountId = await f.customer();
  const entry = `import Flow from '@/features/accounting/CustomerAccountOperationFlow'
import {accountingAPI} from '@/lib/api'
const id=${JSON.stringify(accountId)}
const kind = new URLSearchParams(location.search).get('op') || 'RECEIPT'
accountingAPI.getCustomerWorkspace(id).then(({data}) => render(
  <Flow accountId={id} account={data.data} kind={kind}
    onClose={() => {}} onSaved={async () => render(<p>انجام شد</p>)} />
))`;
  await mount({ entry, origin, cookies }, async ({ page, expect }) => {
    const button = (name) => page.getByRole('button', { name, exact: true });
    const field = (name) => page.getByRole('textbox', { name, exact: true });
    async function choose(name, option) {
      await page.getByRole('combobox', { name, exact: true }).click();
      await page.getByRole('option', { name: option }).first().click();
    }

    await page.clock.setFixedTime(new Date('2026-10-10T09:00:00Z'));
    const accountPath = '/api/accounting/ledger/customer-accounts/' + encodeURIComponent(accountId);
    const read = async () => {
      const r = await page.request.get(accountPath);
      assert.equal(r.status(), 200);
      return (await r.json()).data;
    };
    const url = '/dashboard/accounting/test';
    async function save(ref, amount, op = false) {
      await field('دلیل / شرح عملیات').fill('شرح کامل عملیات آزمون');
      await field('مرجع مستندات').fill(ref);
      await page.getByRole('checkbox', { name: /اطلاعات و اثر مالی/ }).click();

      const endpoint = origin + accountPath + (op ? '/operations' : '/treasury');
      let first, commit;
      await page.route(
        endpoint,
        async (route) => {
          first = route.request().postDataJSON();
          const r = await route.fetch();
          commit = [r.status(), await r.json()];
          await route.abort();
        },
        { times: 1 },
      );
      const missed = page.waitForEvent('requestfailed', { predicate: (r) => r.url() === endpoint });
      await button('ثبت قطعی').click();
      await missed;
      assert.ok([200, 201].includes(commit[0]), JSON.stringify(commit));
      assert.equal(first.amountRials, amount);
      assert.equal(first.occurredAt, '2026-10-10T00:00:00.000Z');
      const replay = page.waitForResponse(endpoint);
      await button('ثبت قطعی').click();
      const r = await replay;
      assert.deepEqual(r.request().postDataJSON(), first);
      assert.ok(r.ok());
      await expect(page.getByText('انجام شد')).toBeVisible();

      return first;
    }

    const open = (op) => page.goto(url + '?op=' + op);
    const counter = () => choose('حساب مقابل', /حساب مقابل/);
    await scenario({ page, expect, save, open, counter, choose, field, button, url, read, db });
  });
};
