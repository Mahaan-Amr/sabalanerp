const assert = require('node:assert/strict');
module.exports = async ({ page, expect, save, open, counter, choose, field, button, url, read, db }) => {
  await page.goto(url);
  await button('واریز بانکی').click();
  await expect(button('تاریخ عملیات')).toContainText('۱۴۰۵/۰۷/۱۸');
  const money = field('مبلغ واریز (تومان)');
  await money.fill('۱۲۳٫۴');
  await expect(money).toHaveValue('۱۲۳٫۴');
  await choose('حساب بانکی دریافت', /بانک آزمون/);
  await expect(page.getByText('۱۲۳٫۴ تومان', { exact: true })).toBeVisible();
  await save('single', '1234');
  const a = await read();
  assert.deepEqual(
    a.receipts.map((row) => row.amountRials),
    ['1234'],
  );
  assert.equal(a.netBalanceRials, '-1234');
  await page.reload();
  await expect(page.getByRole('dialog')).toContainText('۱۲۳٫۴ تومان');
  await button('افزودن ابزار دریافت').click();
  await choose('ابزار دریافت 2', /کارت/);
  for (const i of [1, 2]) {
    await field('پرداخت‌کننده واقعی')
      .nth(i - 1)
      .fill(i === 1 ? 'پرداخت اول' : 'پرداخت دوم');
    await field('مبلغ جزء (تومان)')
      .nth(i - 1)
      .fill('۱۲۳٫۴');
    await choose('حساب مالی جزء ' + i, /بانک آزمون/);
    await choose('معین جزء ' + i, /بانک/);
  }
  await field('کارمزد شرکت (تومان)').nth(1).fill('۰٫۴');
  await choose('معین هزینه جزء 2', /هزینه/);
  await expect(page.getByRole('dialog')).toContainText('۲۴۶٫۸ تومان');
  const mixed = await save('mixed', '2468');
  assert.deepEqual(
    mixed.parts.map((x) => [x.kind, x.amountRials, x.feeRials, x.payerName]),
    [
      ['BANK', '1234', '0', 'پرداخت اول'],
      ['CARD', '1234', '4', 'پرداخت دوم'],
    ],
  );
  const b = await read();
  assert.deepEqual(
    b.receipts.map((row) => row.amountRials),
    ['1234', '1234', '1234'],
  );
  assert.equal(b.netBalanceRials, '-3702');
  assert.equal(b.measures.find((m) => m.key === 'receipts').amountRials, '3702');
  const rows = await db.accountingTreasuryTransaction.findMany({ where: { profileId: b.profile.id } });

  assert.equal(rows.filter((r) => String(r.amountRials) === '1234').length, 3);
  await page.reload();
  await expect(page.getByRole('dialog')).toContainText('۳۷۰٫۲ تومان');
  const vouchers = [...new Set(rows.map((r) => r.postedVoucherId))];
  const lines = await db.accountingLedgerLine.findMany({ where: { voucherId: { in: vouchers } } });

  for (const voucherId of vouchers) {
    const group = lines.filter((l) => l.voucherId === voucherId);
    assert.ok(group.length >= 2);
    assert.equal(
      group.reduce((sum, l) => sum + BigInt(l.debitRials) - BigInt(l.creditRials), 0n),
      0n,
    );
  }
  assert.equal(vouchers.length, 3);
  assert.equal(lines.filter((l) => String(l.debitRials) === '1234').length, 3);
  const fees = await db.accountingLedgerLine.findMany({
    where: { evidenceType: 'CUSTOMER_RECEIPT_FEE', evidenceId: { in: rows.map((r) => r.id) } },
  });
  assert.deepEqual(fees.map((l) => [String(l.debitRials), String(l.creditRials)]).sort(), [
    ['0', '4'],
    ['4', '0'],
  ]);

  assert.equal(
    lines.reduce((sum, l) => sum + BigInt(l.creditRials), 0n),
    3702n,
  );
};
