import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { allocateCustomerReceiptPrisma } from '../accountingCustomerTreasuryPrisma';
import { evaluateGoalMetric } from '../sellerGoals/metrics';
import { inFixture, mixedReceipt, url } from './sellerCommitmentReceiptFixture';

test('range collection rate counts only valid cash allocated to a posted due obligation', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const received = new Date('2026-10-12T10:00:00Z');
    const {f, seller, contract, profile, post, common} = await mixedReceipt(db, tx,
      {month: '1405-07', metric: 'CASH_RECEIPTS'}, received);
    const controlEvidenceId = randomUUID();
    const sale = await post('CONTROL_TRANSFER', controlEvidenceId, 200n, {contractId: contract.id});
    const invoice = await tx.accountingCommercialCustomerInvoice.create({data: {profileId: profile.id, contractId: contract.id,
      contractVersion: 1, number: randomUUID(), ledgerVoucherId: sale.id, controlPolicyId: 'goal-fixture-policy', controlPolicyVersion: 1,
      controlEvidenceType: 'GUARD_PHYSICAL_EXIT', controlEvidenceId, controlEvidenceVersion: 1, controlEvidenceHash: randomUUID(),
      netRials: 200, taxRials: 0, grossRials: 200, issuedAt: received, dueAt: received}});
    const item = await tx.accountingCustomerOpenItem.create({data: {profileId: profile.id, contractId: contract.id,
      invoiceId: invoice.id, sourceKind: 'SALE', kind: 'RECEIVABLE', originalRials: 200, dueAt: received, postedAt: received}});
    const group = randomUUID();
    const id = group + ':bank';
    const voucher = await post('CUSTOMER_ACCOUNT_RECEIPT', id, 100n, {profileId: profile.id,
      parts: [{key: 'bank', kind: 'BANK', amountRials: '100', financialAccountId: f.financial.id}]});
    const receipt = await tx.accountingTreasuryTransaction.create({data: {...common, amountRials: 100, componentKind: 'BANK',
      receiptGroupId: group, idempotencyKey: id, sourceType: 'CUSTOMER_ACCOUNT_RECEIPT', sourceId: id,
      sourceHash: voucher.source.hash, postedVoucherId: voucher.id}});
    await allocateCustomerReceiptPrisma(tx, {treasuryTransactionId: receipt.id, allocations: [{openItemId: item.id, amountRials: 100n}],
      bookId: f.book.id, fiscalYearId: f.year.id, periodId: f.common.periodId, customerAdvanceLedgerId: f.advance.id,
      receivableLedgerId: f.receivable.id, documentDate: received, reason: f.common.reason, actor: f.actor,
      idempotencyKey: randomUUID(), correlationId: randomUUID()});
    const result = await evaluateGoalMetric('COLLECTION_RATE', {saleKind: 'ORDINARY'}, {db: tx,
      sellerId: seller.userId, access: seller, start: new Date('2026-10-10T20:30:00Z'), end: new Date('2026-10-14T20:30:00Z')});
    assert.deepEqual(result, {actual: '50', evidence: [{id: 'row-1', occurredAt: received,
      reference: 'مطالبه سررسیدشده', value: '50', note: 'وصول 10 از 20 تومان'}]});
  });
});
