import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { evaluateGoalMetric, evaluateTeamGoalMetric, goalTemplates } from '../sellerGoals/metrics';
import { evidenceRange } from '../sellerGoals/inputs';
import type { AccountingPaymentStatus, Prisma } from '@prisma/client';
import { allocateCustomerReceiptPrisma, confirmBankMatchPrisma, createReceivableCheckPrisma, importBankStatementLinePrisma,
  proposeBankMatchesPrisma, recordCustomerReceiptPrisma, reverseCustomerAllocationPrisma } from '../accountingCustomerTreasuryPrisma';
import { hashAccountingEvidence } from '../accountingLedgerFoundation';
import { recordCustomerAccountOperation } from '../accountingCustomerWorkspace';
import { inFixture, mixedReceipt, partnerReceiptFixture, url } from './sellerCommitmentReceiptFixture';

const key = 'CUSTOMER_CASH_COLLECTIONS';
const handover = new Date('2026-10-12T10:00:00Z');
const firstClearance = new Date('2026-10-13T20:30:00Z');
const secondClearance = new Date('2026-10-16T10:00:00Z');

function range(startsOn: string, endsOn: string) {
  return evidenceRange(new Date(startsOn), new Date(endsOn));
}

test('customer cash collections is an Accounting goal in Toman', () => {
  const definition = goalTemplates.find(row => row.key === key);
  assert.equal(definition?.label, 'دریافت نقدی از مشتریان');
  assert.equal(definition?.category, 'حسابداری و وصول');
  assert.equal(definition?.unit, 'TOMAN');
});

test('cash collection ranges select receipt and split bank clearance dates independently of the sale and the cheque handover', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {seller, check, cheque, f, post, contract} = await mixedReceipt(db, tx,
      {month: '1405-07', metric: 'CASH_RECEIPTS'}, handover);
    await tx.salesContract.update({where: {id: contract.id}, data: {firstFinancialRecordAt: new Date('2026-09-11')}});
    for (const [sequence, occurredAt, amountRials, unpaidRials] of [
      [2, firstClearance, '20000000000', '0'],
      [3, secondClearance, '30000000000', '20000000000'],
    ] as const) {
      const evidence = {kind: 'CHECK_SETTLE', receiptId: cheque.id, amountRials, unpaidRials, reference: 'BANK-' + sequence};
      const postedEvidence = {...evidence, assetLedgerId: f.checks.id};
      const voucher = await post('CHECK_INSTRUMENT', check.id, BigInt(amountRials), postedEvidence, occurredAt, sequence);
      await tx.accountingCheckInstrumentEvent.create({data: {checkInstrumentId: check.id, sequence,
        eventType: sequence === 2 ? 'PARTIAL_BANK_OUTCOME' : 'PARTIAL_SETTLED', occurredAt, actorId: f.actor.id,
        ledgerVoucherId: voucher.id, evidence: postedEvidence, evidenceHash: hashAccountingEvidence(evidence)}});
    }
    await tx.accountingCheckInstrument.update({where: {id: check.id}, data: {
      status: 'PARTIAL_SETTLED', clearedRials: '50000000000', unpaidRials: '20000000000',
    }});
    const measure = (from: string, to: string) =>
      evaluateGoalMetric(key, {}, {db: tx, sellerId: seller.userId, access: seller, ...range(from, to)});
    assert.equal((await measure('2026-10-12', '2026-10-13')).actual, '3000000000');
    const first = await measure('2026-10-14', '2026-10-15');
    assert.equal(first.actual, '2000000000');
    assert.equal(first.evidence[0]?.occurredAt.toISOString(), firstClearance.toISOString());
    assert.match(first.evidence[0]?.note ?? '', /BANK-2/);
    assert.equal((await measure('2026-10-16', '2026-10-17')).actual, '3000000000');
    assert.equal((await measure('2026-10-12', '2026-10-17')).actual, '8000000000');
    assert.equal((await measure('2026-10-18', '2026-10-22')).actual, '0');
    const other = contract.createdBy!;
    const teamRead = {userId: seller.userId, role: 'ADMIN', canManage: true, canCompany: true};
    assert.equal((await evaluateGoalMetric(key, {}, {db: tx, sellerId: other, access: teamRead,
      ...range('2026-10-12', '2026-10-17')})).actual, '0');
  });
});

function snapshot(payment: AccountingPaymentStatus): Prisma.InputJsonObject {
  return JSON.parse(JSON.stringify(payment));
}

async function audit(tx: Prisma.TransactionClient, payment: AccountingPaymentStatus, action = 'REGISTER_RECEIPT') {
  await tx.accountingAuditLog.create({data: {action, actorId: payment.createdBy, entityType: 'AccountingPaymentStatus',
    entityId: payment.id, contractId: payment.contractId, afterState: snapshot(payment)}});
}

test('dated legacy cash and card reversals are signed, mirrored bank and cheque receipts count once, and late allocation uses the original date', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {seller, check, f, contract, profile, allocate} = await mixedReceipt(db, tx,
      {month: '1405-07', metric: 'CASH_RECEIPTS'}, handover);
    const received = {kind: 'RECEIVED', effectiveAt: handover.toISOString(), amount: '220'};
    const base = {contractId: contract.id, currency: 'IRR', occurredAt: handover, status: 'RECEIVED' as const, createdBy: f.actor.id};
    const cash = await tx.accountingPaymentStatus.create({data: {...base, method: 'CASH', amount: '220',
      metadata: {collectionMovements: [received]}}});
    const card = await tx.accountingPaymentStatus.create({data: {...base, method: 'CARD', amount: '450',
      metadata: {collectionMovements: [{...received, amount: '450'}]}}});
    const bank = await tx.accountingPaymentStatus.create({data: {...base, method: 'BANK_TRANSFER', amount: '900'}});
    const cheque = await tx.accountingPaymentStatus.create({data: {...base, method: 'CHECK', checkStatus: 'RECEIVED', amount: '1500'}});
    for (const payment of [cash, card, bank, cheque]) await audit(tx, payment);
    const reversed = await tx.accountingPaymentStatus.update({where: {id: card.id}, data: {status: 'REVERSED',
      metadata: {collectionMovements: [{...received, amount: '450'},
        {kind: 'REVERSED', effectiveAt: secondClearance.toISOString(), amount: '-450'}]}}});
    await audit(tx, reversed, 'REVERSE_RECEIPT');
    const cleared = await tx.accountingPaymentStatus.update({where: {id: cheque.id}, data: {
      status: 'RECONCILED', checkStatus: 'CLEARED', occurredAt: firstClearance, metadata: {collectionMovements: [
        {kind: 'CHECK_CLEARED', effectiveAt: firstClearance.toISOString(), amount: '1500'},
      ]}}});
    await audit(tx, cleared, 'UPDATE_CHECK_STATUS');
    // A real matched bank mirror for the payment must not be re-counted as a new receipt.
    for (const payment of [bank, cheque]) {
      const amountRials = BigInt(payment.amount.toFixed(0));
      const posted = await recordCustomerReceiptPrisma(tx, {profileId: profile.id, bookId: f.book.id, fiscalYearId: f.year.id,
        periodId: f.common.periodId, amountRials, occurredAt: handover, financialAccountId: f.financial.id,
        bankAccountLedgerId: f.bank.id, customerAdvanceLedgerId: f.advance.id, source: {type: 'CUSTOMER_PAYMENT_STATUS',
          id: payment.id, version: 1, payload: snapshot(payment)}, actor: f.actor, idempotencyKey: randomUUID(), correlationId: randomUUID()});
      await allocate(posted.id, amountRials, new Date('2026-10-19T10:00:00Z'));
      const statement = await importBankStatementLinePrisma(db, {financialAccountId: f.financial.id, adapterType: 'MANUAL',
        mappingVersion: 1, sourceIdentity: randomUUID(), bookedAt: handover, amountRials, direction: 'INBOUND',
        description: 'مدرک بانک', evidence: {}});
      const [match] = await proposeBankMatchesPrisma(db, statement.id);
      await confirmBankMatchPrisma(db, {matchId: match.id, actor: f.actor, reason: 'تأیید بانکی'});
    }
    await tx.accountingPaymentStatus.create({data: {...base, method: 'CHECK', status: 'RECONCILED', checkStatus: 'CLEARED',
      amount: '56000', checkNumber: check.serialNumber, occurredAt: firstClearance}});
    const measure = (from: string, to: string) =>
      evaluateGoalMetric(key, {}, {db: tx, sellerId: seller.userId, access: seller, ...range(from, to)});
    const receipt = await measure('2026-10-12', '2026-10-13');
    assert.equal(receipt.actual, '3000000157');
    assert.deepEqual(receipt.evidence.map(row => row.value).sort(), ['22', '3000000000', '45', '90']);
    assert.equal((await measure('2026-10-14', '2026-10-15')).actual, '150');
    assert.equal((await measure('2026-10-16', '2026-10-18')).actual, '-45');
    assert.equal((await measure('2026-10-19', '2026-10-19')).actual, '0');
    const reversedMirror = await tx.accountingPaymentStatus.update({where: {id: bank.id}, data: {status: 'REVERSED',
      metadata: {collectionMovements: [
        {...received, amount: '900', confidence: 'legacy-fallback'},
        {kind: 'REVERSED', effectiveAt: secondClearance.toISOString(), amount: '-900'},
      ]}}});
    await audit(tx, reversedMirror, 'REVERSE_RECEIPT');
    assert.equal((await measure('2026-10-12', '2026-10-13')).actual, '3000000157');
    assert.equal((await measure('2026-10-16', '2026-10-18')).actual, '-135');
    await tx.workspacePermission.deleteMany({where: {userId: seller.userId, workspace: 'accounting'}});
    await tx.featurePermission.create({data: {userId: seller.userId, workspace: 'sales',
      feature: 'sales_contracts_view', permissionLevel: 'none'}});
    const redacted = await measure('2026-10-12', '2026-10-13');
    assert.equal(redacted.actual, receipt.actual);
    for (const hidden of [contract.id, contract.contractNumber, bank.id, cash.id, card.id]) {
      assert.ok(!JSON.stringify(redacted).includes(hidden));
    }
  });
});

test('authorized Partner wholesale collections can fund the goal, private retail cannot', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {actorId, id, invoice, prepared, row} = await partnerReceiptFixture(db, tx, handover);
    const payment = await tx.accountingPaymentStatus.create({data: {receivableId: id, method: 'CASH', amount: '300',
      currency: invoice.currency, occurredAt: handover, status: 'RECEIVED', createdBy: actorId,
      metadata: {owner: prepared.owner, collectionMovements: [{kind: 'RECEIVED', amount: '300', effectiveAt: handover.toISOString()}]}}});
    await audit(tx, payment);
    const manager = {db: tx, sellerId: actorId, access: {userId: actorId, role: 'ADMIN', canCompany: true, canManage: true},
      ...range('2026-10-11', '2026-10-13')};
    assert.equal((await evaluateGoalMetric(key, {}, manager)).actual, '30');
    const ownerId = row.profile.userId;
    await tx.salesContract.update({where: {id: row.customerContractId}, data: {realizedSellerId: ownerId}});
    const owner = {...manager, sellerId: ownerId,
      access: {userId: ownerId, role: 'USER', departmentId: 'historical-department', canCompany: false, canManage: false}};
    const projected = await evaluateGoalMetric(key, {}, owner);
    assert.deepEqual(projected.evidence.map(entry => [entry.reference, entry.value]), [[row.caseNumber, '30']]);
    assert.ok(!JSON.stringify(projected).includes(row.internalRecord.recordNumber));
    const team = await evaluateTeamGoalMetric(key, {}, {
      db: tx, access: {teamDepartmentId: 'historical-department', teamSellerIds: new Set([ownerId, actorId])},
      ...range('2026-10-11', '2026-10-13'),
    }, [ownerId, actorId]);
    assert.equal(team.actual, '30');
    assert.deepEqual([...team.actuals], [[ownerId, '30'], [actorId, '0']]);
    assert.equal((await evaluateGoalMetric(key, {}, manager)).actual, '0');
  });
});

test('a refund reduces previously attributed cash on the payout date and a recording correction changes the original receipt', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {seller, f, profile, post, contract, allocate, common} = await mixedReceipt(db, tx,
      {month: '1405-07', metric: 'CASH_RECEIPTS'}, handover);
    const bank = await tx.accountingTreasuryTransaction.findFirstOrThrow({where: {profileId: profile.id, componentKind: 'BANK'}});
    const allocation = await tx.accountingSettlementAllocation.findFirstOrThrow({where: {treasuryTransactionId: bank.id}});
    await reverseCustomerAllocationPrisma(tx, {allocationId: allocation.id, bookId: f.book.id, fiscalYearId: f.year.id,
      periodId: f.common.periodId, customerAdvanceLedgerId: f.advance.id, receivableLedgerId: f.receivable.id,
      documentDate: firstClearance, reason: 'آزادسازی سهم برای استرداد', reference: 'R-150',
      actor: { ...f.actor, profile: 'ACCOUNTING_MANAGER' as const }, idempotencyKey: randomUUID(), correlationId: randomUUID()});
    await allocate(bank.id, 25000000000n, firstClearance);
    await recordCustomerAccountOperation(db, 'customer:' + contract.customerId, {...f.common, kind: 'REFUND', receiptId: bank.id,
      financialAccountId: f.financial.id, bankLedgerId: f.bank.id, amountRials: 5000000000n, occurredAt: secondClearance,
      idempotencyKey: randomUUID(), reference: 'R-150'});

    const group = randomUUID();
    const sourceId = group + ':card';
    const voucher = await post('CUSTOMER_ACCOUNT_RECEIPT', sourceId, 120n, {profileId: profile.id,
      parts: [{key: 'card', kind: 'CARD', amountRials: '120', financialAccountId: f.financial.id}]});
    const card = await tx.accountingTreasuryTransaction.create({data: {...common, amountRials: 120, componentKind: 'CARD',
      receiptGroupId: group, idempotencyKey: sourceId, sourceType: 'CUSTOMER_ACCOUNT_RECEIPT', sourceId,
      sourceHash: voucher.source.hash, postedVoucherId: voucher.id}});
    const correctionId = randomUUID();
    const evidence = {receiptId: card.id, kind: 'CORRECT_RECEIPT', amountRials: '100', expectedAmountRials: '120'};
    const correction = await post('CUSTOMER_RECEIPT_CORRECTION', correctionId, 20n, evidence, secondClearance);
    await tx.accountingCustomerReceiptAdjustment.create({data: {receiptId: card.id, kind: 'CORRECT_RECEIPT', deltaRials: '-20',
      occurredAt: secondClearance, ledgerVoucherId: correction.id, idempotencyKey: correctionId, commandHash: correction.source.hash,
      reason: 'اصلاح مبلغ ثبت‌شده', reference: 'CORRECTION-33', createdBy: f.actor.id}});
    await allocate(card.id, 100n, secondClearance);
    // A row whose amount contradicts its posted correction cannot change historical credit.
    const mismatchedId = randomUUID();
    const mismatched = await post('CUSTOMER_RECEIPT_CORRECTION', mismatchedId, 20n,
      {receiptId: card.id, kind: 'CORRECT_RECEIPT', amountRials: '80', expectedAmountRials: '100'}, secondClearance);
    await tx.accountingCustomerReceiptAdjustment.create({data: {receiptId: card.id, kind: 'CORRECT_RECEIPT', deltaRials: '-100',
      occurredAt: secondClearance, ledgerVoucherId: mismatched.id, idempotencyKey: mismatchedId, commandHash: mismatched.source.hash,
      reason: 'شاهد متناقض', reference: 'MISMATCH-1', createdBy: f.actor.id}});

    const measure = (from: string, to: string) =>
      evaluateGoalMetric(key, {}, {db: tx, sellerId: seller.userId, access: seller, ...range(from, to)});
    const original = await measure('2026-10-12', '2026-10-14');
    assert.equal(original.actual, '3000000010');
    assert.deepEqual(original.evidence.map(row => row.value).sort(), ['10', '3000000000']);
    const payout = await measure('2026-10-16', '2026-10-18');
    assert.equal(payout.actual, '-500000000');
    assert.equal(payout.evidence[0]?.occurredAt.toISOString(), secondClearance.toISOString());
    assert.match(payout.evidence[0]?.note ?? '', /R-150/);
    const refund = await tx.accountingTreasuryTransaction.findFirstOrThrow({where: {refundOfId: bank.id, kind: 'CUSTOMER_REFUND'}});
    const occurredAt = new Date('2026-10-19T10:00:00Z');
    const idempotencyKey = randomUUID();
    const reversal = await post('CUSTOMER_ACCOUNT_OPERATION', idempotencyKey, 5000000000n,
      {kind: 'REVERSE_REFUND', refundId: refund.id, amountRials: '5000000000', reference: 'R-151'}, occurredAt);
    await tx.accountingTreasuryTransaction.create({data: {...common, kind: 'CUSTOMER_REFUND_REVERSAL', occurredAt,
      refundOfId: bank.id, sourceType: 'CUSTOMER_REFUND_REVERSAL', sourceId: refund.id, amountRials: '5000000000',
      idempotencyKey, sourceHash: reversal.source.hash, postedVoucherId: reversal.id}});
    assert.equal((await measure('2026-10-12', '2026-10-18')).actual, '2500000010');
    const restored = await measure('2026-10-19', '2026-10-20');
    assert.equal(restored.actual, '500000000');
    assert.equal(restored.evidence[0]?.occurredAt.toISOString(), occurredAt.toISOString());
    assert.match(restored.evidence[0]?.note ?? '', /برگشت استرداد.*R-151/);
  });
});

test('share ownership must be provable on each partial clearance and payout date', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {seller, contract, check, cheque, f, post, item, allocation, profile} = await mixedReceipt(db, tx,
      {month: '1405-07', metric: 'CASH_RECEIPTS'}, handover);
    const other = await tx.salesContract.findFirstOrThrow({where: {customerId: contract.customerId, id: {not: contract.id}}});
    const controlEvidenceId = randomUUID();
    const sale = await post('CONTROL_TRANSFER', controlEvidenceId, 100000000000n, {contractId: other.id});
    const invoice = await tx.accountingCommercialCustomerInvoice.create({data: {profileId: profile.id, contractId: other.id,
      contractVersion: 1, number: randomUUID(), ledgerVoucherId: sale.id, controlPolicyId: 'goal-fixture-policy', controlPolicyVersion: 1,
      controlEvidenceType: 'GUARD_PHYSICAL_EXIT', controlEvidenceId, controlEvidenceVersion: 1, controlEvidenceHash: randomUUID(),
      netRials: '100000000000', taxRials: 0, grossRials: '100000000000', issuedAt: handover, dueAt: handover}});
    const second = await tx.accountingCustomerOpenItem.create({data: {profileId: profile.id, contractId: other.id, invoiceId: invoice.id,
      sourceKind: 'SALE', kind: 'RECEIVABLE', originalRials: '100000000000', dueAt: handover, postedAt: handover}});
    const settlement = {bookId: f.book.id, fiscalYearId: f.year.id, periodId: f.common.periodId, customerAdvanceLedgerId: f.advance.id,
      receivableLedgerId: f.receivable.id, documentDate: handover, reason: f.common.reason, actor: f.actor};
    const allocate = (treasuryTransactionId: string, first: bigint, rest: bigint, documentDate = handover) =>
      allocateCustomerReceiptPrisma(tx, {...settlement, treasuryTransactionId, documentDate,
        allocations: [{openItemId: item.id, amountRials: first}, {openItemId: second.id, amountRials: rest}],
        correlationId: randomUUID(), idempotencyKey: randomUUID()});
    const reverse = (allocationId: string, documentDate = handover) =>
      reverseCustomerAllocationPrisma(tx, {...settlement, actor: { ...f.actor, profile: 'ACCOUNTING_MANAGER' as const }, allocationId, documentDate,
        correlationId: randomUUID(), idempotencyKey: randomUUID()});
    await reverse(allocation.id);
    await allocate(cheque.id, 35000000000n, 35000000000n);
    for (const [sequence, occurredAt, amountRials] of [[2, firstClearance, '20000000000'], [3, secondClearance, '50000000000']] as const) {
      const evidence = {kind: 'CHECK_SETTLE', receiptId: cheque.id, amountRials, unpaidRials: '0'};
      const postedEvidence = {...evidence, assetLedgerId: f.checks.id};
      const voucher = await post('CHECK_INSTRUMENT', check.id, BigInt(amountRials), postedEvidence, occurredAt, sequence);
      await tx.accountingCheckInstrumentEvent.create({data: {checkInstrumentId: check.id, sequence,
        eventType: sequence === 2 ? 'PARTIAL_BANK_OUTCOME' : 'CLEARED', occurredAt, actorId: f.actor.id,
        ledgerVoucherId: voucher.id, evidence: postedEvidence, evidenceHash: hashAccountingEvidence(evidence)}});
    }
    const payoutDate = new Date('2026-10-21T10:00:00Z');
    const bank = await tx.accountingTreasuryTransaction.findFirstOrThrow({where: {profileId: profile.id, componentKind: 'BANK'}});
    const original = await tx.accountingSettlementAllocation.findFirstOrThrow({where: {treasuryTransactionId: bank.id}});
    await reverse(original.id);
    const shares = await allocate(bank.id, 15000000000n, 15000000000n);
    const releaseDate = new Date('2026-10-20T10:00:00Z');
    await reverse(shares.id, releaseDate);
    await allocate(bank.id, 12000000000n, 13000000000n, releaseDate);
    await recordCustomerAccountOperation(db, 'customer:' + contract.customerId, {...f.common, kind: 'REFUND', receiptId: bank.id,
      financialAccountId: f.financial.id, bankLedgerId: f.bank.id, amountRials: 5000000000n, occurredAt: payoutDate,
      idempotencyKey: randomUUID()});
    const measure = (from: string, to: string) =>
      evaluateGoalMetric(key, {}, {db: tx, sellerId: seller.userId, access: seller, ...range(from, to)});
    assert.equal((await measure('2026-10-14', '2026-10-15')).actual, null);
    assert.equal((await measure('2026-10-16', '2026-10-18')).actual, null);
    assert.equal((await measure('2026-10-21', '2026-10-22')).actual, null);
    await tx.salesContract.update({where: {id: other.id}, data: {realizedSellerId: seller.userId}});
    assert.equal((await measure('2026-10-14', '2026-10-15')).actual, '2000000000');
    assert.equal((await measure('2026-10-16', '2026-10-18')).actual, '5000000000');
    assert.equal((await measure('2026-10-21', '2026-10-22')).actual, '-500000000');
  });
});

test('a resolved historical cheque uses its dated settlement and requires cash proof for a later clearance claim', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {seller, f, profile, post, allocate, common} = await mixedReceipt(db, tx,
      {month: '1405-07', metric: 'CASH_RECEIPTS'}, handover);
    const check = await createReceivableCheckPrisma(tx, {legalEntityId: f.book.legalEntityId, profileId: profile.id,
      serialNumber: randomUUID(), bankName: 'بانک', amountRials: 200n, dueAt: new Date('2026-11-18'),
      occurredAt: handover, evidence: {reference: 'رسید تاریخی'}, actor: f.actor});
    // The historical instrument was imported separately before receipt linkage.
    const original = await post('CHECK_INSTRUMENT', check.id, 200n, {reference: 'صندوق'});
    const parent = await tx.accountingTreasuryTransaction.create({data: {...common, amountRials: 200, componentKind: 'BANK',
      idempotencyKey: randomUUID(), sourceType: 'CHECK_INSTRUMENT', sourceId: check.id,
      sourceHash: original.source.hash, postedVoucherId: original.id}});
    const historicalPosting = await post('CHECK_INSTRUMENT', check.id, 60n, {reference: 'مدرک بانکی', checkId: check.id},
      firstClearance, 2, true);
    await tx.accountingCheckInstrumentEvent.create({data: {checkInstrumentId: check.id, sequence: 2,
      eventType: 'DEPOSITED', occurredAt: firstClearance, actorId: f.actor.id, ledgerVoucherId: historicalPosting.id,
      evidence: {kind: 'CHECK_SETTLE', amountRials: '60', reference: 'ARCHIVE-60'}, evidenceHash: 'archived' }});
    await tx.accountingCheckInstrumentEvent.create({data: {checkInstrumentId: check.id, sequence: 3,
      eventType: 'CLEARED', occurredAt: secondClearance, actorId: f.actor.id, ledgerVoucherId: original.id,
      evidence: {reference: 'تاریخ ادعا بدون سند بانکی هم‌تاریخ'}, evidenceHash: 'unproven-archive' }});

    const reviewKey = randomUUID();
    const reviewedAt = new Date('2026-10-19T10:00:00Z');
    const parts = [{key: 'archived-cheque', kind: 'CHECK', existingCheckId: check.id, amountRials: '200',
      financialAccountId: f.financial.id, ledgerAccountId: f.checks.id, collectedLedgerAccountId: f.bank.id}];
    const review = {receiptId: parent.id, profileId: profile.id, parts};
    const resolution = await post('CUSTOMER_RECEIPT_RESOLUTION', reviewKey, 200n, review, reviewedAt);
    const sourceId = reviewKey + ':archived-cheque';
    const child = await tx.accountingTreasuryTransaction.create({data: {...common, amountRials: 200, componentKind: 'CHECK',
      checkInstrumentId: check.id, sourceParentId: parent.id, sourceAssetLedgerId: f.checks.id, receiptGroupId: reviewKey,
      idempotencyKey: sourceId, sourceType: 'CUSTOMER_RECEIPT_RESOLUTION', sourceId,
      sourceHash: resolution.source.hash, postedVoucherId: original.id}});
    await tx.accountingCustomerReceiptResolution.create({data: {receiptId: parent.id, occurredAt: reviewedAt,
      idempotencyKey: reviewKey, commandHash: resolution.source.hash, createdBy: f.actor.id,
      evidence: {...review, children: [{id: child.id, key: 'archived-cheque'}], ledgerVoucherId: resolution.id}}});
    await allocate(child.id, 200n, reviewedAt);
    const measure = (from: string, to: string) =>
      evaluateGoalMetric(key, {}, {db: tx, sellerId: seller.userId, access: seller, ...range(from, to)});
    const proved = await measure('2026-10-14', '2026-10-15');
    assert.equal(proved.actual, '6');
    assert.equal(proved.evidence[0]?.occurredAt.toISOString(), firstClearance.toISOString());
    assert.match(proved.evidence[0]?.note ?? '', /ARCHIVE-60/);
    assert.deepEqual(await measure('2026-10-16', '2026-10-18'), {actual: null, evidence: []});
    assert.equal((await measure('2026-10-19', '2026-10-19')).actual, '0');
  });
});
