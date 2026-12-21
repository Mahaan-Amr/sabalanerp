const assert = require('node:assert/strict');
module.exports = async ({ page, expect, save, open, counter, choose, field, button, url, read, db }) => {
  await open('OPENING');
  await counter();
  await field('مانده کل تأییدشده (تومان)').fill('۱۲۳٫۴');
  await field('مانده باز تأییدشده قلم (تومان)').fill('۱۲۳٫۴');
  await field('مدرک تطبیق و شمول این قلم').fill('مرجع مستقل افتتاحیه');
  for (const name of [/هویت مشتری/, /مانده کل و شمول/]) await page.getByRole('checkbox', { name }).click();
  const initial = await save('opening', '1234', true);
  assert.equal(initial.openingReview.lines[0].amountRials, '1234');
  assert.equal((await read()).netBalanceRials, '1234');
  await open('RECEIPT');
  await button('چک').click();
  await field('شماره چک').fill(String(Date.now()));
  await field('بانک چک').fill('بانک آزمون');
  await field('مبلغ چک (تومان)').fill('۲۴۶٫۸');
  await choose('حساب مالی نگهداری چک', /بانک آزمون/);
  await choose('معین اسناد دریافتنی نزد صندوق', /اسناد دریافتنی نزد صندوق/);
  await button('سررسید چک').click();
  await page.getByRole('gridcell', { name: /۱۴۰۵\/۰۷\/۱۸/ }).click();
  const check = await save('face', '2468');
  assert.equal(check.cheque.dueAt, '2026-10-10T00:00:00.000Z');

  assert.equal((await read()).netBalanceRials, '-1234');
  await open('CHECK_SETTLE');
  await choose('منبع وجه', /۲۴۶٫۸/);
  await choose('حساب مالی', /بانک آزمون/);
  await field('مبلغ وصول‌شده (تومان)').fill('۱۲۳٫۴');
  await field('مبلغ پرداخت‌نشده (تومان)').fill('۱۲۳٫۴');
  await field('کارمزد شرکت (تومان)').fill('۰٫۴');
  await choose('معین هزینه وصول', /هزینه/);
  await expect(page.getByRole('dialog')).toContainText('۰٫۴ تومان');
  const settled = await save('settle', '1234');
  assert.equal(settled.unpaidRials, '1234');
  assert.equal(settled.feeRials, '4');
  const end = await read();
  assert.equal(end.receipts.length, 1);
  assert.equal(end.netBalanceRials, '0');
  assert.deepEqual(
    end.treasuryChecks.map((c) => [c.status, c.clearedRials, c.unpaidRials]),
    [['PARTIAL_SETTLED', '1234', '1234']],
  );
};
