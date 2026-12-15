import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma, PrismaClient } from '@prisma/client';
import { readCustomerWorkspaceContext, recordCustomerWorkspaceTreasury } from '../accountingCustomerWorkspace';

test('customer context reports the same closure enforced for receipt correction', async () => {
  const database = {
    accountingBook: { findFirst: async () => null },
    crmCustomer: { findUnique: async () => ({ id: 'customer', firstName: 'Test', lastName: 'Customer' }) },
    $transaction: async (run: (tx: object) => unknown) => run({}),
  } as unknown as PrismaClient;
  const context = await readCustomerWorkspaceContext(database, 'customer:customer');
  assert.ok(context.sourceShareWrites.status === 'CLOSED');
  assert.match(context.sourceShareWrites.message, /در دسترس نیست/);
  await assert.rejects(recordCustomerWorkspaceTreasury(database, 'customer:customer', {
    kind: 'CORRECT_RECEIPT', amountRials: 10n, allocations: [], occurredAt: new Date('2026-01-01'),
    periodId: 'period', postingRuleId: 'rule', confirmed: true, reason: 'Correct receipt with evidence',
    reference: 'Evidence 1', idempotencyKey: 'closed-command', actor: { id: 'actor', profile: 'ACCOUNTING_MANAGER' },
  }), { code: 'CUSTOMER_SOURCE_SHARES_CLOSED', message: context.sourceShareWrites.message });
});

test('historical rial bank accounts are available only in the bank receipt context', async () => {
  const activeBank = { id: 'current-bank', kind: 'BANK', currency: 'IRR', activeTo: null };
  const historicalBank = { ...activeBank, id: 'historical-bank', activeTo: new Date('2026-01-31') };
  const activeCash = { ...activeBank, id: 'current-cash', kind: 'CASH' };
  const activeForeignBank = { ...activeBank, id: 'foreign-bank', currency: 'USD' };
  const emptyList = { findMany: async () => [] };
  const database = {
    $transaction: async (run: (tx: object) => unknown) => run({}),
    accountingBook: { findFirst: async () => ({ id: 'book', legalEntityId: 'entity' }) },
    accountingCustomerProfile: { findUnique: async () => null },
    crmCustomer: { findUnique: async () => ({ id: 'customer', firstName: 'Test', lastName: 'Customer' }) },
    accountingPostingPeriod: emptyList,
    accountingCustomerPostingRule: emptyList,
    accountingLedgerAccount: emptyList,
    accountingParty: emptyList,
    accountingSupplierOpenItem: emptyList,
    accountingFinancialAccount: {
      findMany: async ({ where }: Prisma.AccountingFinancialAccountFindManyArgs) => {
        assert.deepEqual(where, { legalEntityId: 'entity', OR: [{ activeTo: null }, { kind: 'BANK', currency: 'IRR' }] });
        return [activeBank, historicalBank, activeCash, activeForeignBank];
      },
    },
  } as unknown as PrismaClient;
  const context = await readCustomerWorkspaceContext(database, 'customer:customer');
  assert.equal(context.receiptCancellation.status, 'CLOSED');
  assert.deepEqual(context.financialAccounts, [activeBank, activeCash, activeForeignBank]);
  assert.deepEqual(context.bankFinancialAccounts, [activeBank, historicalBank]);
});
