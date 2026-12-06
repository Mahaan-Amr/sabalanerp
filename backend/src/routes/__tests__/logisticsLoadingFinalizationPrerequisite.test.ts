import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { prisma } from '../../lib/prisma';
import router from '../logistics';

test('ordinary drafts report the same canonical allocation prerequisite in the register, detail and dashboard', async t => {
  const rows = [
    { id: 'legacy', status: 'DRAFT', drafts: [], driverAssignments: [] },
    { id: 'canonical', status: 'DRAFT', drafts: [{ id: 'allocation' }], driverAssignments: [] },
    { id: 'finalized', status: 'FINALIZED', drafts: [], driverAssignments: [] },
  ].map(row => ({ ...row, sourceKind: 'SALES_CONTRACT', customer: { firstName: 'علی', lastName: 'امیری' },
    lines: [], corrections: [], canonicalAllocationRevisions: [] }));

  // Use the real route handlers and replace persistence only. Middleware and
  // database permissions are covered separately by the Logistics read scope.
  const stub = (target: any, method: string, implementation: unknown) => {
    const original = target[method];
    target[method] = implementation;
    t.after(() => { target[method] = original; });
  };
  stub(prisma, '$transaction', async (read: (tx: unknown) => unknown) => read({
    $queryRaw: async () => [],
    partnerOperationsControl: { findUnique: async () => null },
    partnerSaleCase: { findMany: async () => [] },
    guardDriverQueueTurn: { count: async () => 0 },
    logisticsLoading: {
      count: async () => 0,
      findMany: async ({ include }: { include: { _count?: { select: { canonicalAllocationDrafts?: boolean } } } }) =>
        rows.map(row => ({ ...row, ...(include._count?.select.canonicalAllocationDrafts && {
          _count: { canonicalAllocationDrafts: row.drafts.length },
        }) })),
    },
  }));
  stub(prisma.logisticsLoading, 'findUnique', async ({ where }: { where: { id: string } }) => {
    const row = rows.find(row => row.id === where.id);
    return row && { ...row, canonicalAllocationDrafts: row.drafts };
  });
  stub(prisma.crossWorkspaceDuty, 'findFirst', async () => null);

  const invoke = async (path: string, id?: string) => {
    const route = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods.get).route;
    let resultBody: any;
    const res = {
      setHeader() {},
      status(status: number) { assert.equal(status, 200); return res; },
      json(body: unknown) { resultBody = body; return res; },
    };
    await route.stack.at(-1).handle({ params: { id }, query: {}, user: { id: randomUUID() } }, res);
    return resultBody?.data;
  };

  const expected = ['CANONICAL_ALLOCATION_REQUIRED', 'CANONICAL_ALLOCATION_PRESENT', null];
  const register = await invoke('/loadings');
  assert.deepEqual(register.map((row: any) => row.finalizationPrerequisite), expected);
  const dashboard = await invoke('/dashboard');
  assert.deepEqual(dashboard.recent.map((row: any) => row.finalizationPrerequisite), expected);
  assert.equal((await invoke('/loadings/:id', 'legacy')).finalizationPrerequisite, expected[0]);
  assert.equal((await invoke('/loadings/:id', 'canonical')).finalizationPrerequisite, expected[1]);
});
