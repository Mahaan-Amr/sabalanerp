import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { customerFinanceFixture, signedCustomerContract } from './customerFinanceFixture';
import { createAccountingLedgerApplication, hashAccountingEvidence, IRR_ROUNDING_RULE_V1 } from '../accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository } from '../accountingLedgerPrismaRepository';
import { reverseProjectReturnWithin, settleProjectReturnWithin } from '../projectReturnSettlement';
import { prepareCustomerAllocationIntent } from '../accountingCustomerAllocationIntent';
import { ensureCustomerWorkspaceProfile, readCustomerWorkspace, recordCustomerAccountOperation, recordCustomerWorkspaceTreasury } from '../accountingCustomerWorkspace';

const url = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;
test('return posting keeps 100 free and 50 debt outstanding without cash backing', { skip: !url, timeout: 300000 }, async () => {
  const f = await customerFinanceFixture(url!);
  try {
    const customer = await f.customer();
    const db = f.db;
    await db.user.create({ data: { id: f.actor.id, username: f.actor.id, email: 'advance@example.invalid',
      password: 'no-login', firstName: 'Test', lastName: 'Accountant', role: 'ADMIN' } });
    const department = await db.department.create({ data: { name: randomUUID(), namePersian: 'آزمون' } });
    const contract = await signedCustomerContract(f, customer, department.id);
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
      referenceInvoiceId:null, rows:[], amountRials:'100', offsetRials:'0', freeRials:'100', designatedRials:'0', allocations:[] };
    const context = { bookId:f.book.id, periodId:f.common.periodId, fiscalYearId:f.year.id, documentDate:f.common.occurredAt,
      receivableLedgerId:f.receivable.id, customerAdvanceLedgerId:f.advance.id, actor:f.actor };
    await assert.rejects(db.$transaction(tx=>settleProjectReturnWithin(tx,group,credit.id,{...context,actor:{id:'viewer',profile:'VIEWER'}})));
    const post = () => db.$transaction(tx=>settleProjectReturnWithin(tx,group,credit.id,context));
    const command = await post();
    await assert.rejects(post());
    const after = await read();
    const item = after.openItems.find(row=>row.id === credit.id)!;
    assert.equal(after.debitOpenRials,50n);
    assert.deepEqual([item.freeRials,item.designatedRials,item.refundableRials],[100n,0n,0n]);
    const effects = [{creditItemId:credit.id,draftId:group.draftId,command,delivery:[]}];
    await assert.rejects(db.$transaction(tx=>reverseProjectReturnWithin(tx,effects,context,f.common.reason)),
      { code:'ACCOUNTING_MANAGER_REQUIRED' });
    const manual = { ...f.common, kind:'ALLOCATION' as const, amountRials:0n, allocations:[], idempotencyKey:randomUUID(),
      sourceAllocations:[{ creditItemId:credit.id, allocations:[{openItemId:before.openItems[0].id,amountRials:30n}] }] };
    await prepareCustomerAllocationIntent(db,customer,manual);
    const allocation = await recordCustomerWorkspaceTreasury(db,customer,manual);
    assert.ok('allocationIds' in allocation && Array.isArray(allocation.allocationIds));
    const partial = await read();
    assert.equal(partial.debitOpenRials,20n);
    assert.equal(partial.openItems.find(row=>row.id === credit.id)?.freeRials,70n);
    assert.equal(partial.netBalanceRials,after.netBalanceRials);
    assert.equal(partial.receipts.length,0);
    const manager = { ...f.actor, profile:'ACCOUNTING_MANAGER' as const };
    await assert.rejects(db.$transaction(tx=>reverseProjectReturnWithin(tx,effects,{...context,actor:manager},f.common.reason)),
      { status:409 });
    await recordCustomerWorkspaceTreasury(db,customer,{ ...f.common,actor:manager,kind:'REVERSE_ALLOCATION',
      allocationId:allocation.allocationIds[0],amountRials:0n,allocations:[],idempotencyKey:randomUUID() });
    const beforeAdvance = await read();
    const designate = { ...f.common, kind:'ALLOCATION' as const, allocations:[], amountRials:0n, sourceAllocations:[],
      idempotencyKey:randomUUID(), designations:[{ creditItemId:credit.id, contractId:contract.id,
        amountRials:40n, version:beforeAdvance.contracts[0].advance!.version }] };
    await prepareCustomerAllocationIntent(db,customer,designate);
    await recordCustomerWorkspaceTreasury(db,customer,designate);
    const held = await read();
    assert.equal(held.openItems.find(row=>row.id === credit.id)!.freeRials,60n);
    await assert.rejects(db.$transaction(tx=>reverseProjectReturnWithin(tx,effects,{...context,actor:manager},f.common.reason)),{status:409});
    const release = {...designate,idempotencyKey:randomUUID(),allocationVersion:held.allocationVersion,
      designations:[{...designate.designations[0],release:true,originId:held.advanceMovements[0].id,version:held.allocationVersion!}]};
    await prepareCustomerAllocationIntent(db,customer,release);
    await recordCustomerWorkspaceTreasury(db,customer,release);
    assert.equal((await read()).openItems.find(row=>row.id === credit.id)!.freeRials,100n);
    // The correction owner performs GL cancellation and replacement after undo. Simulate a later failure.
    await assert.rejects(db.$transaction(async tx=>{
      await reverseProjectReturnWithin(tx,effects,{...context,actor:{...f.actor,profile:'ACCOUNTING_MANAGER'}},f.common.reason);
      throw new Error('simulated replacement failure');
    }), /simulated replacement failure/);
    assert.equal((await read()).debitOpenRials,50n);
  } finally { await f.close(); }
});
test('a transferred project return protects the backing receipt until the transfer is reversed', { skip: !url, timeout: 300000 }, async () => {
  const f = await customerFinanceFixture(url!);
  try {
    const customer = await f.customer(), destinationId = await f.customer();
    const db = f.db;
    await db.user.create({ data: { id: f.actor.id, username: f.actor.id, email: 'return@example.invalid',
      password: 'no-login', firstName: 'Test', lastName: 'Accountant', role: 'ADMIN' } });
    const department = await db.department.create({ data: { name: randomUUID(), namePersian: 'آزمون' } });
    const contract = await signedCustomerContract(f, customer, department.id);
    const profile = await ensureCustomerWorkspaceProfile(db, customer, f.actor, f.common.occurredAt);
    const seedInvoice = async (referenceInvoiceId?: string) => {
      const posted = await db.$transaction(async tx => {
        const app = createAccountingLedgerApplication(createAccountingLedgerPrismaRepository(tx, true), {
          now: () => new Date(), nextReference: () => randomUUID() });
        const payload = { source: randomUUID(), amount: '50' };
        const evidence = { type:'PROJECT_RETURN', id:payload.source, version:1, payload, hash:hashAccountingEvidence(payload) };
        const line = (accountId:string, debitRials:bigint, creditRials:bigint, partyId?:string) => ({
          accountId, debitRials, creditRials, partyId, originalAmount:'50', rawAmountBeforeRounding:'50',
          originalCurrency:'IRR', roundingRuleVersion:IRR_ROUNDING_RULE_V1, evidence, description:f.common.reason, dimensions:[],
        });
        const draft = await app.createManualDraft({ bookId:f.book.id, fiscalYearId:f.year.id, periodId:f.common.periodId,
          idempotencyKey:payload.source, correlationId:payload.source, description:f.common.reason, actor:f.actor,
          documentDate:f.common.occurredAt, occurredAt:f.common.occurredAt, source:evidence,
          lines: referenceInvoiceId ? [line(f.counter.id,50n,0n), line(f.receivable.id,0n,50n,profile.accountingPartyId)] : [line(f.receivable.id,50n,0n,profile.accountingPartyId), line(f.counter.id,0n,50n)] });
        return app.postVoucher({ voucherId:draft.id, actor:f.actor, reason:f.common.reason });
      });
      const invoice = await db.accountingCommercialCustomerInvoice.create({ data: {
        profileId: profile.id, contractId: contract.id, contractVersion: 1, number: randomUUID(),
        ledgerVoucherId: posted.id, referenceInvoiceId, controlPolicyId: 'QA', controlPolicyVersion: 1,
        controlEvidenceType: 'QA', controlEvidenceId: randomUUID(), controlEvidenceVersion: 1, controlEvidenceHash: 'QA',
        netRials: 50, taxRials: 0, grossRials: 50, issuedAt: f.common.occurredAt, dueAt: f.common.occurredAt,
        status: referenceInvoiceId ? 'CREDIT_NOTE' : 'POSTED',
      } });
      const item = await db.accountingCustomerOpenItem.create({ data: {
        invoiceId: invoice.id, profileId: profile.id, contractId: contract.id, originalRials: 50,
        dueAt: f.common.occurredAt, postedAt: f.common.occurredAt, kind: referenceInvoiceId ? 'CREDIT' : 'RECEIVABLE',
        sourceKind: referenceInvoiceId ? 'PROJECT_RETURN' : 'SALE' } });
      return { invoice, item };
    };
    const sale = await seedInvoice();
    const receipt = await recordCustomerWorkspaceTreasury(db, customer, { ...f.common, financialAccountId: f.financial.id,
      bankLedgerId: f.bank.id, kind: 'RECEIPT', amountRials: 50n, allocations: [], idempotencyKey: randomUUID() });
    const allocation = await recordCustomerWorkspaceTreasury(db, customer, { ...f.common, receiptId: receipt.id,
      kind: 'ALLOCATION', amountRials: 0n, allocations: [{ openItemId: sale.item.id, amountRials: 50n }], idempotencyKey: randomUUID() });
    const credit = await seedInvoice(sale.invoice.id);
    const manager = { ...f.common, actor: { ...f.actor, profile: 'ACCOUNTING_MANAGER' as const }, managerApproved: true };
    const transfer = await recordCustomerAccountOperation(db, customer, { ...manager, kind: 'TRANSFER', amountRials: 50n,
      destinationId, creditItemId: credit.item.id, customerRequest: 'درخواست مشتری', idempotencyKey: randomUUID() });
    const release = () => recordCustomerWorkspaceTreasury(db, customer, { ...manager, kind: 'REVERSE_ALLOCATION',
      allocationId: allocation.id, amountRials: 0n, allocations: [], idempotencyKey: randomUUID() });
    await assert.rejects(release(), { code: 'RETURN_REFUND_LINKED' });
    await recordCustomerAccountOperation(db, customer, { ...manager, kind: 'REVERSE_TRANSFER', amountRials: 50n,
      transferVoucherId: transfer.voucherId!, idempotencyKey: randomUUID() });
    await release();
    const account = await readCustomerWorkspace(db, { id: customer, asOf: new Date(), userId: f.actor.id });
    assert.equal(account.openItems.find(item => item.id === credit.item.id)?.refundableRials, 0n);
  } finally { await f.close(); }
});
