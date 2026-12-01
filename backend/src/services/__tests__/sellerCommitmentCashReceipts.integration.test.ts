import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { canonicalHash } from '@sabalanerp/partner-sales-contracts';
import { Prisma, PrismaClient } from '@prisma/client';
import { readCommitmentDetails, readCommitments } from '../sellerCommitments/service';
import { customerFinanceData } from './customerFinanceFixture';
import { recordCustomerAccountOperation } from '../accountingCustomerWorkspace';
import { allocateCustomerReceiptPrisma, createReceivableCheckPrisma, confirmBankMatchPrisma, importBankStatementLinePrisma,
  proposeBankMatchesPrisma, recordCustomerReceiptPrisma, reverseCustomerAllocationPrisma } from '../accountingCustomerTreasuryPrisma';
import { seedHistoricalAccountingRead } from './partnerAccountingHistoricalReadSeed';
import { createAccountingLedgerApplication, hashAccountingEvidence, IRR_ROUNDING_RULE_V1 } from '../accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository } from '../accountingLedgerPrismaRepository';

const url = process.env.LOCAL_QA_DATABASE_URL;
const query = {month: '1405-07', metric: 'CASH_RECEIPTS'};
const received = new Date('2026-10-01T10:00:00Z');

async function inFixture(work: (db: PrismaClient, tx: Prisma.TransactionClient) => Promise<void>) {
  assert.ok(url);
  const target = new URL(url);
  assert.ok(['127.0.0.1', 'localhost', 'postgres'].includes(target.hostname) && /^\/(?:sabalanerp|sab520_qa_\d+)$/.test(target.pathname));
  const client = new PrismaClient({datasources: {db: {url}}});
  const done = new Error('rollback fixture');
  try {
    await assert.rejects(client.$transaction(async tx => {
      let queue: Promise<unknown> = Promise.resolve();
      const db = new Proxy(tx, {get(target, key, receiver) {
        return key === '$transaction' ? (fn: (transaction: typeof tx) => unknown) => (queue = queue.then(() => fn(tx))) : Reflect.get(target, key, receiver);
      }}) as unknown as PrismaClient;
      await work(db, tx);
      throw done;
    }, {timeout: 60000}), error => { if (error !== done) throw error; return true; });
  } finally { await client.$disconnect(); }
}

async function ordinarySales(tx: Prisma.TransactionClient) {
  const name = randomUUID();
  const department = await tx.department.create({data: {name, namePersian: name}});
  const customer = await tx.crmCustomer.create({data: {firstName: 'مشتری', lastName: name}});
  const sellers = await Promise.all(['A','B'].map(async suffix => {
    const username = name + suffix;
    const user = await tx.user.create({data: {username, email: username + '@example.invalid', firstName: 'فروشنده', lastName: suffix,
      password: 'unused', departmentId: department.id}});
    await tx.sellerCommitmentRevision.create({data: {...query, sellerId: user.id, actorId: user.id, revision: 1,
      requestId: randomUUID(), targetToman: '10000000000'}});
    return {userId: user.id, role: user.role, departmentId: department.id, canManage: false, canCompany: false};
  }));
  const contracts = await Promise.all(sellers.map((seller, index) => tx.salesContract.create({data: {
    contractNumber: name + index, customerId: customer.id, departmentId: department.id, title: name, titlePersian: name,
    content: '', realizedSellerId: seller.userId, firstFinancialRecordAt: received,
    createdBy: sellers[1-index].userId, responsibleSellerId: sellers[1-index].userId,
  }})));
  return {sellers, contracts, customer};
}

test('the realized seller receives registered POS and bank payments in their original currency and month', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {contracts: [contract], sellers: [seller, other]} = await ordinarySales(tx);
    const payment = async (method: 'CARD'|'BANK_TRANSFER'|'CASH'|'CHECK', currency: string, amount: string, registered = true) => {
      const row = await tx.accountingPaymentStatus.create({data: {contractId: contract.id, method, currency, amount,
        occurredAt: received, status: registered ? 'RECEIVED' : 'EXPECTED', createdBy: other.userId,
        metadata: {collectionMovements: [{kind: 'RECEIVED', effectiveAt: received.toISOString(), amount}]}}});
      if (registered) await tx.accountingAuditLog.create({data: {action: 'REGISTER_RECEIPT', actorId: other.userId,
        contractId: contract.id, entityType: 'AccountingPaymentStatus', entityId: row.id, afterState: JSON.parse(JSON.stringify(row))}});
      return row;
    };
    const pos = await payment('CARD', 'ریال', '1001');
    const bank = await payment('BANK_TRANSFER', 'تومان', '300');
    await payment('BANK_TRANSFER', 'IRR', '9000', false);
    await payment('CHECK', 'IRT', '700');
    await payment('CASH', 'IRT', '500');
    const {evidence} = await readCommitmentDetails(db, seller, query);
    assert.deepEqual(evidence.map(row => [row.id, row.amountToman, row.occurredAt.toISOString()]).sort(),
      [[pos.id,'100.1',received.toISOString()], [bank.id,'300',received.toISOString()]].sort());
    assert.equal((await readCommitments(db, seller, query)).commitments[0].actualToman, '400.1');
    assert.equal((await readCommitments(db, other, query)).commitments[0].actualToman, '0');
    await assert.rejects(readCommitmentDetails(db, other, {...query, sellerId: seller.userId}), {status: 403});
  });
});


test('a late bank allocation updates the original locked month and only exposes the credited seller share', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {contracts, sellers, customer} = await ordinarySales(tx);
    const f = await customerFinanceData(db);
    const customerKey = 'customer:' + customer.id;
    const items: Array<{id: string; profileId: string}> = [];
    for (const contract of contracts) {
      const debit = await recordCustomerAccountOperation(db, customerKey, {...f.common, kind: 'DEBIT',
        amountRials: 100000000000n, idempotencyKey: randomUUID()});
      items.push(await tx.accountingCustomerOpenItem.findFirstOrThrow({where: {ledgerVoucherId: debit.voucherId!}}));
    }
    const opening = await tx.accountingCustomerOpeningReview.create({data: {profileId: items[0].profileId, basisAt: received,
      totalRials: '200000000000', transferRials: '0', snapshotHash: randomUUID(), idempotencyKey: randomUUID(),
      commandHash: randomUUID(), createdBy: f.actor.id, evidence: {itemLinks: items.map((item, index) => ({itemId: item.id, lineKey: contracts[index].id}))}}});
    for (const contract of contracts) await tx.accountingCustomerOpeningAttribution.create({data: {openingReviewId: opening.id,
      lineKey: contract.id, sequence: 1, contractId: contract.id, reason: 'تطبیق قرارداد', reference: contract.contractNumber,
      idempotencyKey: randomUUID(), commandHash: randomUUID(), createdBy: f.actor.id}});
    // The historical deposit was subsequently linked to the immutable direct Accounting registration.
    const payment = await tx.accountingPaymentStatus.create({data: {contractId: contracts[0].id, method: 'BANK_TRANSFER',
      currency: 'IRR', amount: '100000000000', status: 'RECEIVED', occurredAt: received, createdBy: f.actor.id}});
    const posted = await recordCustomerReceiptPrisma(tx, {profileId: opening.profileId, bookId: f.book.id, fiscalYearId: f.year.id,
      periodId: f.common.periodId, amountRials: 100000000000n, occurredAt: received, financialAccountId: f.financial.id,
      bankAccountLedgerId: f.bank.id, customerAdvanceLedgerId: f.advance.id, source: {type: 'CUSTOMER_PAYMENT_STATUS', id: payment.id,
        version: 1, payload: JSON.parse(JSON.stringify(payment))}, actor: f.actor, idempotencyKey: randomUUID(), correlationId: randomUUID()});
    const allocation = {treasuryTransactionId: posted.id, bookId: f.book.id, fiscalYearId: f.year.id, periodId: f.common.periodId,
      customerAdvanceLedgerId: f.advance.id, receivableLedgerId: f.receivable.id, actor: f.actor, documentDate: received,
      idempotencyKey: randomUUID(), correlationId: randomUUID(), allocations: [
        {openItemId: items[0].id, amountRials: 60000000000n}, {openItemId: items[1].id, amountRials: 30000000000n}]};
    await allocateCustomerReceiptPrisma(tx, allocation);
    const total = async (index: number) => (await readCommitments(db, sellers[index], query)).commitments[0].actualToman;
    assert.equal(await total(0), '0');
    const line = await importBankStatementLinePrisma(db, {financialAccountId: f.financial.id, adapterType: 'MANUAL', mappingVersion: 1,
      sourceIdentity: randomUUID(), bookedAt: received, amountRials: 100000000000n, direction: 'INBOUND', description: 'مدرک بانک', evidence: {reference: 'bank-archive'}});
    const [match] = await proposeBankMatchesPrisma(db, line.id);
    await confirmBankMatchPrisma(db, {matchId: match.id, actor: f.actor, reason: 'تأیید واریز بانکی'});
    await allocateCustomerReceiptPrisma(tx, allocation);
    assert.deepEqual(await Promise.all([total(0), total(1)]), ['6000000000','3000000000']);
    const late = await allocateCustomerReceiptPrisma(tx, {...allocation, idempotencyKey: randomUUID(), documentDate: new Date('2026-11-02'),
      allocations: [{openItemId: items[1].id, amountRials: 10000000000n}]});
    assert.equal(await total(1), '4000000000');
    const details = await readCommitmentDetails(db, sellers[1], query);
    assert.deepEqual(details.evidence.map(row => [row.amountToman, row.occurredAt.toISOString()]), [['4000000000', received.toISOString()]]);
    assert.ok(!JSON.stringify(details).includes(contracts[0].contractNumber));
    assert.deepEqual(details.history.map(row => row.targetToman), ['10000000000']);
    await reverseCustomerAllocationPrisma(tx, {...allocation, allocationId: late.id, documentDate: new Date('2026-11-03'),
      reason: 'برگشت تخصیص برای آزمون', idempotencyKey: randomUUID()});
    await tx.accountingAuditLog.create({data: {action: 'REGISTER_RECEIPT', entityType: 'AccountingPaymentStatus', entityId: payment.id,
      contractId: payment.contractId, actorId: f.actor.id, afterState: JSON.parse(JSON.stringify(payment))}});
    assert.equal(await total(0), '6000000000');
    assert.equal(await total(1), '3000000000');
    await tx.accountingCustomerOpeningAttribution.create({data: {openingReviewId: opening.id, lineKey: contracts[0].id,
      sequence: 2, contractId: null, reason: 'حذف انتساب قبلی', reference: 'تطبیق مجدد', idempotencyKey: randomUUID(),
      commandHash: randomUUID(), createdBy: f.actor.id}});
    assert.equal(await total(0), '0');
  });
});


test('only the authorized realized seller receives Sabalan-side Partner bank payments', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {fixture: {invoice, row, revision}, actorId} = await seedHistoricalAccountingRead(db);
    const prepared = invoice.sourceSnapshot.partnerPreparation;
    await tx.salesContract.update({where: {id: row.customerContractId}, data: {realizedSellerId: actorId, firstFinancialRecordAt: received}});
    await tx.accountingFinancialRecord.update({where: {id: invoice.id}, data: {status: 'ISSUED', financiallyApprovedAt: received, financiallyApprovedBy: actorId}});
    const plan = revision.paymentEvidence.customerPaymentPlan;
    await tx.partnerPaymentPlan.create({data: {id: plan.planId, caseId: row.id, caseRevision: 1, purpose: 'RETAIL', version: plan.version,
      effectiveDate: new Date(plan.effectiveDate), evidence: plan, integrityHash: await canonicalHash({
        purpose: 'PARTNER_RETAIL_PAYMENT_PLAN', schemaVersion: 1, caseId: row.id, revision: 1, plan})}});
    await tx.partnerRetailReceipt.create({data: {id: randomUUID(), caseId: row.id, planId: plan.planId, kind: 'RECEIPT',
      amount: '1600', currency: invoice.currency, effectiveDate: received, actorId: row.profile.userId, commandId: randomUUID(), evidence: {}}});
    const id = randomUUID();
    await tx.accountingReceivable.create({data: {id, invoiceRecordId: invoice.id, originalAmount: invoice.amount,
      paidAmount: '300', remainingAmount: new Prisma.Decimal(invoice.amount).minus(300), currency: invoice.currency, dueDate: received, createdBy: actorId,
      metadata: {partnerReceivable: {id, invoiceRecordId: invoice.id, internalRecordId: row.internalRecordId,
        partnerSellerId: prepared.debtor.partnerSellerId, commercialAccountId: prepared.debtor.commercialAccountId, owner: prepared.owner,
        originalAmount: prepared.amount, paymentPlan: prepared.paymentPlan, dueDate: '2026-10-01'}}}});
    const payment = await tx.accountingPaymentStatus.create({data: {receivableId: id, method: 'BANK_TRANSFER', amount: '300',
      currency: invoice.currency, occurredAt: received, status: 'RECEIVED', createdBy: actorId, metadata: {owner: prepared.owner,
        collectionMovements: [{kind: 'RECEIVED', amount: '300', effectiveAt: received.toISOString(), confidence: 'authoritative'}]}}});
    await tx.accountingAuditLog.create({data: {action: 'REGISTER_RECEIPT', actorId, entityType: 'AccountingPaymentStatus',
      entityId: payment.id, afterState: JSON.parse(JSON.stringify(payment))}});
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'origin'");
    await tx.sellerCommitmentRevision.create({data: {...query, sellerId: actorId, actorId, revision: 1, requestId: randomUUID(), targetToman: 200}});
    const admin = {userId: actorId, role: 'ADMIN', canCompany: true, canManage: true};
    const detail = await readCommitmentDetails(db, admin, {...query, sellerId: actorId});
    assert.deepEqual(detail.evidence.map(item => [item.id, item.reference, item.amountToman]), [[payment.id, row.internalRecord.recordNumber, '30']]);
  });
});


test('a mixed historical receipt and its reviewed source components count once in the handover month', {skip: !url}, async () => {
  await inFixture(async (db, tx) => {
    const {contracts: [contract], sellers: [seller], customer} = await ordinarySales(tx);
    const f = await customerFinanceData(db);
    const debt = await recordCustomerAccountOperation(db, 'customer:' + customer.id, {...f.common, kind: 'DEBIT',
      amountRials: 200000000000n, idempotencyKey: randomUUID()});
    const item = await tx.accountingCustomerOpenItem.findFirstOrThrow({where: {ledgerVoucherId: debt.voucherId!}});
    const profile = await tx.accountingCustomerProfile.findUniqueOrThrow({where: {id: item.profileId}});
    const review = await tx.accountingCustomerOpeningReview.create({data: {profileId: profile.id, basisAt: received, snapshotHash: randomUUID(),
      commandHash: randomUUID(), idempotencyKey: randomUUID(), createdBy: f.actor.id, totalRials: item.originalRials, transferRials: 0,
      evidence: {itemLinks: [{itemId: item.id, lineKey: item.id}]}}});
    await tx.accountingCustomerOpeningAttribution.create({data: {openingReviewId: review.id, lineKey: item.id, sequence: 1,
      contractId: contract.id, reason: 'اسناد قرارداد', reference: contract.contractNumber,
      idempotencyKey: randomUUID(), commandHash: randomUUID(), createdBy: f.actor.id}});
    const group = randomUUID();
    const parts = [{key: 'deposit', kind: 'BANK', amountRials: '30000000000'}, {key: 'cheque', kind: 'CHECK', amountRials: '70000000000'}]
      .map(part => ({...part, financialAccountId: f.financial.id, ledgerAccountId: part.kind === 'BANK' ? f.bank.id : f.checks.id}));
    const app = createAccountingLedgerApplication(createAccountingLedgerPrismaRepository(tx, true), {now: () => new Date(), nextReference: randomUUID});
    const post = async (type: string, id: string, amountRials: bigint, payload: Prisma.InputJsonObject, occurredAt = received) => {
      const source = {type, id, version: 1, payload, hash: hashAccountingEvidence(payload)};
      const draft = await app.createManualDraft({bookId: f.book.id, fiscalYearId: f.year.id, periodId: f.common.periodId,
        occurredAt, documentDate: occurredAt, source, actor: f.actor, idempotencyKey: randomUUID(), correlationId: randomUUID(),
        description: f.common.reason, lines: [true,false].map(debit => ({accountId: debit ? (type === 'CHECK_INSTRUMENT' ? f.checks.id : f.bank.id) : f.advance.id,
          financialAccountId: debit && type !== 'CHECK_INSTRUMENT' ? f.financial.id : undefined,
          partyId: !debit || type === 'CHECK_INSTRUMENT' ? profile.accountingPartyId : undefined,
          debitRials: debit ? amountRials : 0n, creditRials: debit ? 0n : amountRials, dimensions: [], description: f.common.reason,
          originalAmount: String(amountRials), originalCurrency: 'IRR', rawAmountBeforeRounding: String(amountRials),
          roundingRuleVersion: IRR_ROUNDING_RULE_V1, evidence: source}))});
      return app.postVoucher({voucherId: draft.id, actor: f.actor, reason: f.common.reason});
    };
    const allocate = async (receiptId: string, amountRials: bigint, documentDate = received) => allocateCustomerReceiptPrisma(tx, {
      treasuryTransactionId: receiptId, allocations: [{openItemId: item.id, amountRials}], bookId: f.book.id, fiscalYearId: f.year.id,
      periodId: f.common.periodId, customerAdvanceLedgerId: f.advance.id, receivableLedgerId: f.receivable.id,
      documentDate, reason: f.common.reason, reference: f.common.reference, actor: f.actor, idempotencyKey: randomUUID(), correlationId: randomUUID()});
    const payload = {profileId: profile.id, parts, amountRials: '100000000000', reason: f.common.reason, reference: 'shared family'};
    const sourceId = group + ':deposit';
    const voucher = await post('CUSTOMER_ACCOUNT_RECEIPT', sourceId, 30000000000n, payload);
    // The feature-gated compound Accounting writer persists one row and one voucher per instrument.
    const common = {profileId: profile.id, financialAccountId: f.financial.id, kind: 'CUSTOMER_RECEIPT', direction: 'INBOUND',
      sourceVersion: 1, occurredAt: received, createdBy: f.actor.id};
    const bank = await tx.accountingTreasuryTransaction.create({data: {...common, amountRials: '30000000000', componentKind: 'BANK',
      receiptGroupId: group, idempotencyKey: sourceId, sourceType: 'CUSTOMER_ACCOUNT_RECEIPT', sourceId, sourceHash: voucher.source.hash, postedVoucherId: voucher.id}});
    await allocate(bank.id, 30000000000n);
    const check = await createReceivableCheckPrisma(tx, {legalEntityId: f.book.legalEntityId, profileId: profile.id,
      serialNumber: randomUUID(), bankName: 'بانک', amountRials: 70000000000n, dueAt: new Date('2026-11-18'),
      occurredAt: received, evidence: payload, actor: f.actor});
    const checkVoucher = await post('CHECK_INSTRUMENT', check.id, 70000000000n, payload);
    const cheque = await tx.accountingTreasuryTransaction.create({data: {...common, amountRials: '70000000000', componentKind: 'CHECK',
      checkInstrumentId: check.id, receiptGroupId: group, idempotencyKey: group + ':cheque', sourceType: 'CHECK_INSTRUMENT',
      sourceId: check.id, sourceHash: checkVoucher.source.hash, postedVoucherId: checkVoucher.id}});
    await allocate(cheque.id, 70000000000n);
    const actual = async () => (await readCommitments(db, seller, query)).commitments[0].actualToman;
    assert.equal(await actual(), '3000000000');

    // The reviewed legacy parent has no instrument identity. Both verified children reuse its posted receipt voucher.
    const old = await recordCustomerReceiptPrisma(tx, {profileId: profile.id, bookId: f.book.id, fiscalYearId: f.year.id, periodId: f.common.periodId,
      amountRials: 100n, occurredAt: received, financialAccountId: f.financial.id, bankAccountLedgerId: f.bank.id, customerAdvanceLedgerId: f.advance.id,
      source: {type: 'CUSTOMER_ARCHIVE_RECEIPT', id: randomUUID(), version: 1, payload: {reference: 'archive'}},
      actor: f.actor, idempotencyKey: randomUUID(), correlationId: randomUUID()});
    const resolutionDate = new Date('2026-11-02T10:00:00Z'), resolutionKey = randomUUID();
    const reviewed = [{key: 'pos', kind: 'CARD', amountRials: '1'}, {key: 'notes', kind: 'CASH', amountRials: '99'}]
      .map(part => ({...part, financialAccountId: f.financial.id, ledgerAccountId: f.bank.id}));
    const resolutionPayload = {receiptId: old.id, profileId: profile.id, parts: reviewed};
    const resolvedVoucher = await post('CUSTOMER_RECEIPT_RESOLUTION', resolutionKey, 100n, resolutionPayload, resolutionDate);
    const children: Array<{id: string; key: string}> = [];
    for (const part of reviewed) {
      const sourceId = resolutionKey + ':' + part.key;
      const child = await tx.accountingTreasuryTransaction.create({data: {...common, amountRials: part.amountRials, componentKind: part.kind,
        receiptGroupId: resolutionKey, sourceParentId: old.id, sourceAssetLedgerId: f.bank.id, idempotencyKey: sourceId,
        sourceType: 'CUSTOMER_RECEIPT_RESOLUTION', sourceId, sourceHash: resolvedVoucher.source.hash, postedVoucherId: old.postedVoucherId}});
      children.push({id: child.id, key: part.key});
    }
    await tx.accountingCustomerReceiptResolution.create({data: {receiptId: old.id, occurredAt: resolutionDate, idempotencyKey: resolutionKey,
      commandHash: resolvedVoucher.source.hash, evidence: {...resolutionPayload, children, ledgerVoucherId: resolvedVoucher.id}, createdBy: f.actor.id}});
    for (const [index, child] of children.entries()) await allocate(child.id, BigInt(reviewed[index].amountRials), resolutionDate);
    assert.equal(await actual(), '3000000000.1');
    const {evidence} = await readCommitmentDetails(db, seller, query);
    assert.deepEqual(evidence.map(row => row.occurredAt.toISOString()), [received.toISOString(),received.toISOString()]);
  });
});
