import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createAccountingLedgerAdministration } from '../accountingLedgerAdministration';
import { readCustomerWorkspace, recordCustomerAccountOperation } from '../accountingCustomerWorkspace';
import { customerFinanceFixture } from './customerFinanceFixture';

const url = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;
test('manager posts an independent non-cash discount without debt and reverses the unused credit exactly once',
  { skip: !url, timeout: 240_000 }, async () => {
    const f = await customerFinanceFixture(url!);
    try {
      const {db, book, counter, common} = f;
      const actor = {...f.actor, profile:'ACCOUNTING_MANAGER' as const};
      const admin = createAccountingLedgerAdministration(db);
      const base = {bookId:book.id,codeSchemeId:book.codeSchemes[0].id,statementRole:'REVENUE' as const,
        currencyBehavior:'BASE_ONLY' as const,effectiveFrom:f.year.startsAt,actorId:actor.id};
      const parent = await db.accountingLedgerAccount.findUniqueOrThrow({where:{id:counter.parentId!}});
      const kol = await admin.createAccount({...base,code:'411',level:'KOL',normalSide:'CREDIT',parentId:parent.parentId!,titlePersian:'فروش'});
      const discountAccount = await admin.createAccount({...base,code:'411002',level:'MOIN',normalSide:'DEBIT',parentId:kol.id,
        contraAccountId:counter.id,titlePersian:'تخفیفات تسویه فروش'});
      const id = await f.customer();
      const read = () => readCustomerWorkspace(db,{id,asOf:new Date(),openingBasisAt:common.occurredAt,userId:actor.id});
      const before = await read();
      const ordinary = {...common,counterAccountId:discountAccount.id,amountRials:137n};
      await assert.rejects(recordCustomerAccountOperation(db,id,{...ordinary,kind:'CREDIT',idempotencyKey:randomUUID()}),
        {code:'DISCOUNT_RESTRICTED'});
      await assert.rejects(recordCustomerAccountOperation(db,id,{...ordinary,kind:'OPENING',amountRials:-137n,idempotencyKey:randomUUID(),
        openingReview:{expectedSnapshotHash:before.openingSnapshotHash!,identityConfirmed:true,totalConfirmed:true,
          lines:[{key:'credit',kind:'CREDIT',amountRials:137n,existingSourceIds:[],reference:'مستند مانده قبلی'}]}}),
        {code:'DISCOUNT_RESTRICTED'});
      const grant = {...common,actor,kind:'DISCOUNT' as const,counterAccountId:undefined,managerApproved:true,
        amountRials:137n,idempotencyKey:randomUUID()};
      const posted = await recordCustomerAccountOperation(db,id,grant);
      assert.deepEqual(await recordCustomerAccountOperation(db,id,grant),posted);
      const account = await read();
      assert.deepEqual([account.netBalanceRials,account.refundableRials,account.receipts.length],[-137n,0n,0]);
      const creditItemId = account.openItems[0].id;
      await assert.rejects(recordCustomerAccountOperation(db,id,{...grant,kind:'REFUND',creditItemId,idempotencyKey:randomUUID()}),
        {code:'DISCOUNT_RESTRICTED'});
      const undo = {...grant,kind:'REVERSE_DISCOUNT' as const,creditItemId,idempotencyKey:randomUUID()};
      const reversed = await recordCustomerAccountOperation(db,id,undo);
      assert.notEqual(reversed.voucherId,posted.voucherId);
      assert.deepEqual(await recordCustomerAccountOperation(db,id,undo),reversed);
      await assert.rejects(recordCustomerAccountOperation(db,id,{...undo,idempotencyKey:randomUUID()}),{code:'DISCOUNT_CHANGED'});
      const after = await read();
      assert.deepEqual([after.netBalanceRials,after.openItems.length,after.activityItems.length],[0n,0,2]);
    } finally { await f.close(); }
  });
