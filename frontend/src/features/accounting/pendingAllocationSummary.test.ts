import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingAllocationSummary } from './pendingAllocationSummary';

const owner = {id:'owner', firstName:'مینا', lastName:'محمدی'};
const command = {
  occurredAt:'2026-03-21T00:15:00.000Z', amountRials:'0', sourceAllocations:[],
  designations:[{amountRials:'9007199254740993'}],
};

test('a recovered contract-only request shows its exact amount and operation date to its owner', () => {
  const summary = pendingAllocationSummary(command, 'owner', owner, true);
  assert.equal(summary?.amount,'۹۰۰٬۷۱۹٬۹۲۵٬۴۷۴٬۰۹۹٫۳ تومان');
  assert.equal(summary?.owner,'مینا محمدی');
  assert.equal(summary!.operationDate, '۱۴۰۵/۰۱/۰۱');
});

test('mixed debt and advance requests count each source line and designation once', () => {
  const mixed = { ...command, sourceAllocations:[{ allocations:[{amountRials:'51'}, {amountRials:'10'}] }, {allocations:[{amountRials:'20'}]}],
    designations:[{amountRials:'19'}, {amountRials:'200'}] };
  assert.equal(pendingAllocationSummary(mixed, 'owner', owner, true)?.amount,'۳۰ تومان');
});

test('pending details are private after logout, account owner change or treasury permission loss', () => {
  assert.equal(pendingAllocationSummary(command, 'other', owner, true), undefined);
  assert.equal(pendingAllocationSummary(command, 'owner', null, true), undefined);
  assert.equal(pendingAllocationSummary(command, 'owner', owner, false), undefined);
});

test('request creation uses the server clock separately from the operation date', () => {
  const recovered = pendingAllocationSummary({...command, occurredAt:'2026-03-21T00:00:00Z'}, 'owner', owner, true, '2026-03-21T09:58:00Z');
  assert.match(recovered!.requestTime!, /۱۴۰۵\/۰۱\/۰۱.*۱۳:۲۸/);
  assert.equal(recovered!.operationDate, '۱۴۰۵/۰۱/۰۱');
  assert.equal(pendingAllocationSummary(command, 'owner', owner, true)?.requestTime, undefined);
});
