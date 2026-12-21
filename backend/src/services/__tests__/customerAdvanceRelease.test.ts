import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceReleasePlan } from '../customerAdvanceRelease';

test('a reduction releases only the excess and preserves each reservation', () => {
  const receipt = { id: 'a', deltaRials: 3001n, reservedDeltaRials: 0n, originId: null };
  const credit = { ...receipt, id: 'b', deltaRials: 1000n };
  const rows = [receipt, credit, { ...receipt, id: 'r', originId: 'a', deltaRials: 0n, reservedDeltaRials: 3000n }];
  assert.deepEqual(advanceReleasePlan(rows, 3500n), [{ origin: receipt, amount: 1n }, { origin: credit, amount: 500n }]);
  assert.throws(() => advanceReleasePlan(rows, 0n), { code: 'ADVANCE_RESERVED' });
});
