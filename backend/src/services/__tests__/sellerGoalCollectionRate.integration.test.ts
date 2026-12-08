import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { amountInToman } from '../sellerCommitments/money';
import type { CommercialFinalityFact } from '../sellerCommitments/finalizedContracts';
import { allocateCustomerReceiptPrisma } from '../accountingCustomerTreasuryPrisma';
import { OPTIMIZER_DERIVED_QUANTITY_EVIDENCE_ORIGIN } from '../optimizerDerivedQuantityEvidence';
import { commercialProductValues } from '../sellerGoals/commercialProducts';
import { evaluateGoalMetric } from '../sellerGoals/metrics';
import { inFixture, mixedReceipt, ordinarySales, partnerReceiptFixture, url } from './sellerCommitmentReceiptFixture';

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
    const allocate = (amountRials: bigint, documentDate: Date) => allocateCustomerReceiptPrisma(tx, {
      treasuryTransactionId: receipt.id, allocations: [{openItemId: item.id, amountRials}],
      bookId: f.book.id, fiscalYearId: f.year.id, periodId: f.common.periodId, customerAdvanceLedgerId: f.advance.id,
      receivableLedgerId: f.receivable.id, documentDate, reason: f.common.reason, actor: f.actor,
      idempotencyKey: randomUUID(), correlationId: randomUUID()});
    const rate = (end: Date) => evaluateGoalMetric('COLLECTION_RATE', {saleKind: 'ORDINARY'}, {db: tx,
      sellerId: seller.userId, access: seller, start: new Date('2026-10-10T20:30:00Z'), end});
    await allocate(100n, received);
    const before = new Date('2026-10-14T20:30:00Z');
    assert.deepEqual(await rate(before), {actual: '50', evidence: [{id: 'row-1', occurredAt: received,
      reference: 'مطالبه سررسیدشده', value: '50', note: 'وصول 10 از 20 تومان'}]});
    const correctedOn = new Date('2026-10-16T10:00:00Z');
    // The correction writer is release-gated. Replay its historical posted evidence.
    const correctionId = randomUUID();
    const evidence = {receiptId: receipt.id, profileId: profile.id, kind: 'CORRECT_RECEIPT', amountRials: '140',
      expectedAmountRials: '100', reversals: [], occurredAt: correctedOn.toISOString(), reason: f.common.reason,
      reference: f.common.reference, idempotencyKey: correctionId};
    const correction = await post('CUSTOMER_RECEIPT_CORRECTION', correctionId, 40n, evidence, correctedOn);
    await tx.accountingCustomerReceiptAdjustment.create({data: {receiptId: receipt.id, kind: 'CORRECT_RECEIPT',
      deltaRials: '40', occurredAt: correctedOn, ledgerVoucherId: correction.id, idempotencyKey: correctionId,
      commandHash: correction.source.hash, reason: f.common.reason, reference: f.common.reference, createdBy: f.actor.id}});
    await allocate(40n, correctedOn);
    assert.equal((await rate(before)).actual, '50');
    assert.deepEqual(await rate(new Date('2026-10-20T20:30:00Z')), {actual: '70', evidence: [{id: 'row-1', occurredAt: received,
      reference: 'مطالبه سررسیدشده', value: '70', note: 'وصول 14 از 20 تومان'}]});
  });
});

test('approved Partner invoices count through the internal record without a customer contract id', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const received = new Date('2026-10-12T10:00:00Z');
    const {invoice, actorId, row} = await partnerReceiptFixture(db, tx, received);
    const context = {db: tx, sellerId: actorId,
      access: {userId: actorId, role: 'ADMIN', canManage: true, canCompany: true},
      start: new Date('2026-10-10T20:30:00Z'), end: new Date('2026-10-14T20:30:00Z')};
    const persisted = await tx.accountingFinancialRecord.findUniqueOrThrow({where: {id: invoice.id}, select: {contractId: true}});
    assert.equal(persisted.contractId, null);
    const filters = {saleKind: 'PARTNER'};
    assert.equal((await evaluateGoalMetric('ACCOUNTING_REGISTERED_COUNT', filters, context)).actual, '1');
    assert.equal((await evaluateGoalMetric('ACCOUNTING_REGISTERED_AMOUNT', filters, context)).actual,
      amountInToman(invoice.amount, invoice.currency)?.toFixed());
    const ownerId = row.profile.userId;
    await tx.salesContract.update({where: {id: row.customerContractId}, data: {realizedSellerId: ownerId}});
    const ownContext = {...context, sellerId: ownerId,
      access: {userId: ownerId, role: 'USER', departmentId: 'historical-department', canManage: false, canCompany: false}};
    assert.equal((await evaluateGoalMetric('ACCOUNTING_REGISTERED_COUNT', filters, ownContext)).actual, '1');
    assert.equal((await evaluateGoalMetric('ACCOUNTING_REGISTERED_COUNT', filters, context)).actual, '0');
  });
});

test('zero-sentinel longitudinal rows use the certified length in the immutable finality record', {skip: !url}, async () => {
  await inFixture(async (_db, tx) => {
    const date = new Date('2026-10-12T10:00:00Z');
    const {contracts: [contract], sellers: [seller]} = await ordinarySales(tx, {month: '1405-07', metric: 'CASH_RECEIPTS'}, date);
    const productId = randomUUID();
    const productRowId = randomUUID();
    const fact: CommercialFinalityFact = {
      sellerId: seller.userId, id: randomUUID(), contractId: contract.id, occurredAt: date,
      amount: '150', currency: 'IRR', reference: contract.contractNumber, customerId: contract.customerId,
      source: {kind: 'contract', contractId: contract.id}, saleKind: 'ORDINARY',
      contractData: {products: [{productId, productRowId, productType: 'longitudinal', quantity: '0',
        smartCutDerivedQuantity: true, smartCutPlan: {totalRequestedLengthM: '99'}}]},
    };
    const context = {db: tx, sellerId: seller.userId, access: seller, month: {start: date, end: date, key: '1405-07'}};
    assert.equal(await commercialProductValues(context, [fact], productId, 'M'), null);
    const certificate = {productRowId, unit: 'meter', sealedQuantity: '8.125',
      evidenceOrigin: OPTIMIZER_DERIVED_QUANTITY_EVIDENCE_ORIGIN};
    const certified = {...fact, certifiedCommercialQuantities: [certificate]};
    assert.deepEqual(await commercialProductValues(context, [certified], productId, 'M'),
      [{occurredAt: date, reference: 'ردیف محصول در قرارداد قطعی', value: '8.125'}]);
    assert.equal(await commercialProductValues(context, [{...fact, certifiedCommercialQuantities: [
      {...certificate, productRowId: 'other-row'},
    ]}], productId, 'M'), null);
  });
});
