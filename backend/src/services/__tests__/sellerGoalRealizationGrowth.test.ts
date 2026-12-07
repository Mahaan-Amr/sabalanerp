import assert from 'node:assert/strict';
import { test } from 'node:test';
import { realizationCountGrowth } from '../sellerGoals/realizationGrowth';

const window = {
  start: new Date('2026-12-04T20:30:00Z'),
  end: new Date('2026-12-07T20:30:00Z'),
};

test('realization growth compares with the preceding equal Tehran calendar window', async () => {
  const result = await realizationCountGrowth(window, async ({start, end}) => {
    if (start.getTime() === window.start.getTime()) {
      assert.equal(end.toISOString(), '2026-12-07T20:30:00.000Z');
      return '4';
    }
    assert.equal(start.toISOString(), '2026-12-01T20:30:00.000Z');
    assert.equal(end.toISOString(), '2026-12-04T20:30:00.000Z');
    return '2';
  });
  assert.equal(result.actual, '100');
  assert.deepEqual(result.evidence.map(row => row.value), ['200', '-100']);
});

test('growth remains unavailable with a zero or unavailable baseline', async () => {
  for (const baseline of ['0', null]) {
    const result = await realizationCountGrowth(window, async period =>
      period.start.getTime() === window.start.getTime() ? '3' : baseline,
    );
    assert.deepEqual(result, {actual: null, evidence: []});
  }
});
