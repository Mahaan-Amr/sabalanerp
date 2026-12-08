import test from 'node:test';
import assert from 'node:assert/strict';
import { readProductPage } from '../lib/productSearch.ts';

test('public search keeps Persian matching and stops reading after its first fifty matches', async () => {
  const rows = Array.from({ length: 300 }, (_, n) => ({
    id: String(n), rowNumber: String(n), name: n % 2 ? 'سنگ كرم ۱۲' : 'تراورتن',
  }));
  const reads = [];
  const db = { product: { findMany: async ({cursor, take}) => {
    const start = cursor ? Number(cursor.id) + 1 : 0;
    const batch = rows.slice(start, start + take);
    reads.push(batch.length);
    return batch;
  } } };
  const page = await readProductPage(db, { audience: 'public', query: '12 کرم' });
  assert.deepEqual(page.products.map(p => p.id), rows.filter((_, n) => n % 2).slice(0, 50).map(p => p.id));
  assert.ok(reads.every(n => n <= 100));
  assert.ok(reads.reduce((sum, n) => sum + n, 0) < rows.length);
});
