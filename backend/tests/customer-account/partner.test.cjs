const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fixture = require('./fixture.cjs');

test('choose the Partner account and allocate to its internal sale in Persian', () =>
  fixture(async ({ db, load, f, origin, cookies, mount }) => {
    const { fixture: sale } = await load('./src/services/__tests__/partnerAccountingHistoricalReadSeed')
      .seedHistoricalAccountingRead(db, undefined, true, {}, true);
    const partnerId = 'partner:historical-account';
    const receipt = await load('./src/services/accountingCustomerWorkspace').recordCustomerWorkspaceTreasury(
      db, partnerId, { ...f.common, kind: 'RECEIPT', amountRials: 1500n, allocations: [],
        financialAccountId: f.financial.id, bankLedgerId: f.bank.id, idempotencyKey: randomUUID() },
    );
    const { id } = await db.accountingCustomerProfile.findFirstOrThrow({
      where: { partySourceKind: 'PARTNER', partySourceId: 'historical-account' },
    });
    const entry = `import List from '@/features/accounting/CustomerAccountsList'
import Flow from '@/features/accounting/CustomerAllocationWorkspace'
import {AuthProvider} from '@/contexts/AuthContext'
import {accountingAPI} from '@/lib/api'
import {useState,useEffect} from 'react'
function App() {
  const id = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop())
  const [account,setAccount] = useState()
  const refresh = async () => setAccount((await accountingAPI.getCustomerWorkspace(id)).data.data)
  useEffect(() => { if (id !== 'customer-accounts') void refresh() }, [])
  if (id === 'customer-accounts') return <List/>
  return account ? <Flow accountId={id} account={account} onRefresh={refresh}/> : null
}
render(<AuthProvider><App/></AuthProvider>)`;
    await mount({ entry, origin, cookies }, async ({ page, expect }) => {
      await page.clock.setFixedTime(new Date('2026-10-10T09:00:00Z'));
      await page.goto('/dashboard/accounting/customer-accounts');
      await page.getByRole('row').filter({ hasText: 'حساب داخلی همکار' })
        .getByText('مشاهده حساب مشتری').click();
      await page.waitForURL('**/' + id);
      await page.getByRole('checkbox').first().click();
      assert.equal(decodeURIComponent(new URL(page.url()).pathname.split('/').filter(Boolean).pop()), id);
      const target = 'پیش‌دریافت قرارداد ' + sale.row.internalRecord.recordNumber;
      await page.getByRole('checkbox', { name: 'انتخاب ' + target }).click();
      const field = name => page.getByRole('textbox', { name, exact: true });
      await field('تخصیص ' + target).fill('۱۲۳٫۴');
      await page.getByRole('button', { name: 'بررسی تخصیص' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('۱۲۳٫۴ تومان');
      await field('دلیل / شرح عملیات').fill('تخصیص به همکار');
      await field('مرجع مستندات').fill('مدرک آزمون');
      await dialog.getByRole('checkbox').click();
      const path = '/api/accounting/ledger/customer-accounts/' + encodeURIComponent(id);
      const posted = page.waitForResponse(r => r.url().endsWith(path + '/treasury') && r.request().method() === 'POST');
      await page.getByRole('button', { name: 'ثبت قطعی تخصیص' }).click();
      const result = await posted;
      assert.ok(result.ok(), await result.text());
      await page.reload();
      await page.getByText('گردش پیش‌دریافت قراردادها').click();
      await expect(page.getByText('تغییر اختصاص', { exact: false }).first()).toContainText('۱۲۳٫۴');
      const account = (await (await page.request.get(path)).json()).data;
      assert.equal(account.sourceKind, 'PARTNER');
      assert.deepEqual(account.contracts.map(c => c.id), [sale.row.internalRecordId]);
      assert.equal(account.contracts[0].advance.designatedRials, '1234');
      assert.equal(account.receipts.find(r => r.id === receipt.id).freeRials, '266');
      const moves = await db.accountingCustomerAdvanceMovement.findMany({ where: { receiptId: receipt.id } });
      assert.deepEqual(moves.map(m => [m.contractId, m.deltaRials.toString()]), [[sale.row.internalRecordId, '1234']]);
    });
  }));
