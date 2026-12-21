import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { customerFinanceFixture } from './customerFinanceFixture';
import { createAccountingLedgerApplication, hashAccountingEvidence, IRR_ROUNDING_RULE_V1 } from '../accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository } from '../accountingLedgerPrismaRepository';
import { reverseProjectReturnWithin, settleProjectReturnWithin } from '../projectReturnSettlement';
import { readCustomerWorkspace, recordCustomerAccountOperation } from '../accountingCustomerWorkspace';

const url = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;
test('return settlement offsets 50 and fences 40 from free credit of 10', { skip: !url, timeout: 300000 }, async () => {
  const f = await customerFinanceFixture(url!);
  try {
    const customer = await f.customer();
    const db = f.db;
    await db.user.create({ data: { id: f.actor.id, username: f.actor.id, email: 'advance@example.invalid',
      password: 'no-login', firstName: 'Test', lastName: 'Accountant', role: 'ADMIN' } });
    const department = await db.department.create({ data: { name: randomUUID(), namePersian: 'آزمون' } });
    const makeContract = () => db.salesContract.create({ data: { customerId: customer.slice(9), createdBy: f.actor.id,
      responsibleSellerId: f.actor.id, departmentId: department.id, contractNumber: randomUUID(), title: 'Test', titlePersian: 'آزمون',
      content: '', status: 'SIGNED', commercialFlowVersion: 1, commercialRevision: 1, salesApprovalRevision: 1,
      customerAcceptanceRevision: 1, createdAt: f.common.occurredAt, totalAmount: 300 } });
    const contract = await makeContract();
    const debit = await recordCustomerAccountOperation(db, customer, { ...f.common, kind:'DEBIT', amountRials:50n, idempotencyKey:randomUUID() });
    const read = () => readCustomerWorkspace(db, { id:customer, asOf:new Date(), userId:f.actor.id });
    const before = await read();
    // Isolate the settlement boundary. The finance owner supplies the return item and posted ledger reference.
    const posted = await db.$transaction(async tx => {
      const app = createAccountingLedgerApplication(createAccountingLedgerPrismaRepository(tx, true), {
        now: () => new Date(), nextReference: () => randomUUID() });
      const payload = { source: randomUUID(), amount: '100' };
      const evidence = { type:'PROJECT_RETURN', id:payload.source, version:1, payload, hash:hashAccountingEvidence(payload) };
      const line = (accountId:string, debitRials:bigint, creditRials:bigint, partyId?:string) => ({
        accountId, debitRials, creditRials, partyId, originalAmount:'100', rawAmountBeforeRounding:'100',
        originalCurrency:'IRR', roundingRuleVersion:IRR_ROUNDING_RULE_V1, evidence, description:f.common.reason, dimensions:[],
      });
      const draft = await app.createManualDraft({ bookId:f.book.id, fiscalYearId:f.year.id, periodId:f.common.periodId,
        idempotencyKey:payload.source, correlationId:payload.source, description:f.common.reason, actor:f.actor,
        documentDate:f.common.occurredAt, occurredAt:f.common.occurredAt, source:evidence,
        lines: [line(f.counter.id,100n,0n), line(f.receivable.id,0n,100n,before.profile!.accountingPartyId)] });
      return app.postVoucher({ voucherId:draft.id, actor:f.actor, reason:f.common.reason });
    });
    const credit = await db.accountingCustomerOpenItem.create({ data:{ kind:'CREDIT', originalRials:100,
      dueAt:f.common.occurredAt, postedAt:f.common.occurredAt, sourceKind:'PROJECT_RETURN', description:'مرجوعی پروژه', profileId:debit.profileId,
      contractId:contract.id, ledgerVoucherId:posted.id } });
    const group = { draftId:randomUUID(), caseId:randomUUID(), profileId:credit.profileId, contractId:contract.id,
      referenceInvoiceId:null, rows:[], amountRials:'100', offsetRials:'50', freeRials:'10', designatedRials:'40',
      allocations:[{openItemId:before.openItems[0].id,amountRials:'50'}] };
    const context = { bookId:f.book.id, periodId:f.common.periodId, fiscalYearId:f.year.id, documentDate:f.common.occurredAt,
      receivableLedgerId:f.receivable.id, customerAdvanceLedgerId:f.advance.id, actor:f.actor };
    await assert.rejects(db.$transaction(tx=>settleProjectReturnWithin(tx,group,credit.id,{...context,actor:{id:'viewer',profile:'VIEWER'}})));
    const post = () => db.$transaction(tx=>settleProjectReturnWithin(tx,group,credit.id,context));
    const command = await post();
    await assert.rejects(post());
    const after = await read();
    const item = after.openItems.find(row=>row.id === credit.id)!;
    assert.equal(after.debitOpenRials,0n);
    assert.deepEqual([item.freeRials,item.designatedRials,item.refundableRials],[10n,40n,0n]);
    const effects = [{creditItemId:credit.id,draftId:group.draftId,command,delivery:[]}];
    await assert.rejects(db.$transaction(tx=>reverseProjectReturnWithin(tx,effects,context,f.common.reason)),
      { code:'ACCOUNTING_MANAGER_REQUIRED' });
    // The correction owner performs GL cancellation and replacement after undo. Simulate a later failure.
    await assert.rejects(db.$transaction(async tx=>{
      await reverseProjectReturnWithin(tx,effects,{...context,actor:{...f.actor,profile:'ACCOUNTING_MANAGER'}},f.common.reason);
      throw new Error('simulated replacement failure');
    }), /simulated replacement failure/);
    assert.equal((await read()).debitOpenRials,0n);
  } finally { await f.close(); }
});
