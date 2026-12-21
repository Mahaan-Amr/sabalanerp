import assert from 'node:assert/strict';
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
