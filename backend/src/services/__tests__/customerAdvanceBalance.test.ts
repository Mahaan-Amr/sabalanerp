import assert from 'node:assert/strict';
import { recordPendingProduct } from '../customerAdvanceBalance';
import test from 'node:test';
import { awaitingExitValue } from '../customerAdvanceBalance';

test('physical exit, not invoice accounting or reserved loading, reduces discounted goods awaiting exit', () => {
  assert.equal(awaitingExitValue(5000n, [
    { gross: '400', contracted: '10', dispatched: '6' },
    { gross: '200', contracted: '4', dispatched: '0' },
  ]), 3000n);
  assert.equal(awaitingExitValue(5000n, [
    { gross: '400', contracted: '10', dispatched: '12' },
    { gross: '100', contracted: '4', dispatched: '0' },
  ]), 1000n);
});

test('retired returns preserve the original rate and only redelivery reopens goods', () => {
  const value=(contracted:string,dispatched:string)=>awaitingExitValue(9000n,[
    {gross:'10000',approvedGrossContracted:'10',contracted,dispatched}
  ]);
  assert.equal(value('10','6'),3600n);
  assert.equal(value('8','4'),3600n);
  assert.equal(value('10','4'),5400n);
  assert.equal(value('9','4'),4500n);
  assert.equal(value('0','0'),0n);
});

test('pending goods use exact physical quantities and omit completed lines',()=>{
  const pending=new Map<string,string[]>();
  recordPendingProduct(pending,'A','سنگ','squareMeter',{contracted:'1.2',physicallyDispatched:'0.91'});
  recordPendingProduct(pending,'A','تمام','count',{contracted:'2',physicallyDispatched:'2'});
  assert.deepEqual(pending.get('A'),['سنگ ۰٫۲۹ متر مربع']);
});
