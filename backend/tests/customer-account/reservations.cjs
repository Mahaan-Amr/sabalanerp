const assert = require('node:assert/strict');
module.exports = async ({
  invoice,
  cheque,
  cash,
  obligation,
  label,
  db,
  load,
  read,
  after,
  candidates,
  actor,
  loading,
  contractId,
  page,
  expect,
}) => {
  const receipt = cash,
    profileId = after.profile.id;
  const { accountingPartyId: partyId } = await db.accountingCustomerProfile.findUniqueOrThrow({
    where: { id: profileId },
  });
  const allocations = await db.accountingSettlementAllocationLine.findMany({
    where: { allocation: { treasuryTransactionId: receipt.id } },
    include: { openItem: true },
  });
  assert.deepEqual(allocations.map((x) => [x.openItem.sourceKind, x.amountRials.toFixed()]).sort(), [
    [obligation.sourceKind, '1000'],
    ['SALE', '1500'],
  ]);
  const service = load('./src/services/salesDispatchInvoice/service').createSalesInvoiceService(db, async () =>
    Buffer.from('synthetic pdf'),
  );
  const candidate = await db.accountingDispatchCandidate.findUniqueOrThrow({
    where: { id: candidates[0] },
    include: { allocationRevision: true },
  });
  const ctx = {
    actorId: actor.id,
    workspace: 'accounting',
    queueTurnId: candidate.allocationRevision.queueTurnId,
  };
  let invoiceId, oldLines;
  async function verify(reserved, history) {
    const account = await read();
    assert.deepEqual(
      account.openItems.map((i) => [i.sourceKind, i.originalRials, i.remainingRials]),
      [[obligation.sourceKind, '3000', '2000']],
    );
    assert.deepEqual(
      account.receipts
        .filter((r) => r.id === cash.id)
        .map((r) => [r.amountRials, r.designatedRials, r.freeRials, r.reservedRials, r.allocatedRials]),
      [['5000', '2000', '500', reserved, '2500']],
    );

    if (cheque) {
      assert.equal(account.openItems[0].id, obligation.id);
      assert.equal(account.openItems[0].checkInstrumentId, cheque.checkInstrumentId);
      assert.equal(account.receipts.find((r) => r.id === cheque.id).allocatedRials, '3000');
      const original = await db.accountingSettlementAllocationLine.findMany({
        where: { allocation: { treasuryTransactionId: cheque.id } },
      });
      assert.deepEqual(
        original.map((x) => [x.openItemId, x.amountRials.toFixed()]),
        [[invoice.id, '3000']],
      );
      assert.deepEqual(
        allocations.map((x) => [x.openItemId, x.amountRials.toFixed()]).sort(),
        [
          [invoice.id, '1500'],
          [obligation.id, '1000'],
        ].sort(),
      );
      const statement = await page.request.get(
        '/api/accounting/ledger/customer-profiles/' +
          encodeURIComponent(profileId) +
          '/statement?from=2026-10-05T00:00:00Z',
      );
      assert.equal(statement.status(), 200);
      const report = (await statement.json()).data;

      assert.equal(report.opening, '4500');
      assert.equal(report.closing, account.netBalanceRials);
      assert.ok(report.rows.every((row) => row.id !== cheque.id && row.at >= report.from));
      assert.deepEqual(
        report.rows.filter((r) => BigInt(r.credit) > BigInt(r.debit)).map((r) => [r.id, r.credit]),
        [[cash.id, '5000']],
      );
    }
    const movements = await db.accountingCustomerAdvanceMovement.findMany({
      where: { profileId },
      orderBy: { id: 'asc' },
    });

    assert.equal(movements[0].deltaRials.toFixed(), '2000');
    assert.deepEqual(
      movements.slice(1).map((m) => m.reservedDeltaRials.toFixed()),
      history,
    );
    for (const m of movements) {
      assert.equal(m.receiptId, receipt.id);
      assert.equal(m.contractId, contractId);
      if (m !== movements[0]) {
        assert.equal(m.originId, movements[0].id);
        assert.equal(m.invoiceId, invoiceId);
      }
    }
    const lines = await db.accountingLedgerLine.findMany({ where: { partyId }, orderBy: { id: 'asc' } });
    const net = lines.reduce((s, l) => s + BigInt(l.debitRials.toFixed()) - BigInt(l.creditRials.toFixed()), 0n);

    assert.equal(net, -500n);
    assert.equal(account.netBalanceRials, String(net));
    if (oldLines) assert.deepEqual(lines, oldLines);
    oldLines = lines;
    assert.equal(account.measures.length, 11);
    const metric = (key) => account.measures.find((m) => m.key === key);
    assert.equal(metric('net').amountRials, '-500');
    if (!cheque) assert.equal(metric('receipts').amountRials, '5000');
    assert.equal(metric('reserved').amountRials, reserved);
    if (!cheque)
      assert.deepEqual(
        metric('receipts').rows.map((r) => r.receiptId),
        [receipt.id],
      );
    assert.deepEqual(
      metric('reserved').rows.map((r) => r.amountRials),
      history,
    );
    for (const row of metric('reserved').rows) {
      assert.equal(row.receiptId, receipt.id);
      assert.equal(row.invoiceId, invoiceId);
      assert.equal(row.contractId, contractId);
      assert.equal(row.originId, movements[0].id);
    }
    if (cheque) return;
    await page.goto('/dashboard/accounting/test?analytics');
    await expect(page.locator('[data-measure]')).toHaveCount(11);
    for (const [key, value] of [
      ['receipts', '۵۰۰'],
      ['reserved', reserved === '800' ? '۸۰' : '۰'],
    ]) {
      const button = page.locator('[data-measure="' + key + '"] button');
      await expect(button).toContainText(value + ' تومان');
      await button.click();
      const detail = page.locator('[data-measure-detail="' + key + '"]');
      await expect(detail).toHaveCount(1);
      if (key === 'receipts' || history.length) await expect(detail).toContainText(receipt.id);
      if (key === 'reserved' && history.length)
        for (const id of [contractId, invoiceId, movements[0].id]) await expect(detail).toContainText(id);
    }
  }
  await verify('0', []);
  const issue = () => service.issue(ctx, loading.id, 'first-issue');
  invoiceId = (await issue()).id;
  assert.equal((await issue()).id, invoiceId);
  await verify('800', ['800']);
  for (let i = 0; i < 2; i++) await service.void(ctx, loading.id, invoiceId, 'ابطال جهت آزمون');
  await verify('0', ['800', '-800']);

  await page.goto('/dashboard/accounting/test');
  await expect(page.getByRole('checkbox', { name: 'انتخاب ' + label, exact: true })).toBeEnabled();
};
