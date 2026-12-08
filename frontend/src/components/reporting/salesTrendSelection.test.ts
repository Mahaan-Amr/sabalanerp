import test from 'node:test';
import assert from 'node:assert/strict';
import { contractsForTrendPoint } from './salesTrendSelection';

test('a report chart click uses the credited period keys and can reopen a retained report', () => {
  const prior = { id: 'prior', createdAt: '2026-03-20T20:30:00Z', trendKeys: ['1404-12'] };
  const current = { id: 'current', createdAt: '2026-03-20T20:29:59Z', trendKeys: ['1405-01'] };
  assert.deepEqual(contractsForTrendPoint([prior, current], '1405-01'), [current]);
  const retained = { id: 'retained', reportingEventDates: ['2026-03-20T20:30:00Z'] };
  assert.deepEqual(contractsForTrendPoint([retained], '2026-03'), [retained]);
  assert.deepEqual(contractsForTrendPoint([retained], '2026-03-20'), [retained]);
});
