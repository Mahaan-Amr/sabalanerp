import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { customerFinanceFixture } from './customerFinanceFixture';
import { tripInvoiceFixture } from './tripInvoiceFixture';
import { prepareCustomerAllocationIntent } from '../accountingCustomerAllocationIntent';
import { recordCustomerWorkspaceTreasury, readCustomerWorkspace } from '../accountingCustomerWorkspace';
import { createSalesInvoiceService } from '../salesDispatchInvoice/service';

const url = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;
for (const [configured,lateDesignation] of [[false,false],[true,false],[false,true]]) test((lateDesignation?'late designation after issue: ':'')+'exit consumes only exact reservations with '+(configured?'inclusive':'deferred')+' tax', { skip: !url, timeout: 350000 }, async () => {
  const f = await customerFinanceFixture(url!);
  try {
    const db = f.db;
    const { actor, loading, customer, candidates } = await db.$transaction(tx => tripInvoiceFixture(tx, f.common.occurredAt), { timeout: 60000 });
    const party = 'customer:' + customer.id;
    const common = { ...f.common, actor: { ...f.actor, id: actor.id } };
    await recordCustomerWorkspaceTreasury(db, party, { ...common, kind: 'RECEIPT',
      parts: [
        { key:'check', kind:'CHECK', amountRials:300n, financialAccountId:f.financial.id, ledgerAccountId:f.checks.id,
          check: { serialNumber:'123456', bankName:'آزمون', dueAt:new Date('2026-12-29') } },
        { key:'bank', kind:'BANK', amountRials:150n, financialAccountId:f.financial.id, ledgerAccountId:f.bank.id },
      ], amountRials: 450n, allocations: [], idempotencyKey: randomUUID() });
    const read = async () => readCustomerWorkspace(db, { id: party,
      openingBasisAt: new Date(), asOf: (await db.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`)[0].at, userId: actor.id });
    const service = createSalesInvoiceService(db, async () => Buffer.from('synthetic pdf'));
    const candidate = await db.accountingDispatchCandidate.findUniqueOrThrow({ where: { id: candidates[1] }, include: { allocationRevision: true } });
    const ctx = { actorId: actor.id, workspace: 'accounting' as const, queueTurnId: candidate.allocationRevision.queueTurnId };
    const issue = () => service.issue(ctx, loading.id, 'first-issue');
    const earlyInvoice = lateDesignation ? await issue() : null;
    const before = await read();
    assert.equal(before.contracts.length, 3);
    const command = { ...common, kind: 'ALLOCATION' as const, allocations: [], amountRials: 0n, idempotencyKey: randomUUID(),
      sourceAllocations: [], designations: before.contracts.flatMap(row => before.receipts.map(receipt => ({ contractId: row.id,
        version: row.advance!.version, receiptId: receipt.id, amountRials: receipt.checkInstrumentId ? 100n : 50n }))) };
    await prepareCustomerAllocationIntent(db, party, command);
    await recordCustomerWorkspaceTreasury(db, party, command);
    if(lateDesignation) assert.equal((await read()).advanceMovements.some(row=>row.kind==='RESERVE'),false);
    const { id } = earlyInvoice ?? await issue();
    const manager = { id: actor.id, profile:'ACCOUNTING_MANAGER' as const };
    const effectiveFrom = common.occurredAt;
    if (configured) await createAccountingTaxRulePrisma(db, { legalEntityId:f.book.legalEntityId, actor:manager, code:'dispatch',
      version:1, effectiveFrom, exempt:false, rateBasisPoints:2500, citation:'synthetic',
      invoiceType:'SALE', invoicePattern:'ORIGINAL', allocationRule:'INCLUSIVE', roundingRule:'HALF_UP_IRR' });
    const tripLines=await db.logisticsAllocationRevisionLine.findMany({where:{revisionId:candidate.allocationRevision.id}});
    for (const { id:contractId } of before.contracts.filter(row=>row.id!==tripLines[0].sourceContractId)) {
      await db.$transaction(tx=>provisionApprovedSalesContractCustomer(tx,{ contractId, approvedAt:effectiveFrom, actorId:actor.id }));
      await createControlTransferPolicyPrisma(db, { actor:manager, contractId, effectiveFrom, version:1,
        recognitionPoint:'GUARD_EXIT', carriage:'CUSTOMER_APPOINTED' });
    }
    const waybill = await db.accountingDispatchWaybill.findFirstOrThrow({ where:{ candidateId:candidate.id } });
    const snapshot = { salesInvoiceId:id, waybillId:waybill.id, queueTurnId:ctx.queueTurnId, allocationRevisionId:candidate.allocationRevision.id };
    const exit = await db.guardPhysicalExit.create({ data:{ waybillId:waybill.id, queueTurnId:ctx.queueTurnId, allocationRevisionId:candidate.allocationRevision.id, method:'MANAGER_RECORDED_PAST_EXIT',
      recordedBy:actor.id, occurredAt:new Date(), snapshot, integrityHash:guardPhysicalExitIntegrityHash(snapshot) } });
    const { reconcileDispatchExit, settleExitWithin } = await import('../salesDispatchInvoice/settlement');
    const closing=tripLines[0];
    const { captureContractQuantityVersionAtFinancialApproval, readShipmentQuantityProjection }=await import('../shipmentQuantityProjectionStore');
    const finance=await db.accountingFinancialRecord.findFirstOrThrow({where:{contractId:closing.sourceContractId}});
    await db.$transaction(tx=>captureContractQuantityVersionAtFinancialApproval(tx,{contractId:closing.sourceContractId!,
      financialRecordId:finance.id,approvedAt:finance.financiallyApprovedAt!}));
    for (const [kind,quantity] of [['LEGACY_DISPATCHED','1.75'],['ALLOCATION_FINALIZED','1.25'],['PHYSICAL_EXIT','1.25']] as const) {
      const row={id:randomUUID(),contractId:closing.sourceContractId!,contractItemId:closing.sourceContractItemId!,
        productRowId:closing.productRowId,unit:closing.unit,kind,quantity:exactQuantityText(quantity),effectiveAt:exit.occurredAt.toISOString(),
        recordedAt:exit.occurredAt.toISOString(),sourceId:kind==='PHYSICAL_EXIT'?exit.id+':'+closing.id:randomUUID(),
        sourceType:kind==='PHYSICAL_EXIT'?exit.method:kind,sourceVersion:1,integrityHash:'',metadata:{}};
      await db.shipmentQuantityEvidence.create({data:{...row,integrityHash:shipmentQuantityEvidenceIntegrityHash(row)}});
    }
    const projection=await readShipmentQuantityProjection(db,{contractId:closing.sourceContractId!});
    assert.equal(projection.rows[0]?.health,'CURRENT',JSON.stringify(projection.rows));
    const automatic = (invoiceId:string|null) => db.$transaction(tx=>settleExitWithin(tx,exit.id,invoiceId),{timeout:30000});
    const review = () => db.accountingExceptionCase.findFirstOrThrow({where:{sourceType:'DISPATCH_EXIT',sourceId:exit.id,code:'DISPATCH_REVIEW'}});
    await automatic(null);
    assert.equal((await review()).status,'OPEN');
    await automatic(id);
    assert.equal((await review()).status,'RESOLVED');
    const beforeReplay=await db.accountingCommercialCustomerInvoice.count({where:{dispatchInvoiceId:id}});
    assert.equal(beforeReplay,2);
    await automatic(id);
    assert.equal(await db.accountingCommercialCustomerInvoice.count({where:{dispatchInvoiceId:id}}),beforeReplay);
    assert.equal((await read()).netBalanceRials,-250n);
    const reconcile = () => reconcileDispatchExit(db,{ exitId:exit.id, invoiceId:id, actor:manager, reason:'تطبیق بارنامه و فاکتور' });
    await assert.rejects(reconcileDispatchExit(db,{ exitId:exit.id, invoiceId:id, actor:f.actor, reason:'بدون اختیار مدیر' }),{status:403});
    const result = await reconcile();
    assert.equal(result.kind,'POSTED');
    const invoices=await db.accountingCommercialCustomerInvoice.findMany({where:{dispatchInvoiceId:id}});
    assert.deepEqual(invoices.map(row=>[row.netRials.toFixed(),row.taxRials.toFixed(),row.grossRials.toFixed()]),configured ? [['80','20','100'],['80','20','100']] : [['100','0','100'],['100','0','100']]);
    assert.deepEqual(await reconcile(),result);
    const after = await read();
    assert.deepEqual(after.exitedSales.map(row => row.amountRials), ['100','100']);
    assert.equal(after.netBalanceRials,-250n);
    assert.equal(after.debitOpenRials,0n);
    assert.equal(after.advanceMovements.filter(row=>row.kind==='CONSUME').length,4);
    assert.equal(after.receipts.reduce((sum,row)=>sum+row.freeRials,0n),50n);
    assert.equal(after.contracts.find(row=>row.id===closing.sourceContractId)!.advance!.designatedRials,0n);
    const { completeDispatchCost } = await import('../salesDispatchInvoice/dispatchCost');
    const complete = () => completeDispatchCost(db,{invoiceId:result.postingIds[0],actor:manager});
    await assert.rejects(complete(),{status:409});
    const lines = await db.logisticsAllocationRevisionLine.findMany({where:{revisionId:snapshot.allocationRevisionId}});
    for (const row of lines) {
      const evidence = { id:randomUUID(),contractId:row.sourceContractId!,contractItemId:row.sourceContractItemId!,
        productRowId:row.productRowId,quantity:exactQuantityText(row.quantity),unit:row.unit,kind:'PHYSICAL_EXIT' as const,
        effectiveAt:exit.occurredAt.toISOString(),recordedAt:exit.recordedAt.toISOString(),sourceId:exit.id+':'+row.id,
        sourceType:exit.method,sourceVersion:1,integrityHash:'',metadata:{physicalExitId:exit.id,allocationLineId:row.id} };
      const stored=await db.shipmentQuantityEvidence.findFirst({where:{sourceId:evidence.sourceId}}) ??
        await db.shipmentQuantityEvidence.create({data:{...evidence,integrityHash:shipmentQuantityEvidenceIntegrityHash(evidence)}});
      const valuation=await publishInventoryValuationEvidencePrisma(db,{shipmentQuantityEvidenceId:stored.id,valuationVersion:1,
        valuationMethod:'SPECIFIC_IDENTIFICATION',inventoryDocumentId:randomUUID(),unitCostRials:4n,actorId:actor.id});
      await publishInventoryCostEvidencePrisma(db,{legalEntityId:f.book.legalEntityId,valuationEvidenceId:valuation.id});
    }
    const cost=await complete();
    assert.equal(cost.costRials,'5');
    assert.deepEqual(await complete(),cost);
    assert.equal((await read()).netBalanceRials,-250n);
    if (!configured) {
      const {correctCommercialInvoice}=await import('../salesDispatchInvoice/financialCorrection');
      const portion=invoices.find(row=>row.contractId!==closing.sourceContractId)!;
      const correction={reason:'بازبینی سهم فاکتور',commandId:randomUUID(),expectedVoucherId:portion.ledgerVoucherId,totalRials:'60'};
      const submit=(body=correction)=>correctCommercialInvoice(db,portion.id,actor.id,body);
      const reduction=await submit();
      assert.equal(reduction.replayed,false);
      assert.deepEqual(await submit(),{voucherId:reduction.voucherId,replayed:true});
      await assert.rejects(submit({...correction,totalRials:'90'}),{code:'IDEMPOTENCY_KEY_REUSED'});
      await assert.rejects(submit({...correction,commandId:randomUUID()}),{code:'DISPATCH_CORRECTION_STALE'});
      const reducedAccount=await read();
      assert.equal(reducedAccount.netBalanceRials,-290n);
      assert.equal(reducedAccount.debitOpenRials,0n);
      const released=reducedAccount.advanceMovements.filter(row=>row.kind==='RESTORE');
      assert.ok(released.every(row=>row.contractId===portion.contractId && row.invoiceId===id));
      assert.equal(released.reduce((sum,row)=>sum+row.deltaRials,0n),40n);
      await submit({...correction,expectedVoucherId:reduction.voucherId,commandId:randomUUID(),totalRials:'80'});
      const raised=await read();
      assert.equal(raised.netBalanceRials,-270n);
      assert.equal(raised.debitOpenRials,20n);
      assert.deepEqual(await submit(),{voucherId:reduction.voucherId,replayed:true});
      assert.deepEqual(await db.accountingCommercialCustomerInvoice.findUnique({where:{id:portion.id}}),portion);
      assert.equal(cost.taxInvoiceId,null);
      await assert.rejects(completeDispatchCost(db,{actor:manager,invoiceId:result.postingIds[0],reconcileDocument:true}),{status:409});
      assert.ok(invoices.every(row=>row.taxInvoiceId!==null)); // reserved immutable link only
      assert.equal(await db.accountingExceptionCase.count({where:{sourceId:{in:result.postingIds},code:'DISPATCH_DOCUMENT_PENDING',status:'OPEN'}}),1);
      assert.equal(await db.accountingTaxInvoice.count({where:{commercialInvoiceId:{in:result.postingIds}}}),0);
      return;
    }
    assert.ok(cost.taxInvoiceId);
    const first = await db.accountingDispatchCandidate.findUniqueOrThrow({where:{id:candidates[0]},include:{allocationRevision:true}});
    const firstBill=await db.accountingDispatchWaybill.findFirstOrThrow({where:{candidateId:first.id}});
    const pastScope={queueTurnId:first.allocationRevision.queueTurnId,allocationRevisionId:first.allocationRevision.id,waybillId:firstBill.id};
    const past=await db.guardPhysicalExit.create({data:{...pastScope,method:'MANAGER_RECORDED_PAST_EXIT',recordedBy:actor.id,
      occurredAt:new Date(),snapshot:pastScope,integrityHash:guardPhysicalExitIntegrityHash(pastScope)}});
    await db.$transaction(tx=>settleExitWithin(tx,past.id,null));
    const {dispatchReviews}=await import('../salesDispatchInvoice/settlement');
    assert.equal((await dispatchReviews(db,manager)).find(row=>row.exitId===past.id)?.invoice,null);
    const matched=await service.issue({...ctx,queueTurnId:past.queueTurnId},loading.id,'late-issue');
    await assert.rejects(reconcileDispatchExit(db,{exitId:past.id,invoiceId:id,actor:manager,reason:'نوبت نامنطبق'}),{status:409});
    await reconcileDispatchExit(db,{exitId:past.id,invoiceId:matched.id,actor:manager,reason:'تطبیق خروج قبلی'});
    assert.equal((await read()).debitOpenRials,100n);
    assert.equal((await read()).advanceMovements.filter(row=>row.kind==='CONSUME').length,4);
    const extra=await recordCustomerWorkspaceTreasury(db,party,{...common,kind:'RECEIPT',
      financialAccountId:f.financial.id,bankLedgerId:f.bank.id,amountRials:40n,allocations:[],idempotencyKey:randomUUID()});
    const later={...common,occurredAt:new Date(),kind:'ALLOCATION' as const,amountRials:0n,allocations:[],idempotencyKey:randomUUID(),
      sourceAllocations:[{receiptId:after.receipts.find(row=>row.checkInstrumentId)!.id,
        allocations:[{openItemId:(await read()).openItems[0].id,amountRials:50n}]},{receiptId:extra.id,allocations:[{openItemId:(await read()).openItems[0].id,amountRials:40n}]}]};
    await prepareCustomerAllocationIntent(db,party,later);
    await recordCustomerWorkspaceTreasury(db,party,later);
    const earlyCtx={...ctx,queueTurnId:past.queueTurnId};
    await service.voidAfterExit(earlyCtx,loading.id,matched.id,'اصلاح مساحت واقعی سنگ',null);
    const replaceArea=()=>service.issue(earlyCtx,loading.id,'corrected-area',undefined,
      {invoiceId:matched.id,widthCm:'25',reason:'اندازه‌گیری مجدد عرض سنگ'});
    const denied=await db.featurePermission.create({data:{userId:actor.id,workspace:'accounting',
      feature:'accounting_treasury_manage',permissionLevel:'none'}});
    await assert.rejects(replaceArea(),{status:403});
    assert.equal((await read()).netBalanceRials,-190n);
    await db.featurePermission.delete({where:{id:denied.id}});
    const corrected=await replaceArea();
    assert.deepEqual(await replaceArea(),corrected);
    assert.equal((await reconcileDispatchExit(db,{exitId:past.id,invoiceId:corrected.id,actor:manager,reason:'بازخوانی اصلاحیه فاکتور خروج'})).kind,'POSTED');
    assert.equal((await read()).netBalanceRials,-265n);
    const {createDispatchCorrection,postDispatchCorrection,verifyGuardPhysicalReturn}=await import('../dispatchCorrectionOutage');
    const changed=tripLines[1];
    const authority={actorRole:'ADMIN',workspace:'accounting',workspacePermission:'admin'};
    const movement=await db.securityVehicleMovement.create({data:{movementNumber:randomUUID(),direction:'INBOUND',
      purpose:'SALES_RETURN',status:'INFO_COMPLETED',loadingId:loading.id,occurredAt:new Date(),completedAt:new Date(),createdBy:actor.id}});
    const witnessed=await db.shipmentQuantityEvidence.findFirstOrThrow({where:{sourceId:exit.id+':'+changed.id}});
    const returned=await verifyGuardPhysicalReturn(db,{movementId:movement.id,dispatchEvidenceId:witnessed.id,quantity:'1',actorId:actor.id,authority});
    const correction=await createDispatchCorrection(db,{waybillId:waybill.id,reason:'اصلاح پس از ورود تأییدشده',effectiveAt:new Date(),
      actorId:actor.id,authority,lines:[{contractItemId:changed.sourceContractItemId!,quantity:'-1',returnEvidenceId:returned.id}]});
    const post=()=>postDispatchCorrection(db,{correctionId:correction.id,actorId:actor.id,authority,idempotencyKey:'dispatch-correction'});
    const adjustment=await post();
    assert.deepEqual(await post(),adjustment);
    const reduced=await read();
    assert.equal(reduced.netBalanceRials,-345n);
    assert.equal(reduced.debitOpenRials,0n);
    const restored=reduced.advanceMovements.filter(row=>row.kind==='RESTORE');
    assert.equal(restored.length,2);
    assert.ok(restored.every(row=>row.contractId===changed.sourceContractId && row.invoiceId===id && row.originId));
    for (const receipt of before.receipts) {
      assert.equal(restored.find(r=>r.receiptId===receipt.id)?.deltaRials,receipt.checkInstrumentId?50n:30n);
    }
    const increased=await createDispatchCorrection(db,{waybillId:waybill.id,reason:'برگشت اصلاح با حفظ اصل خروج',effectiveAt:new Date(),
      actorId:actor.id,authority,reversalOfId:correction.id,lines:[{contractItemId:changed.sourceContractItemId!,quantity:'1'}]});
    await postDispatchCorrection(db,{correctionId:increased.id,actorId:actor.id,authority,idempotencyKey:'opposite-correction'});
    const increasedAccount=await read();
    assert.equal(increasedAccount.debitOpenRials,80n);
    assert.equal(increasedAccount.netBalanceRials,-265n);
    assert.equal(increasedAccount.openItems.find(row=>row.kind==='RECEIVABLE')?.correctionInvoiceId,
      invoices.find(row=>row.contractId===changed.sourceContractId)!.id);
    // A later receipt can target exact amounts across two trips. The third
    // portion belongs to the same customer but must stay open.
    const other=await db.$transaction(tx=>tripInvoiceFixture(tx,f.common.occurredAt),{timeout:60000});
    const otherParty='customer:'+other.customer.id;
    const otherRead=async()=>readCustomerWorkspace(db,{id:otherParty,userId:other.actor.id,
      openingBasisAt: new Date(), asOf:(await db.$queryRaw<{at:Date}[]>`SELECT clock_timestamp() AS at`)[0].at});
    const targets:string[]=[];
    const documents:Array<{id:string;queueTurnId:string}>=[];
    for (const candidateId of other.candidates) {
      const row=await db.accountingDispatchCandidate.findUniqueOrThrow({where:{id:candidateId},include:{allocationRevision:true}});
      const bill=await db.accountingDispatchWaybill.findFirstOrThrow({where:{candidateId}});
      const scope={queueTurnId:row.allocationRevision.queueTurnId,allocationRevisionId:row.allocationRevision.id,waybillId:bill.id};
      const current=await service.issue({...ctx,actorId:other.actor.id,queueTurnId:scope.queueTurnId},other.loading.id,randomUUID());
      documents.push({id:current.id,queueTurnId:scope.queueTurnId});
      const guard=await db.guardPhysicalExit.create({data:{...scope,method:'MANAGER_RECORDED_PAST_EXIT',recordedBy:other.actor.id,
        occurredAt:new Date(),snapshot:scope,integrityHash:guardPhysicalExitIntegrityHash(scope)}});
      const result=await reconcileDispatchExit(db,{exitId:guard.id,invoiceId:current.id,actor:{...manager,id:other.actor.id},reason:'تطبیق دو سفر مستقل'});
      targets.push((await otherRead()).openItems.find(r=>r.invoiceId===result.postingIds[0])!.id);
    }
    const otherAt={...common,actor:{...f.actor,id:other.actor.id},occurredAt:new Date(),allocations:[]};
    const incoming=await recordCustomerWorkspaceTreasury(db,otherParty,{...otherAt,kind:'RECEIPT',financialAccountId:f.financial.id,
      bankLedgerId:f.bank.id,amountRials:125n,idempotencyKey:randomUUID()});
    const selected={...otherAt,kind:'ALLOCATION' as const,idempotencyKey:randomUUID(),amountRials:0n,
      sourceAllocations:[{receiptId:incoming.id,allocations:[{openItemId:targets[0],amountRials:24n},{openItemId:targets[1],amountRials:100n}]}]};
    await prepareCustomerAllocationIntent(db,otherParty,selected);
    const apply=()=>recordCustomerWorkspaceTreasury(db,otherParty,selected);
    assert.deepEqual(await apply(),await apply());
    const allocated=await otherRead();
    assert.equal(allocated.receipts[0].freeRials,1n);
    assert.equal(allocated.debitOpenRials,176n);
    assert.deepEqual(targets.map(id=>allocated.activityItems.find(r=>r.id===id)?.remainingRials),[76n,0n]);
    const follow={...otherAt,occurredAt:new Date()};
    await recordCustomerWorkspaceTreasury(db,otherParty,{...follow,kind:'RECEIPT',amountRials:152n,idempotencyKey:randomUUID(),
      parts:[{key:'old',kind:'CHECK',amountRials:76n,financialAccountId:f.financial.id,ledgerAccountId:f.checks.id,
        check:{serialNumber:'original-76',bankName:'بانک',dueAt:new Date('2026-12-30')}},
        {key:'new',kind:'CASH',amountRials:76n,financialAccountId:f.cashbox.id,ledgerAccountId:f.cashLedger.id}]});
    const components=(await otherRead()).receipts;
    const instrument=components.find(row=>row.componentKind==='CHECK')!;
    const substitute=components.find(row=>row.componentKind==='CASH')!;
    await recordCustomerWorkspaceTreasury(db,otherParty,{...follow,kind:'ALLOCATION',receiptId:instrument.id,amountRials:0n,
      allocations:[{openItemId:targets[0],amountRials:76n}],idempotencyKey:randomUUID()});
    await recordCustomerWorkspaceTreasury(db,otherParty,{...follow,kind:'CHECK_REPLACE',receiptId:instrument.id,expectedSequence:1,
      disposition:'RETURNED',replacements:[{receiptId:substitute.id,amountRials:76n}],amountRials:76n,idempotencyKey:randomUUID()});
    const previous=await otherRead();
    const correctedContext={...ctx,actorId:other.actor.id,queueTurnId:documents[0].queueTurnId};
    await service.voidAfterExit(correctedContext,other.loading.id,documents[0].id,'اصلاح مساحت واقعی سنگ',null);
    await assert.rejects(service.issue(correctedContext,other.loading.id,'blocked',undefined,
      {invoiceId:documents[0].id,widthCm:'10',reason:'بازنگری مساحت ثبت شده'}),/تعهد جداگانه/);
    const unchanged=await otherRead();
    assert.equal(unchanged.netBalanceRials,previous.netBalanceRials);
    assert.equal(unchanged.receipts.find(row=>row.id===substitute.id)?.freeRials,0n);
    assert.equal(unchanged.receipts.find(row=>row.id===instrument.id)?.freeRials,0n);
    const release = { ...otherAt, kind:'RELEASE_INVOICE' as const, actor:{ ...otherAt.actor,profile:'ACCOUNTING_MANAGER' as const },
      occurredAt:new Date(), allocationId:allocated.receipts[0].allocations[0].id, idempotencyKey:randomUUID(),
      amountRials:40n, allocations:[{openItemId:targets[1],amountRials:40n}] };
    const releaseShare = (input:typeof release) => recordCustomerWorkspaceTreasury(db,otherParty,input);
    await assert.rejects(recordCustomerWorkspaceTreasury(db,otherParty,{...release,actor:{...release.actor,profile:'ACCOUNTANT'}}),{status:403});
    await assert.rejects(releaseShare({...release,amountRials:101n,allocations:[{openItemId:targets[1],amountRials:101n}]}));
    assert.deepEqual(await releaseShare(release),await releaseShare(release));
    await assert.rejects(releaseShare({...release,amountRials:41n,allocations:[{openItemId:targets[1],amountRials:41n}]}));
    const partial=await otherRead();
    const bank=partial.receipts.find(row=>row.id===incoming.id)!;
    assert.equal(bank.freeRials,41n);
    assert.equal(partial.netBalanceRials,unchanged.netBalanceRials);
    assert.deepEqual(targets.map(id=>partial.activityItems.find(r=>r.id===id)?.remainingRials),[0n,40n]);
    const retained=bank.allocations.find(row=>!row.reversedAt)!;
    await releaseShare({...release,allocationId:retained.id,occurredAt:new Date(),idempotencyKey:randomUUID(),
      amountRials:60n,allocations:[{openItemId:targets[1],amountRials:60n}]});
    const freed=await otherRead();
    assert.equal(freed.receipts.find(row=>row.id===incoming.id)?.freeRials,101n);
    assert.deepEqual(targets.map(id=>freed.activityItems.find(r=>r.id===id)?.remainingRials),[0n,100n]);
    const seeded=await seedHistoricalAccountingRead(db,undefined,true,{},true);
    const accountId='partner:historical-account';
    const partnerRead=async (userId:string)=>readCustomerWorkspace(db,{id:accountId,userId,
      openingBasisAt: new Date(), asOf:(await db.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`)[0].at});
    await assert.rejects(partnerRead('historical-partner'),{status:403});
    const internal=await partnerRead(seeded.actorId);
    assert.deepEqual(internal.contracts.map(row=>row.id),[seeded.fixture.row.internalRecordId]);
    const partnerCommon={...common,actor:{...common.actor,id:seeded.actorId}};
    const receipt=await recordCustomerWorkspaceTreasury(db,accountId,{...partnerCommon,kind:'RECEIPT',
      financialAccountId:f.financial.id,bankLedgerId:f.bank.id,amountRials:1234n,allocations:[],idempotencyKey:randomUUID()});
    const workspace=await partnerRead(seeded.actorId);
    assert.ok(workspace.receipts.some(row=>row.id===receipt.id));
    const target=workspace.contracts[0];
    const plan={...partnerCommon,kind:'ALLOCATION' as const,allocations:[],amountRials:0n,idempotencyKey:randomUUID(),sourceAllocations:[],
      designations:[{contractId:target.id,version:target.advance!.version,receiptId:receipt.id,amountRials:1234n}]};
    await prepareCustomerAllocationIntent(db,accountId,plan);
    await recordCustomerWorkspaceTreasury(db,accountId,plan);
    assert.equal((await partnerRead(seeded.actorId)).contracts[0].advance?.designatedRials,1234n);
    await createControlTransferPolicyPrisma(db,{actor:manager,contractId:target.id,effectiveFrom,version:1,
      recognitionPoint:'DESTINATION_ACCEPTANCE',carriage:'SABALAN_APPOINTED'});
    const {partnerExitFixture}=await import('./partnerExitFixture');
    const trip=await db.$transaction(tx=>partnerExitFixture(tx,seeded.fixture,seeded.actorId));
    await db.$transaction(tx=>settleExitWithin(tx,trip.exitId,trip.invoiceId),{timeout:30000});
    const reviewer={...manager,id:seeded.actorId};
    assert.equal((await partnerRead(seeded.actorId)).netBalanceRials,-1234n);
    assert.match((await dispatchReviews(db,reviewer)).find(row=>row.exitId===trip.exitId)!.message,/سیاست قبلی/);
    const approve=()=>reconcileDispatchExit(db,{exitId:trip.exitId,invoiceId:trip.invoiceId,actor:reviewer,
      reason:'تطبیق قرارداد حمل سبلان با خروج و تأیید مدیر'});
    const approved=await approve();
    assert.deepEqual(await approve(),approved);
    const settled=await partnerRead(seeded.actorId);
    assert.equal(settled.netBalanceRials,366n); // 1600 wholesale less 1234. Retail is 2000.
    assert.equal(settled.openItems[0].contractId,target.id);
    assert.equal(settled.contracts[0].advance?.designatedRials,0n);
    assert.equal(settled.receipts[0].remainingRials,0n);
    const onAccount = (body: Parameters<typeof recordCustomerWorkspaceTreasury>[2]) =>
      recordCustomerWorkspaceTreasury(db, accountId, body);
    const at = { ...partnerCommon, occurredAt: new Date(), allocations: [] };
    await onAccount({ ...at, kind: 'RECEIPT', amountRials: 732n, idempotencyKey: randomUUID(), parts: [
      { key: 'partner-check', kind: 'CHECK', amountRials: 366n, financialAccountId: f.financial.id, ledgerAccountId: f.checks.id,
        check: { serialNumber: 'partner-366', bankName: 'بانک', dueAt: new Date('2026-12-30') } },
      { key: 'partner-cash', kind: 'CASH', amountRials: 366n, financialAccountId: f.cashbox.id, ledgerAccountId: f.cashLedger.id },
    ] });
    const paid = await partnerRead(seeded.actorId);
    const cheque = paid.receipts.find(row => row.componentKind === 'CHECK')!;
    const cash = paid.receipts.find(row => row.componentKind === 'CASH')!;
    await onAccount({ ...at, kind: 'ALLOCATION', receiptId: cheque.id, amountRials: 0n, idempotencyKey: randomUUID(),
      allocations: [{ openItemId: settled.openItems[0].id, amountRials: 366n }] });
    const replace = { ...at, kind: 'CHECK_REPLACE' as const, receiptId: cheque.id, amountRials: 366n,
      expectedSequence: 1, replacements: [{ receiptId: cash.id, amountRials: 366n }], disposition: 'RETURNED', idempotencyKey: randomUUID() };
    await assert.rejects(onAccount({ ...replace, actor: { ...at.actor, id: 'historical-partner' } }), { status: 403 });
    await onAccount(replace);
    const replaced = await partnerRead(seeded.actorId);
    assert.equal(replaced.profile?.partySourceKind, 'PARTNER');
    assert.equal(replaced.profile?.partySourceId, 'historical-account');
    assert.equal(replaced.netBalanceRials, 0n);
    assert.equal(replaced.replacementHistory?.[0].receiptId, cheque.id);
    assert.equal(replaced.activityItems.find(row => row.id === settled.openItems[0].id)?.contractId, target.id);
    assert.equal(replaced.activityItems.find(row => row.id === settled.openItems[0].id)?.remainingRials, 0n);
  } finally { await f.close(); }
});
import { publishInventoryValuationEvidencePrisma,publishInventoryCostEvidencePrisma } from '../accountingCustomerTreasuryPrisma';
import { shipmentQuantityEvidenceIntegrityHash } from '../shipmentQuantityProjectionStore';
import { exactQuantityText } from '../exactQuantity';
import { seedHistoricalAccountingRead } from './partnerAccountingHistoricalReadSeed';
import { guardPhysicalExitIntegrityHash } from '../physicalGateExit';
import { createAccountingTaxRulePrisma, createControlTransferPolicyPrisma, provisionApprovedSalesContractCustomer } from '../accountingCustomerTreasuryPrisma';

for (const overlapping of [false, true]) test('partial contract advance settles its own invoice once at exit and reconciles to both reports: ' +
  (overlapping ? 'overlapping issue' : 'before issue'), { skip: !url, timeout: 350000 }, async () => {
  const f = await customerFinanceFixture(url!);
  try {
    const db = f.db;
    const { actor, loading, customer, candidates } = await db.$transaction(tx => tripInvoiceFixture(tx, f.common.occurredAt, 12500, { ordered: 10, shipped: 3 }), { timeout: 60000 });
    const party = 'customer:' + customer.id;
    const common = { ...f.common, actor: { ...f.actor, id: actor.id } };
    await recordCustomerWorkspaceTreasury(db, party, { ...common, kind: 'RECEIPT',
      parts: [{ key:'bank', kind:'BANK', amountRials:2000000n, financialAccountId:f.financial.id, ledgerAccountId:f.bank.id }],
      amountRials:2000000n, allocations: [], idempotencyKey:randomUUID() });
    const read = async () => readCustomerWorkspace(db, { id: party,
      openingBasisAt: new Date(), asOf: (await db.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`)[0].at, userId: actor.id });
    const service = createSalesInvoiceService(db, async () => Buffer.from('synthetic pdf'));
    const candidate = await db.accountingDispatchCandidate.findUniqueOrThrow({ where: { id: candidates[0] }, include: { allocationRevision: true } });
    const ctx = { actorId: actor.id, workspace: 'accounting' as const, queueTurnId: candidate.allocationRevision.queueTurnId };
    const issue = () => service.issue(ctx, loading.id, 'first-issue');
    const before = await read();
    const contract = before.contracts[0];
    const command = { ...common, kind:'ALLOCATION' as const, allocations:[], amountRials:0n, idempotencyKey:randomUUID(),
      sourceAllocations:[], designations:[{ contractId:contract.id, version:contract.advance!.version,
        receiptId:before.receipts[0].id, amountRials:2000000n }] };
    await prepareCustomerAllocationIntent(db, party, command);
    // Reproduce the ordering deterministically: the designation starts before issue
    // but is not visible until afterwards. Only its creation timestamp is supplied.
    const startedAt = new Date(Date.now() - 1000);
    const early = overlapping ? await issue() : undefined;
    const overlappingClient = db.$extends({ query: {
      accountingCustomerAdvanceMovement: { async create({ args, query }) {
        if (args.data.kind === 'DESIGNATE') args.data.createdAt = startedAt;
        return query(args);
      } },
    } });
    await recordCustomerWorkspaceTreasury(overlapping ? overlappingClient as unknown as typeof db : db, party, command);
    const { id } = early ?? await issue();
    const held = await read();
    assert.equal(held.receipts[0].reservedRials, overlapping ? 0n : 2000000n);
    if (overlapping) {
      const origin = await db.accountingCustomerAdvanceMovement.findFirstOrThrow({where:{contractId:contract.id,kind:'DESIGNATE'}});
      const invoice = await db.salesDispatchInvoice.findUniqueOrThrow({where:{id}});
      assert.ok(origin.createdAt < invoice.issuedAt, [origin.createdAt.toISOString(),invoice.issuedAt.toISOString()].join(" / "));
    }
    assert.equal(held.receipts[0].allocatedRials, 0n);
    const tripLines=await db.logisticsAllocationRevisionLine.findMany({where:{revisionId:candidate.allocationRevision.id}});
    const waybill = await db.accountingDispatchWaybill.findFirstOrThrow({ where:{ candidateId:candidate.id } });
    const snapshot = { salesInvoiceId:id, waybillId:waybill.id, queueTurnId:ctx.queueTurnId, allocationRevisionId:candidate.allocationRevision.id };
    const exit = await db.guardPhysicalExit.create({ data:{ waybillId:waybill.id, queueTurnId:ctx.queueTurnId, allocationRevisionId:candidate.allocationRevision.id, method:'MANAGER_RECORDED_PAST_EXIT',
      recordedBy:actor.id, occurredAt:new Date(), snapshot, integrityHash:guardPhysicalExitIntegrityHash(snapshot) } });
    const { settleExitWithin } = await import('../salesDispatchInvoice/settlement');
    const line=tripLines[0];
    const { captureContractQuantityVersionAtFinancialApproval }=await import('../shipmentQuantityProjectionStore');
    const finance=await db.accountingFinancialRecord.findFirstOrThrow({where:{contractId:line.sourceContractId}});
    await db.$transaction(tx=>captureContractQuantityVersionAtFinancialApproval(tx,{contractId:line.sourceContractId!,
      financialRecordId:finance.id,approvedAt:finance.financiallyApprovedAt!}));
    for (const [kind,quantity] of [['ALLOCATION_FINALIZED','3'],['PHYSICAL_EXIT','3']] as const) {
      const row={id:randomUUID(),contractId:line.sourceContractId!,contractItemId:line.sourceContractItemId!,
        productRowId:line.productRowId,unit:line.unit,kind,quantity:exactQuantityText(quantity),effectiveAt:exit.occurredAt.toISOString(),
        recordedAt:exit.occurredAt.toISOString(),sourceId:kind==='PHYSICAL_EXIT'?exit.id+':'+line.id:randomUUID(),
        sourceType:kind==='PHYSICAL_EXIT'?exit.method:kind,sourceVersion:1,integrityHash:'',metadata:{}};
      await db.shipmentQuantityEvidence.create({data:{...row,integrityHash:shipmentQuantityEvidenceIntegrityHash(row)}});
    }
    const post = () => db.$transaction(tx=>settleExitWithin(tx,exit.id,id),{timeout:30000});
    await post();
    await post();
    const after = await read();
    assert.equal(after.advanceMovements.filter(m=>m.kind==='CONSUME').length,1);
    assert.equal(after.receipts[0].allocatedRials,2000000n);
    assert.equal(after.receipts[0].freeRials,0n);
    assert.equal(after.receipts[0].reservedRials,0n);
    assert.equal(after.netBalanceRials,1000000n);
    const { readCustomerBalances } = await import('../customerBalances');
    const report = await readCustomerBalances(db,{customerId:party,actorId:actor.id,asOf:new Date()});
    assert.deepEqual(report.issues,[]);
    assert.equal(report.rows.length,2);
    const sale = report.rows.find(row=>row.kind==='invoice')!;
    const balance = report.rows.find(row=>row.kind==='contract')!;
    assert.deepEqual([sale.original,sale.allocated,sale.remaining],['3000000','2000000','1000000']);
    assert.deepEqual([balance.original,balance.invoicedPaid,balance.invoicedOpen,balance.uninvoicedPaid,
      balance.uninvoicedOpen,balance.remaining,balance.totalOpen],
      ['10000000','2000000','1000000','0','7000000','7000000','8000000']);
  } finally { await f.close(); }
});
