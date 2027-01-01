import { assessDispatchTax } from './dispatchTax';
import { Prisma, type PrismaClient } from '@prisma/client';
import { AccountingCustomerTreasuryError, hashCustomerTreasuryEvidence, type CustomerTreasuryActor } from '../accountingCustomerTreasury';
import { AccountingLedgerError, hashAccountingEvidence } from '../accountingLedgerFoundation';
import { postCustomerSaleWithin, provisionApprovedSalesContractCustomer, type CustomerSalePosting } from '../accountingCustomerTreasuryPrisma';
import { requireNewCustomerSaleAfterOpening } from '../accountingCustomerSaleOpeningGuard';
import { requireAllocationReservationWithin } from '../accountingCustomerAllocationFence';
import { guardPhysicalExitIntegrityHash, PhysicalGateExitConflictError } from '../physicalGateExit';
import { releaseContractAdvanceWithin } from '../customerAdvanceRelease';
import { readShipmentQuantityProjection } from '../shipmentQuantityProjectionStore';
import { readPartnerShipmentQuantityProjection } from '../partnerSales/fulfillment/quantityStore';
import { consumeReservations } from './consumeReservations';
import { auditSalesInvoice } from './lifecycle';
import { invoicePortions, reservationState } from './reservations';
import { bytesHash, invoiceSourceHash, SalesInvoiceError } from './source';
import type { IssuedInvoiceSnapshot } from './render';


import { partnerOwner } from '../accountingPartnerWorkspace';
type Tx = Prisma.TransactionClient;
const conflict = (message: string, code = 'DISPATCH_REVIEW'): never => { throw new AccountingCustomerTreasuryError(code, message,409); };
const manager = (actor: CustomerTreasuryActor) => {
  if (actor.profile !== 'ACCOUNTING_MANAGER') throw new AccountingCustomerTreasuryError('ACCOUNTING_MANAGER_REQUIRED','تطبیق خروج به مدیر حسابداری نیاز دارد.',403);
};
async function exitEvidence(tx: Tx, id: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'dispatch-exit:' + id}))`;
  const guard = await tx.guardPhysicalExit.findUnique({ where:{id} });
  const outage = guard ? null : await tx.manualOutageExit.findUnique({where:{id}});
  const exit = guard ?? (outage?.status === 'REGISTERED' ? {...outage, occurredAt:outage.actualOccurredAt} : null);
  if (!exit || !exit.recordedBy || !exit.integrityHash || guardPhysicalExitIntegrityHash(exit.snapshot)!==exit.integrityHash)
    return conflict('شاهد معتبر خروج ثبت نشده است.');
  const revision = await tx.logisticsAllocationRevision.findUniqueOrThrow({ where:{id:exit.allocationRevisionId}, include:{lines:true, loading:true} });
  if (revision.queueTurnId !== exit.queueTurnId) return conflict('نوبت خروج و تخصیص منطبق نیست.');
  return {...exit, revision, recordedBy:exit.recordedBy, integrityHash:exit.integrityHash};
}
type Exit = Awaited<ReturnType<typeof exitEvidence>>;
type Review = { exitId:string; invoiceId:string; actor:CustomerTreasuryActor; reason:string };
const exceptionKey = (sourceId:string) => ({sourceId, sourceType:'DISPATCH_EXIT', sourceVersion:1, code:'DISPATCH_REVIEW'});

export async function dispatchReviews(db:PrismaClient,actor:CustomerTreasuryActor) {
  manager(actor);
  return db.$transaction(async tx=>{
    const pending=await tx.accountingExceptionCase.findMany({where:{status:'OPEN',code:{in:['DISPATCH_REVIEW','DISPATCH_COST_PENDING','DISPATCH_DOCUMENT_PENDING']}},
      orderBy:[{createdAt:'asc'},{id:'asc'}]});
    const rows:Array<{id:string;code:string;message:string;loadingId:string;queueTurnId:string;exitId:string;waybillId:string;
      loadingNumber:string;waybillNumber:string;occurredAt:Date;portionNumber?:string;invoice:{id:string;number:bigint}|null;postingId?:string;amountRials?:string;createdAt:Date}>=[];
    for (const item of pending) {
      const posting=item.code!=='DISPATCH_REVIEW' ? await tx.accountingCommercialCustomerInvoice.findUniqueOrThrow({where:{id:item.sourceId}}) : null;
      const exitId=posting?.controlEvidenceId ?? item.sourceId;
      const exit=await tx.guardPhysicalExit.findUnique({where:{id:exitId},include:{allocationRevision:{include:{loading:true}}}}) ??
        await tx.manualOutageExit.findUniqueOrThrow({where:{id:exitId},include:{allocationRevision:{include:{loading:true}}}});
      const {loadingId,partnerCaseId}=exit.allocationRevision;
      if (partnerCaseId) {
        const partner=await tx.sabalanToPartnerSaleRecord.findUniqueOrThrow({where:{caseId:partnerCaseId}});
        try { await partnerOwner(tx,partner.commercialAccountId,{actorId:actor.id,write:true}); }
        catch (error) {
          if (error instanceof AccountingCustomerTreasuryError && error.status===403) continue;
          throw error;
        }
      }
      const invoice=await tx.salesDispatchInvoice.findFirst({where:{loadingId,queueTurnId:exit.queueTurnId,voidedAt:null},select:{id:true,number:true}});
      const bill=await tx.accountingDispatchWaybill.findUniqueOrThrow({where:{id:exit.waybillId}});
      rows.push({loadingNumber:exit.allocationRevision.loading.loadingNumber,waybillNumber:bill.number.toString(),portionNumber:posting?.number,
        occurredAt:'occurredAt' in exit ? exit.occurredAt : exit.actualOccurredAt,id:item.id,code:item.code,message:item.messagePersian,loadingId,queueTurnId:exit.queueTurnId,
        exitId,waybillId:exit.waybillId,invoice,postingId:posting?.id,amountRials:posting?.grossRials.toFixed(),createdAt:item.createdAt});
    }
    return rows;
  },{isolationLevel:'RepeatableRead',timeout:30000});
}

export async function reconcileDispatchExit(db:PrismaClient, input:Review) {
  manager(input.actor);
  if (!input.invoiceId || !input.exitId || input.reason?.trim().length < 8 || !input.reason?.trim()) return conflict('فاکتور، خروج و دلیل تطبیق لازم است.');
  return db.$transaction(async tx => {
    const exit = await exitEvidence(tx,input.exitId);
    const result = await settle(tx,exit,input.invoiceId,input.reason.trim(),input.actor);
    await tx.accountingExceptionCase.updateMany({where:{...exceptionKey(exit.id),status:'OPEN'}, data:{
      status:'RESOLVED',resolvedAt:new Date(),resolutionEvidence:{...result,actorId:input.actor.id,reason:input.reason.trim()},
    }});
    return result;
  },{isolationLevel:'Serializable',timeout:30000});
}

// Guard supplies the physical witness only. A matching manager-approved rule
// supplies financial authority. A blocked post never erases a true departure.
export async function settleExitWithin(tx:Tx, exitId:string, invoiceId:string|null, groupMovementIds?: Set<string>) {
  const exit = await exitEvidence(tx,exitId);
  await tx.$executeRawUnsafe('SAVEPOINT dispatch_finance');
  try {
    if (!invoiceId) return conflict('برای این خروج فاکتور معتبر پیدا نشد. فاکتور همین نوبت را تطبیق دهید.');
    const reason='شناسایی فروش با شاهد خروج قطعی';
    const result=await settle(tx,exit,invoiceId,reason,undefined,groupMovementIds);
    // Replaying the same verified departure can finish a previously blocked sale.
    // Close only its review, never a cost or document follow-up.
    await tx.accountingExceptionCase.updateMany({
      where:{...exceptionKey(exit.id),status:'OPEN',evidenceHash:exit.integrityHash},
      data:{status:'RESOLVED',resolvedAt:new Date(),resolutionEvidence:{...result,automatic:true,reason}},
    });
    await tx.$executeRawUnsafe('RELEASE SAVEPOINT dispatch_finance');
  } catch (error) {
    if (!(error instanceof AccountingCustomerTreasuryError || error instanceof AccountingLedgerError || error instanceof SalesInvoiceError)) throw error;
    if (groupMovementIds) {
      console.error('Grouped dispatch settlement blocked', { exitId, invoiceId, error });
      if (error instanceof AccountingCustomerTreasuryError && ['DISPATCH_POSTING_SETUP', 'DISPATCH_TAX_SETUP'].includes(error.code)) {
        const subject = error.code === 'DISPATCH_TAX_SETUP' ? 'قاعدهٔ مالیات فروش' : 'دورهٔ مالی و قاعدهٔ ثبت مشتری';
        throw new PhysicalGateExitConflictError(`خروج هیچ‌یک از بارگیری‌ها ثبت نشد. حسابداری باید ${subject} را بررسی کند. پس از رفع مشکل، خروج را دوباره ثبت کنید.`);
      }
      throw new PhysicalGateExitConflictError('خروج خودرو ثبت نشد. حسابداری باید ثبت مالی بارگیری‌ها را بررسی کند. پس از رفع مشکل، خروج را دوباره ثبت کنید.');
    }
    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT dispatch_finance');
    const key = exceptionKey(exitId);
    await tx.accountingExceptionCase.upsert({where:{sourceType_sourceId_sourceVersion_code:key},update:{},
      create:{...key,messagePersian:error.message,assignedProfile:'ACCOUNTING_MANAGER',evidenceHash:exit.integrityHash}});
  }
}

async function settle(tx:Tx,exit:Exit,invoiceId:string,reason:string,reviewer?:CustomerTreasuryActor,groupMovementIds?:Set<string>) {
  const at = exit.occurredAt;
  const {revision} = exit;
  const invoice = await tx.salesDispatchInvoice.findUnique({where:{id:invoiceId}});
  if (!invoice || invoice.voidedAt || invoice.loadingId!==revision.loadingId || invoice.queueTurnId!==exit.queueTurnId)
    return conflict('فاکتور فعال باید متعلق به همین نوبت خروج باشد.');
  const { number, issuedAt, replacesNumber, pdfLayoutVersion, documentStatus, ...snapshot } = invoice.snapshot as unknown as IssuedInvoiceSnapshot;
  const evidence = snapshot.evidence[0];
  if (invoiceSourceHash(snapshot)!==invoice.sourceHash || bytesHash(invoice.pdf)!==invoice.pdfSha256 ||
      snapshot.evidence.length!==1 || evidence.revisionId!==revision.id || evidence.waybillId!==exit.waybillId ||
      evidence.allocationHash!==revision.integrityHash || snapshot.lines.length!==revision.lines.length ||
      revision.lines.some(row=>!snapshot.lines.some(line=>line.key===row.id && row.productRowId===line.productRowId)))
    return conflict('ردیف و شاهد فاکتور خروج نیازمند تطبیق است.');
  const amounts=new Map<string,bigint>();
  const portions = await invoicePortions(tx,snapshot,amounts);
  const partner = revision.partnerCaseId ? await tx.sabalanToPartnerSaleRecord.findUniqueOrThrow({
    where:{caseId:revision.partnerCaseId},include:{case:true},
  }) : null;
  if (partner && reviewer) await partnerOwner(tx,partner.commercialAccountId,{actorId:reviewer.id,write:true});
  if (partner && (partner.case.internalRecordId!==partner.id || partner.case.state!=='COMMITTED' ||
      partner.id!==revision.partnerInternalRecordId || partner.integrityHash!==revision.partnerIntegrityHash || partner.expectedRevision!==revision.partnerCaseRevision)) return conflict('نسخه فروش داخلی همکار منطبق نیست.');
  const customerId = partner?.commercialAccountId ?? revision.loading.customerId;
  if (!customerId || (!partner && await tx.salesContract.count({where:{id:{in:portions.map(p=>p.contractId)},customerId,
      partnerKind:null,partnerCaseId:null,partnerCaseLink:null,customer:{partnerOwnerProfileId:null}}})!==portions.length))
    return conflict('طرف حساب فروش مشخص نیست.');
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'customer-account:' + customerId}))`;
  const posted = await tx.accountingCommercialCustomerInvoice.findMany({where:{referenceInvoiceId:null,
    OR:[{controlEvidenceId:exit.id},{dispatchInvoiceId:invoice.id}]},orderBy:{contractId:'asc'}});
  if (posted.length) {
    // A replacement changes the amount through a linked difference voucher.
    // Recognition remains anchored to the original immutable trip.
    let anchor=invoice;
    while (anchor.id!==posted[0].dispatchInvoiceId && anchor.replacesId) {
      const prior=await tx.salesDispatchInvoice.findUniqueOrThrow({where:{id:anchor.replacesId}});
      if (!prior.voidedAt || prior.loadingId!==invoice.loadingId || prior.queueTurnId!==invoice.queueTurnId ||
          prior.number>=anchor.number) return conflict('زنجیره اصلاح فاکتور معتبر نیست.');
      anchor=prior;
    }
    if (posted.length!==portions.length || posted.some(row=>row.controlEvidenceId!==exit.id || row.dispatchInvoiceId!==anchor.id ||
        row.status!=='POSTED' || !portions.some(p=>p.contractId===row.contractId)) ||
        await tx.accountingLedgerVoucher.count({where:{id:{in:posted.map(row=>row.ledgerVoucherId)},status:'POSTED'}})!==posted.length)
      return conflict('سند قبلی این خروج نیاز به تطبیق دارد.');
    return {kind:'POSTED' as const,invoiceId,postingIds:posted.map(row=>row.id)};
  }
  const [book,...other] = await tx.accountingBook.findMany({where:{isPrimary:true,baseCurrency:'IRR'},take:2});
  if (!book || other.length) return conflict('دفتر اصلی ریالی یکتا نیست.');
  const {legalEntityId}=book;
  const effective = {legalEntityId,effectiveFrom:{lte:at},OR:[{effectiveTo:null},{effectiveTo:{gte:at}}]};
  const [period,...periods] = await tx.accountingPostingPeriod.findMany({where:{fiscalYear:{bookId:book.id},status:'OPEN',
    startsAt:{lte:at},endsAt:{gte:at},isAdjustment:false}});
  const [rule,...others] = await tx.accountingCustomerPostingRule.findMany({where:effective});
  if (!period || periods.length || !rule || others.length) return conflict('دوره باز و قاعده مؤثر و یکتای ثبت مشتری لازم است.', 'DISPATCH_POSTING_SETUP');
  const taxes = await tx.accountingTaxRule.findMany({where:{...effective,invoiceType:'SALE',invoicePattern:{in:['DISPATCH','ORIGINAL']}}});
  const actor = reviewer ?? {id:rule.createdBy,profile:'ACCOUNTANT' as const};
  if (partner) {
    await tx.$queryRaw`SELECT id FROM partner_sale_cases WHERE id = ${partner.caseId} FOR UPDATE`;
    if (await tx.accountingReceivable.findFirst({where:{status:{not:'VOIDED'},invoiceRecord:{
      sourceKind:'PARTNER_INTERNAL_RECORD',sourceId:partner.id}},select:{id:true}}))
      return conflict('دریافتنی قبلی همکار باید پیش از ثبت فروش خروج تطبیق شود.');
  }
  if (!partner) for (const {contractId} of portions) {
    const finance=await tx.accountingFinancialRecord.findFirst({where:{id:{in:evidence.financialRecordIds},contractId,customerId,
      kind:'INVOICE_CANDIDATE',voidedAt:null,financiallyApprovedAt:{lte:at}}});
    if (!finance?.financiallyApprovedAt || !finance.financiallyApprovedBy)
      return conflict('تأیید مالی معتبر پیش از خروج برای قرارداد لازم است.');
    if (await tx.accountingReceivable.findFirst({where:{status:{not:'VOIDED'},invoiceRecord:{contractId}},select:{id:true}}))
      return conflict('دریافتنی قبلی قرارداد را پیش از ثبت فروش خروج تطبیق دهید.');
    if (!await tx.accountingCustomerRelationship.findFirst({where:{sourceType:'SALES_CONTRACT',sourceId:contractId}}))
      await provisionApprovedSalesContractCustomer(tx,{contractId,approvedAt:finance.financiallyApprovedAt,actorId:finance.financiallyApprovedBy});
  }
  let profile = await tx.accountingCustomerProfile.findUnique({where:{legalEntityId_partySourceKind_partySourceId:{
    legalEntityId,partySourceKind:partner?'PARTNER':'CUSTOMER',partySourceId:customerId}}});
  if (!profile && partner) {
    const { ensureCustomerWorkspaceProfile } = await import('../accountingCustomerWorkspace');
    profile=await ensureCustomerWorkspaceProfile(tx,'partner:'+customerId,actor,at);
  }
  if (!profile || profile.activeFrom>at || (profile.activeTo && profile.activeTo<at)) return conflict('حساب مالی فعال مشتری لازم است.');
  await requireAllocationReservationWithin(tx,profile.id);
  if (await tx.accountingLedgerVoucher.findFirst({where:{sourceType:'CONTROL_TRANSFER',sourceId:exit.id,status:{in:['POSTED','REVERSED']}}}))
    return conflict('شاهد خروج قبلاً در دفتر ثبت شده است.');
  const context = {bookId:book.id,periodId:period.id,fiscalYearId:period.fiscalYearId,actor};
  const targets = new Map<string,string>();
  const postingIds:string[]=[];

  for (const {contractId,amountRials} of portions.sort((a,b)=>a.contractId.localeCompare(b.contractId))) {
    const [policy,...more] = await tx.accountingControlTransferPolicy.findMany({where:{
      contractId,effectiveFrom:{lte:at},OR:[{effectiveTo:null},{effectiveTo:{gte:at}}]}});
    if (!reviewer && (more.length || (policy && policy.recognitionPoint!=='GUARD_EXIT')))
      return conflict('سیاست قبلی انتقال کنترل با خروج متفاوت است. پس از بررسی قرارداد، دلیل شناسایی فروش در خروج را ثبت کنید.');
    const relationship = await tx.accountingCustomerRelationship.findFirst({where:{profileId:profile.id,
      sourceType:'SALES_CONTRACT',sourceId:contractId,cancelledAt:null,approvedAt:{lte:at}},orderBy:{sourceVersion:'desc'}});
    if (!relationship && !partner) return conflict('رابطه فروش فعال مشتری لازم است.');
    const contractVersion = partner?.expectedRevision ?? relationship!.sourceVersion;
    const commercialInvoiceNumber = 'TRIP-' + number + '-' + (postingIds.length+1);
    await requireNewCustomerSaleAfterOpening(tx,{profileId:profile.id,customerId,contractId,recognizedAt:at,invoiceNumber:commercialInvoiceNumber});
    if (await tx.accountingCommercialCustomerInvoice.findFirst({where:{contractId,referenceInvoiceId:null,dispatchInvoiceId:null}}))
      return conflict('فروش پیشین قرارداد باید تطبیق شود.');
    const commercial = snapshot.lines.flatMap(line=>{
      const row = revision.lines.find(row=>row.id===line.key)!;
      if ((partner?.id ?? row.sourceContractId)!==contractId) return [];
      return [{id:line.key,productRowId:row.productRowId,quantity:row.quantity.toFixed(),description:'فروش خروج',
        netRials:amounts.get(line.key)!,taxRials:0n,costRials:0n,taxRule:null}];
    });
    const assessment=assessDispatchTax(commercial.map(row=>row.netRials),taxes);
    const lines=commercial.map((row,index)=>assessment ? {...row,...assessment[index]} : row);
    if (amountRials<=0n || lines.reduce((s,l)=>s+l.netRials+l.taxRials,0n)!==amountRials)
      return conflict('جمع ردیف‌های فروش با سهم قرارداد سازگار نیست.');
    const witness = {id:exit.id,version:1,type:'GUARD_EXIT',occurredAt:at,contractId,contractVersion,
      productRows:lines.map(row=>({id:row.productRowId,quantity:row.quantity}))};
    const command:CustomerSalePosting={...context,contractId,contractVersion,partySourceId:customerId,partyDisplayName:profile.displayName,
      commercialInvoiceNumber,transferredAt:at,dueAt:at,lines,evidence:{...witness,hash:hashCustomerTreasuryEvidence(witness)},
      policy:{id:'ADR-0159',version:1,recognitionPoint:'GUARD_EXIT',reviewedPolicies:policy?[policy,...more]:[]},
      accounts:{receivable:rule.receivableAccountId,revenue:rule.revenueAccountId,outputTax:rule.outputTaxAccountId,
        inventory:rule.inventoryAccountId,cost:rule.costAccountId},correlationId:exit.id,idempotencyKey:'dispatch:' +hashAccountingEvidence([exit.id,contractId])};
    const result=await postCustomerSaleWithin(tx,command,profile,rule,command.evidence,hashCustomerTreasuryEvidence(command),
      {invoiceId,exitHash:exit.integrityHash,recordedBy:exit.recordedBy,reason,ruleId:rule.id,...(!assessment && {taxDeferred:true})});
    targets.set(contractId,result.openItem.id);
    postingIds.push(result.invoice.id);
  }
  if (invoice.issuedAt <= at) {
    const state = await reservationState(tx, invoiceId, snapshot, invoice.sourceHash, portions);
    const supplement = await state.supplementAtExit(actor.id, invoice.issuedAt, at, !reviewer && !invoice.replacesId, groupMovementIds);
    if (supplement) await auditSalesInvoice(tx, invoiceId, 'RESERVATION', supplement, actor.id);
  }
  await consumeReservations(tx,{...context,profileId:profile.id,exitId:exit.id,invoiceId,rule,targets,documentDate:at,groupMovementIds});
  for (const contractId of targets.keys()) {
    const projection=partner ? await readPartnerShipmentQuantityProjection(tx,partner.caseId) : await readShipmentQuantityProjection(tx,{contractId});
    if (projection.rows.length && projection.rows.every(row=>row.health==='CURRENT' && row.quantities &&
        new Prisma.Decimal(row.quantities.contracted).eq(row.quantities.physicallyDispatched) &&
        new Prisma.Decimal(row.quantities.finalizedReserved).isZero()))
      await releaseContractAdvanceWithin(tx,{contractId,actorId:actor.id,kind:'CLOSURE'});
  }
  return {kind:'POSTED' as const,invoiceId,postingIds};
}
