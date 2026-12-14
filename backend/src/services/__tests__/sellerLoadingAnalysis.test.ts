import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { summarizeLoadingFacts, type LoadingAnalysisFact } from '../sellerLoadingAnalysis';

const date = new Date('2026-11-21T20:25:00Z');
const fact = (kind: LoadingAnalysisFact['kind'], key: string, quantity: string,
  overrides: Partial<LoadingAnalysisFact> = {}): LoadingAnalysisFact => ({
  kind, key, quantity, date, loadingId: 'loading', loadingNumber: '100', sellerId: 'seller',
  source: 'ordinary', stone: 'تراورتن', product: '10', name: 'سنگ', unit: 'squareMeter', ...overrides,
});

test('one multi-vehicle loading counts once across the combined period and shared sellers', () => {
  const first = [fact('exit', 'vehicle1', '30.000')];
  const next = [fact('exit', 'vehicle2', '15.000'), fact('exit', 'vehicle2', '5.000', { sellerId: 'other' })];
  assert.equal(summarizeLoadingFacts(first).loadingCount, 1);
  assert.equal(summarizeLoadingFacts(next).loadingCount, 1);
  const overall = summarizeLoadingFacts([...first, ...next]);
  assert.equal(overall.loadingCount, 1);
  assert.equal(overall.exitCount, 2);
  assert.equal(overall.amounts[0].loaded, '50.000');
});

test('returns deduplicate by case and unit totals stay exact without modifying departure counts', () => {
  const result = summarizeLoadingFacts([
    fact('exit', 'exit', '15.4875'), fact('return', 'return-case', '1.0001'),
    fact('return', 'return-case', '2.0002', { product: '20' }),
    fact('correction', 'change', '0.0001'), fact('exit', 'exit', '1', { unit: 'ton' }),
    fact('review', 'unknown', '600'),
  ]);
  assert.equal(result.loadingCount, 1);
  assert.equal(result.exitCount, 1);
  assert.equal(result.returnCount, 1);
  assert.equal(result.reviewCount, 1);
  assert.deepEqual(result.amounts, [
    { unit: 'squareMeter', loaded: '15.4875', returned: '3.0003', corrections: '0.0001', net: '12.4873' },
    { unit: 'ton', loaded: '1.000', returned: '0.000', corrections: '0.000', net: '1.000' },
  ]);
});
