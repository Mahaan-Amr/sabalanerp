import assert from 'node:assert/strict';
import test from 'node:test';
import { replacementPlan } from './customerFinanceDraft';
test('replacement amounts are Persian tomans and custody is determined by the residual and supplier', () => {
  const check = { status: 'RECEIVED', amountRials: '6000', replacedRials: '1000' };
  const draft = { cash: '۱۲۳٫۴', a: '۲۰۰', b: '۱۷۶٫۶' };
  const partial = replacementPlan(check, { cash: draft.cash });
  assert.equal(partial?.disposition, 'HELD');
  assert.equal(partial?.remainingRials, '3766');
  const full = replacementPlan(check, draft);
  assert.equal(full?.disposition, 'RETURNED');
  assert.deepEqual(full?.replacements.map(row => row.amountRials), ['1234', '2000', '1766']);
  assert.equal(replacementPlan({ ...check, status: 'ENDORSED' }, draft)?.disposition, 'SUPPLIER_PENDING');
  assert.equal(replacementPlan(check, { cash: '۵۰۰٫۱' }), undefined);
  assert.equal(replacementPlan(check, { cash: '۱۲۳٫۴۵' }), undefined);
});
