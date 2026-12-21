import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { loadingPage } from '../../backend/src/services/logisticsLoadingPage';

test('legacy clients receive their 100-row window while explicit pages retain 40 rows', async () => {
  const database = {
    async $queryRaw() {
      return [{ ids: [], page: 1, ALL: 101, DRAFT: 101, CANCELLED: 0, FINALIZED: 0 }];
    },
  } as unknown as Prisma.TransactionClient;
  const legacy = await loadingPage(database, Prisma.sql`true`, { search: '' });
  assert.equal(legacy.pagination.pageSize, 100);
  assert.equal(legacy.pagination.totalPages, 2);
  const current = await loadingPage(database, Prisma.sql`true`, { page: 1, search: '' });
  assert.equal(current.pagination.pageSize, 40);
  assert.equal(current.pagination.totalPages, 3);
});

import { compatibleLoadingPage } from '../../frontend/src/lib/compatibleLoadingPage';

test('a pinned new tab can search retained data after return and trusts paginated server responses', () => {
  const legacy = {success: true, data: [
    {id: 'a', loadingNumber: '123', status: 'DRAFT'},
    {id: 'b', loadingNumber: '124', status: 'CANCELLED', drivers: [{snapshot: {firstName: 'Ali'}}]},
  ]};
  const page = compatibleLoadingPage(legacy, {page: 3, search: '۱۲۳'});
  assert.deepEqual(page.data, [legacy.data[0]]);
  assert.deepEqual(page.pagination, {page: 1, totalPages: 1, total: 1, pageSize: 100,
    counts: {ALL: 1, DRAFT: 1, CANCELLED: 0, FINALIZED: 0}});
  assert.deepEqual(compatibleLoadingPage(legacy, {page: 1, search: 'ali'}).data, [legacy.data[1]]);
  assert.equal(compatibleLoadingPage(page, {page: 1, search: 'other'}), page);
});
