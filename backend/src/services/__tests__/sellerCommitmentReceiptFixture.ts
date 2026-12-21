import { canonicalHash } from '@sabalanerp/partner-sales-contracts';
import { seedHistoricalAccountingRead } from './partnerAccountingHistoricalReadSeed';
import { customerFinanceData } from './customerFinanceFixture';
import { recordCustomerAccountOperation } from '../accountingCustomerWorkspace';
import { allocateCustomerReceiptPrisma, createReceivableCheckPrisma, reverseCustomerAllocationPrisma } from '../accountingCustomerTreasuryPrisma';
import { createAccountingLedgerApplication, hashAccountingEvidence, IRR_ROUNDING_RULE_V1 } from '../accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository } from '../accountingLedgerPrismaRepository';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';

export const url = process.env.LOCAL_QA_DATABASE_URL;
export async function inFixture(work: (db: PrismaClient, tx: Prisma.TransactionClient) => Promise<void>) {
  assert.ok(url);
  const target = new URL(url);
  const isolated = ['127.0.0.1:55432', 'localhost:55432'].includes(target.host)
    && /^\/sabalanerp_concurrency_[a-f0-9]{16}$/.test(target.pathname);
  assert.ok(isolated || (['127.0.0.1', 'localhost', 'postgres'].includes(target.hostname) && /^\/(?:sabalanerp|sab520_qa_\d+)$/.test(target.pathname)));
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

export async function ordinarySales(tx: Prisma.TransactionClient, query: {month: string; metric: string}, received: Date) {
  const name = randomUUID();
  const department = await tx.department.create({data: {name, namePersian: name}});
  const customer = await tx.crmCustomer.create({data: {firstName: 'مشتری', lastName: name}});
  const sellers = await Promise.all(['A','B'].map(async suffix => {
    const username = name + suffix;
    const user = await tx.user.create({data: {username, email: username + '@example.invalid', firstName: 'فروشنده', lastName: suffix,
      password: 'unused', departmentId: department.id, workspacePermissions: {create: [
        {workspace: 'sales', permissionLevel: 'view'}, {workspace: 'accounting', permissionLevel: 'view'}]}}});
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

export async function mixedReceipt(db: PrismaClient, tx: Prisma.TransactionClient, query: {month: string; metric: string}, received: Date) {
  const {contracts: [contract], sellers: [seller], customer} = await ordinarySales(tx, query, received);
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
  const post = async (type: string, id: string, amountRials: bigint, payload: Prisma.InputJsonObject, occurredAt = received, version = 1, bankAsset = type !== 'CHECK_INSTRUMENT') => {
    const source = {type, id, version, payload, hash: hashAccountingEvidence(payload)};
    const draft = await app.createManualDraft({bookId: f.book.id, fiscalYearId: f.year.id, periodId: f.common.periodId,
      occurredAt, documentDate: occurredAt, source, actor: f.actor, idempotencyKey: randomUUID(), correlationId: randomUUID(),
      description: f.common.reason, lines: [true,false].map(debit => ({accountId: debit ? (bankAsset ? f.bank.id : f.checks.id) : f.advance.id,
        financialAccountId: debit && bankAsset ? f.financial.id : undefined,
        partyId: !debit || !bankAsset ? profile.accountingPartyId : undefined,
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
  const allocation = await allocate(cheque.id, 70000000000n);
  return {f, seller, contract, profile, item, post, allocate, common, cheque, check, allocation};
}

// The coordinated writers are release-gated. Replay their historical evidence with real posted
// vouchers and the Accounting owner's immutable allocation reversal and reapplication commands.
export async function chequeOutcome(tx: Prisma.TransactionClient, fixture: Awaited<ReturnType<typeof mixedReceipt>>,
  cancelled: boolean, occurredAt: Date) {
  const {f, allocation, item, cheque, check, allocate, post} = fixture;
  const idempotencyKey = randomUUID();
  const reason = cancelled ? 'ثبت تکراری چک مشتری' : 'گواهی عدم پرداخت بانک';
  const reference = cancelled ? 'CANCEL-229' : 'BANK-123';
  const reversed = cancelled ? 70000000000n : 20000000000n;
  const reversals = [{allocationId: allocation.id, lines: [{openItemId: item.id, amountRials: String(reversed)}]}];
  await reverseCustomerAllocationPrisma(tx, {allocationId: allocation.id, reason, reference,
    bookId: f.book.id, fiscalYearId: f.year.id, periodId: f.common.periodId, customerAdvanceLedgerId: f.advance.id,
    receivableLedgerId: f.receivable.id, documentDate: occurredAt, idempotencyKey: idempotencyKey + ':reverse:' + allocation.id,
    correlationId: idempotencyKey, actor: { ...f.actor, profile: 'ACCOUNTING_MANAGER' as const }});
  if (!cancelled) await allocate(cheque.id, 50000000000n, occurredAt);
  const evidence = {kind: cancelled ? 'CANCEL_RECEIPT' : 'CHECK_SETTLE', receiptId: cheque.id, reversals, reason, reference,
    unpaidRials: cancelled ? '0' : String(reversed)};
  const voucher = await post(cancelled ? 'CUSTOMER_RECEIPT_CORRECTION' : 'CHECK_INSTRUMENT',
    cancelled ? idempotencyKey : check.id, reversed, evidence, occurredAt, cancelled ? 1 : 3);
  const commandHash = hashAccountingEvidence(evidence);
  await tx.accountingCheckInstrumentEvent.create({data: {checkInstrumentId: check.id, sequence: cancelled ? 2 : 3,
    eventType: cancelled ? 'CANCELLED' : 'PARTIAL_BANK_OUTCOME', occurredAt, actorId: f.actor.id,
    ledgerVoucherId: voucher.id, evidence, evidenceHash: commandHash}});
  await tx.accountingCheckInstrument.update({where: {id: check.id}, data: {status: cancelled ? 'CANCELLED' : 'DEPOSITED',
    unpaidRials: cancelled ? '0' : String(reversed)}});
  await tx.accountingCustomerReceiptAdjustment.create({data: {receiptId: cheque.id, kind: cancelled ? 'CANCEL_RECEIPT' : 'CHECK_NONPAYMENT',
    deltaRials: (-reversed).toString(), occurredAt, ledgerVoucherId: voucher.id, idempotencyKey, commandHash, reason, reference, createdBy: f.actor.id}});
}

export async function partnerReceiptFixture(db: PrismaClient, tx: Prisma.TransactionClient, received: Date) {
  const {fixture: {invoice, row, revision}, actorId} = await seedHistoricalAccountingRead(db);
  const prepared = invoice.sourceSnapshot.partnerPreparation;
  await tx.workspacePermission.create({data: {userId: actorId, workspace: 'accounting', permissionLevel: 'view'}});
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
  return {row, actorId, id, invoice, prepared};
}
