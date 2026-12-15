import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { recordCustomerCollection } from '../accountingCustomerCollections';

const actor = { id: 'editor', profile: 'ACCOUNTANT' } as const;
const promise = { previousId: null, note: 'Called customer', reminderDate: '2099-01-01',
  promiseDate: '2099-01-02', amountRials: '9007199254740993' };

test('collection API refuses viewer writes, impossible dates and invalid promises before persistence', async () => {
  const db = {} as PrismaClient;
  await assert.rejects(recordCustomerCollection(db, 'profile', { ...actor, profile: 'VIEWER' }, promise), { status: 403 });
  for (const invalid of [{ reminderDate: '2099-02-29' }, { amountRials: '0' }, { promiseDate: null }, { note: ' ' }]) {
    await assert.rejects(recordCustomerCollection(db, 'profile', actor, { ...promise, ...invalid }), { status: 400 });
  }
});
test('a follow-up belongs to the authenticated editor and a stale update cannot overwrite the latest promise', async () => {
  const events: unknown[] = [];
  const db = {
    $transaction: async (run: (tx: object) => unknown) => run(db),
    $executeRaw: async () => 1,
    accountingCustomerProfile: { findUnique: async () => ({ id: 'profile', partySourceKind: 'CUSTOMER', partySourceId: 'customer' }) },
    crmCustomer: { findUnique: async () => ({ id: 'customer' }) },
    accountingBook: { findFirst: async () => ({ id: 'book' }) },
    user: { findUniqueOrThrow: async () => ({ firstName: 'Test', lastName: 'Editor' }) },
    accountingLedgerAuditEntry: {
      findFirst: async () => events[0] ?? null,
      findMany: async () => events,
      create: async ({ data }: { data: object }) => events.unshift({ ...data, id: String(events.length + 1) }),
    },
  } as unknown as PrismaClient;
  const first = await recordCustomerCollection(db, 'profile', actor, { ...promise, ownerId: 'other' });
  assert.equal(first[0].ownerId, 'editor');
  assert.equal(first[0].ownerName, 'Test Editor');
  await assert.rejects(recordCustomerCollection(db, 'profile', actor, promise), { status: 409 });
  const history = await recordCustomerCollection(db, 'profile', actor, {
    previousId: first[0].id, note: 'Resolved', reminderDate: null,
  });
  assert.equal(history.length, 2);
  assert.equal(history[0].reminderDate, null);
  assert.equal(history[1].amountRials, '9007199254740993');
});
