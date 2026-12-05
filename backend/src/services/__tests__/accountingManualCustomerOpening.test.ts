import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma, PrismaClient } from '@prisma/client';
import { customerAccountOperationEvidence, recordCustomerAccountOperation, type CustomerAccountOperation } from '../accountingCustomerWorkspace';
import { hashAccountingEvidence } from '../accountingLedgerFoundation';

const command: CustomerAccountOperation = {
  kind: 'OPENING', amountRials: 280_000n, periodId: 'period', postingRuleId: 'posting-rule', counterAccountId: 'clearing',
  occurredAt: new Date('2026-10-01'), reason: 'Reviewed customer opening balance', reference: 'Sepidar customer statement',
  idempotencyKey: 'manual-opening-retry', confirmed: true, actor: { id: 'accountant', profile: 'ACCOUNTANT' },
  openingReview: {
    expectedSnapshotHash: 'a'.repeat(64), identityConfirmed: true, totalConfirmed: true,
    lines: [{ key: 'opening', kind: 'RECEIVABLE', amountRials: 280_000n, reference: 'Reviewed balance', existingSourceIds: [] }],
  },
};

test('a reviewed manual opening can replay its original result after the posting context has changed', async () => {
  const profile = { id: 'profile', legalEntityId: 'entity', partySourceId: 'customer', partySourceKind: 'CUSTOMER' };
  const review = {
    id: 'review', profileId: profile.id, createdBy: command.actor.id,
    commandHash: hashAccountingEvidence(customerAccountOperationEvidence(profile.partySourceId, command)),
    evidence: { voucherIds: ['voucher'] },
  };
  const transaction = {
    accountingCustomerProfile: { findUnique: async () => profile },
    crmCustomer: { findUnique: async () => null },
    accountingBook: { findFirst: async () => null },
    accountingCustomerOpeningReview: { findUnique: async () => review },
    $executeRaw: async () => 1,
  };
  const database = {
    $transaction: async (run: (tx: Prisma.TransactionClient) => Promise<unknown>) => run(transaction as unknown as Prisma.TransactionClient),
  } as unknown as PrismaClient;

  assert.deepEqual(await recordCustomerAccountOperation(database, profile.id, command), {
    profileId: profile.id, voucherId: 'voucher', openingReviewId: review.id,
  });
});
