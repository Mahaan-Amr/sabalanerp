import test from 'node:test';
import assert from 'node:assert/strict';
import { receiptDestinations, receiptAdvances } from './receiptDestinations';

test('one target, two vouchers, exact amounts and no reversed lines', () => {
  const part = (id:string, amountRials:string, openItemId='invoice') => ({
    id, ledgerVoucherId:'voucher-'+id, createdAt:'2026-01-02', reversedAt:null,
    lines:[{openItemId,amountRials}],
  });
  const result = receiptDestinations({allocations:[
    part('first','300000000'), part('second','700000000'),
    {...part('released','500000000'),reversedAt:'2026-01-03'},
    part('other','1','another'),
  ]});
  assert.equal(result.length,2);
  assert.equal(result[0].amount.toString(),'1000000000');
  assert.deepEqual(result[0].entries.map(row=>row.voucher),['voucher-first','voucher-second']);
  assert.equal(result[1].amount.toString(),'1');
});

test('contract designations are net of releases and limited to the selected receipt', () => {
  const movement = (deltaRials:string,receiptId='a',contractId='c')=>({
    receiptId, contractId, deltaRials, reservedDeltaRials:'0', creditItemId:null,
    actorId:'actor', occurredAt:'2026-01-01', commandKey:'cmd', id:'id', reason:'test'
  });
  assert.deepEqual(receiptAdvances({advanceMovements:[
    movement('100'), movement('-75'), movement('50','b'), movement('10','a','other'), movement('-10','a','other')
  ]},'a'),[['c',BigInt(25)]]);
});
