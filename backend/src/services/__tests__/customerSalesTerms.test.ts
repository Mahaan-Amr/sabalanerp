import test from 'node:test';
import assert from 'node:assert/strict';
import { historicalTerms } from '../customerSalesTerms';

test('legacy payment terms only expose commercial fields and retain exact amounts', () => {
  const rows = historicalTerms({ payment: { payments: [null, {
    method: 'CHECK', amount: '1234567890123.45', nationalCode: 'private', description: 'note', checkNumber: '0001',
  }] } }, 'IRT');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, '1234567890123.45');
  assert.equal(rows[0].currency, 'IRT');
  assert.equal(rows[0].notes, 'note');
  assert.equal(rows[0].checkNumber, '0001');
  assert.equal('nationalCode' in rows[0], false);
  assert.deepEqual(historicalTerms(null, 'IRT'), []);
});
