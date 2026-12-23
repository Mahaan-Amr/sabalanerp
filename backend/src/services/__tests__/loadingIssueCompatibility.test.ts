import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { createSalesInvoiceService } from '../salesDispatchInvoice/service';

const context = { actorId: 'staff', workspace: 'accounting' as const };
const command = { id: 'legacy-command', fingerprint: 'old-payload' };
const invoice = { id: 'historical', number: '12' };
function service(turns: string[], hasReceipt = false) {
  const grant = { findUnique: async () => null, findMany: async () => [] };
  const tx = {
    $queryRaw: async () => [],
    user: { findUnique: async () => ({ id: 'staff', role: 'ADMIN', isActive: true }) },
    featurePermission: grant, roleFeaturePermission: grant, workspacePermission: grant, roleWorkspacePermission: grant,
    salesDispatchInvoice: { findMany: async () => [{ ...invoice, queueTurnId: 'a', voidedAt: null }] },
    logisticsLoading: { findUnique: async () => ({ sourceKind: 'SALES_CONTRACT' }) },
    accountingDispatchCommand: { findFirst: async () => hasReceipt ? { result: { invoice, fingerprint: command.fingerprint } } : null },
    logisticsAllocationRevision: { findMany: async ({ where }: { where: { queueTurnId?: string } }) =>
      turns.filter(id => !where.queueTurnId || id === where.queueTurnId).map(queueTurnId => ({ queueTurnId })) },
  };
  return createSalesInvoiceService({ $transaction: async (run: (db: typeof tx) => unknown) => run(tx) } as unknown as PrismaClient);
}

test('ambiguous legacy issue requires refresh and trip selection before waybill recovery', async () => {
  await assert.rejects(service(['a', 'b']).prepareLoadingIssue(context, 'load', command),
    { status: 409, message: /به‌روزرسانی.*سفر.*انتخاب/ });
});

test('only an exact command replay bypasses trip selection', async () => {
  const api = service(['a', 'b'], true);
  assert.deepEqual(await api.prepareLoadingIssue(context, 'load', command), invoice);
  assert.deepEqual(await api.loadingIssueReceipt(context, 'load', command.id), invoice);
  await assert.rejects(api.prepareLoadingIssue({ ...context, queueTurnId: 'b' }, 'load',
    { ...command, fingerprint: 'changed-payload' }), { status: 409, message: /شناسه فرمان/ });
});

test('single-trip legacy and exact modern selections proceed, stale selectors fail before recovery', async () => {
  const api = service(['a']);
  assert.equal(await api.prepareLoadingIssue(context, 'load', command), undefined);
  assert.equal(await service(['a', 'b']).prepareLoadingIssue({ ...context, queueTurnId: 'b' }, 'load'), undefined);
  await assert.rejects(api.prepareLoadingIssue({ ...context, queueTurnId: 'b' }, 'load'), { status: 409 });
});

test('combined print never assumes the sole issued invoice identifies the intended trip', async () => {
  await assert.rejects(service(['a', 'b']).list(context, 'load', 'print'),
    { status: 409, message: /به‌روزرسانی.*سفر.*انتخاب/ });
});
