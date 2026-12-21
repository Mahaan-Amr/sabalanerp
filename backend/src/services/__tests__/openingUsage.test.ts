import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileCustomerOpening } from '../accountingCustomerOpening';

test('unverified historical usage cannot direct a posted source to a contract', () => {
  const snapshot = { snapshotHash: 'review', contracts: [{ id: 'contract' }], financialRecords: [],
    sources: [{ id: 'receipt:r', kind: 'CREDIT', amountRials: 1234n }] } as unknown as Parameters<typeof reconcileCustomerOpening>[0];
  const line = { key: 'r', kind: 'CREDIT' as const, amountRials: 1234n, existingSourceIds: ['receipt:r'],
    contractId: 'contract', reference: 'statement', designate: true };
  const review = { expectedSnapshotHash: 'review', identityConfirmed: true, totalConfirmed: true };
  assert.throws(() => reconcileCustomerOpening(snapshot, -1234n, { ...review, lines: [line] }), { code: 'OPENING_REVIEW_INVALID' });
  assert.equal(reconcileCustomerOpening(snapshot, -1234n, { ...review, lines: [{ ...line, usageConfirmed: true }] })[0].transferRials, 0n);
});

test('never inflate a matched remainder or quarantine a source already committed to dispatch', () => {
  const snapshot = { snapshotHash: 'review', contracts: [{ id: 'contract' }], financialRecords: [],
    sources: [{ id: 'receipt:r', kind: 'CREDIT', amountRials: 1234n, designatedRials: 100n }] } as unknown as Parameters<typeof reconcileCustomerOpening>[0];
  const line = { key: 'r', kind: 'CREDIT' as const, amountRials: 1234n, existingSourceIds: ['receipt:r'],
    contractId: 'contract', reference: 'statement' };
  const review = { expectedSnapshotHash: 'review', identityConfirmed: true, totalConfirmed: true };
  assert.throws(() => reconcileCustomerOpening(snapshot, -1234n, { ...review, lines: [line] }), { code: 'OPENING_REVIEW_INVALID' });
  assert.throws(() => reconcileCustomerOpening(snapshot, -1235n, { ...review,
    lines: [{ ...line, amountRials: 1235n, usageConfirmed: true, designate: true }] }), { code: 'OPENING_REVIEW_INVALID' });
});
