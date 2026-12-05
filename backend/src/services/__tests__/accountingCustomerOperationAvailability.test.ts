import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { readCustomerWorkspaceContext, recordCustomerWorkspaceTreasury } from '../accountingCustomerWorkspace';

test('customer context reports the same closure enforced for receipt correction', async () => {
  const database = {
    accountingBook: { findFirst: async () => null },
    crmCustomer: { findUnique: async () => ({ id: 'customer', firstName: 'Test', lastName: 'Customer' }) },
    $transaction: async (run: (tx: object) => unknown) => run({}),
  } as unknown as PrismaClient;
  const context = await readCustomerWorkspaceContext(database, 'customer:customer');
  assert.equal(context.sourceShareWrites.status, 'CLOSED');
  assert.match(context.sourceShareWrites.message, /در دسترس نیست/);
  await assert.rejects(recordCustomerWorkspaceTreasury(database, 'customer:customer', {
    kind: 'CORRECT_RECEIPT', amountRials: 10n, allocations: [], occurredAt: new Date('2026-01-01'),
    periodId: 'period', postingRuleId: 'rule', confirmed: true, reason: 'Correct receipt with evidence',
    reference: 'Evidence 1', idempotencyKey: 'closed-command', actor: { id: 'actor', profile: 'ACCOUNTING_MANAGER' },
  }), { code: 'CUSTOMER_SOURCE_SHARES_CLOSED', message: context.sourceShareWrites.message });
});
