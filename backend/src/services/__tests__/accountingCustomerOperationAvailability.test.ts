import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma, PrismaClient } from '@prisma/client';
import { readCustomerWorkspaceContext, recordCustomerWorkspaceTreasury } from '../accountingCustomerWorkspace';

test('a missing book stays unavailable and a viewer cannot correct a receipt', async () => {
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
    reference: 'Evidence 1', idempotencyKey: 'closed-command', actor: { id: 'actor', profile: 'VIEWER' },
  }), { code: 'ACCOUNTING_WRITE_FORBIDDEN' });
});

test('historical rial accounts remain available for the relevant bank and cheque receipt dates', async () => {
  const activeBank = { id: 'current-bank', kind: 'BANK', currency: 'IRR', activeFrom: new Date('2025-01-01'), activeTo: null };
  const historicalBank = { ...activeBank, id: 'historical-bank', activeTo: new Date('2026-01-31') };
  const activeCash = { ...activeBank, id: 'current-cash', kind: 'CASH' };
  const historicalCash = { ...activeCash, id: 'historical-cash', activeTo: new Date('2026-01-31') };
  const activeForeignBank = { ...activeBank, id: 'foreign-bank', currency: 'USD' };
  const emptyList = { findMany: async () => [] };
  const database = {
    $transaction: async (run: (tx: object) => unknown) => run({}),
    accountingBook: { findFirst: async () => ({ id: 'book', legalEntityId: 'entity' }) },
    accountingCustomerProfile: { findUnique: async () => null },
    crmCustomer: { findUnique: async () => ({ id: 'customer', firstName: 'Test', lastName: 'Customer' }) },
    accountingPostingPeriod: { findMany: async () => [{ startsAt: new Date('2026-01-01'), endsAt: new Date('2026-01-31') }] },
    accountingCustomerPostingRule: emptyList,
    accountingLedgerAccount: emptyList,
    accountingParty: emptyList,
    accountingSupplierOpenItem: emptyList,
    accountingFinancialAccount: {
      findMany: async ({ where }: Prisma.AccountingFinancialAccountFindManyArgs) => {
        assert.deepEqual(where, { legalEntityId: 'entity', OR: [{ activeTo: null }, { currency: 'IRR' }] });
        return [activeBank, historicalBank, activeCash, historicalCash, activeForeignBank];
      },
    },
  } as unknown as PrismaClient;
  const context = await readCustomerWorkspaceContext(database, 'customer:customer');
  for (const action of [context.receiptCancellation, context.sourceShareWrites, context.chequeLifecycleWrites, context.chequeReceiptWrites])
    assert.equal(action.status, 'AVAILABLE');
  assert.deepEqual(context.financialAccounts, [activeBank, activeCash, activeForeignBank]);
  assert.deepEqual(context.bankFinancialAccounts, [activeBank, historicalBank]);
  assert.deepEqual(context.chequeFinancialAccounts, [activeBank, historicalBank, activeCash, historicalCash]);
});

function supplierContextDatabase(suppliers: object, obligations: object) {
  const emptyList = { findMany: async () => [] };
  const database = {
    accountingBook: { findFirst: async () => ({ id: 'book', legalEntityId: 'entity' }) },
    accountingCustomerProfile: { findUnique: async () => null },
    crmCustomer: { findUnique: async () => ({ id: 'customer', firstName: 'Test', lastName: 'Customer' }) },
    accountingPostingPeriod: emptyList,
    accountingCustomerPostingRule: emptyList,
    accountingLedgerAccount: emptyList,
    accountingFinancialAccount: emptyList,
    $transaction: async (run: (tx: object) => unknown) => run({}),
    accountingParty: suppliers,
    accountingSupplierOpenItem: obligations,
  } as unknown as PrismaClient;
  return database;
}

test('customer allocation reads no supplier rows even when the book has supplier debt', async () => {
  const database = supplierContextDatabase(
    { findMany: () => assert.fail('unnecessary supplier directory read') },
    { findMany: () => assert.fail('unnecessary supplier obligations read') },
  );
  const context = await readCustomerWorkspaceContext(database, 'customer:customer', { operation: 'ALLOCATION' });
  assert.deepEqual(context.supplierOpenItems, []);
  assert.deepEqual(context.suppliers, []);
});

test('endorsement loads obligations only after selecting a supplier, with exact outstanding rials', async () => {
  const directory = [{ id: 'supplier', displayName: 'Supplier' }];
  const database = supplierContextDatabase({ findMany: async () => directory }, {
    findMany: async ({ where }: Prisma.AccountingSupplierOpenItemFindManyArgs) => {
      assert.deepEqual(where, { invoice: { bookId: 'book' }, supplierPartyId: 'supplier' });
      return [{ id: 'debt', invoice: { supplierInvoiceNumber: 'S-1' }, supplierPartyId: 'supplier',
        amountRials: 9007199254740999n, allocations: [{ amountRials: 234n }] }];
    },
  });
  const scope = { operation: 'CHECK_ENDORSE' };
  const initial = await readCustomerWorkspaceContext(database, 'customer:customer', scope);
  assert.deepEqual(initial.suppliers, directory);
  assert.deepEqual(initial.supplierOpenItems, []);
  const selected = await readCustomerWorkspaceContext(database, 'customer:customer', { ...scope, supplierPartyId: 'supplier' });
  assert.deepEqual(selected.supplierOpenItems, [{ id: 'debt', invoiceNumber: 'S-1', supplierPartyId: 'supplier', remainingRials: 9007199254740765n }]);
});
