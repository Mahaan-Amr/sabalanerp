import { hasActiveReturn, keepManualAmount, parseManualCorrection, planManualCorrection, type ManualCorrection } from './manualCorrection';
import type { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createAccountingLedgerApplication, hashAccountingEvidence, IRR_ROUNDING_RULE_V1, AccountingLedgerError } from '../accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository } from '../accountingLedgerPrismaRepository';
import { AccountingCustomerTreasuryError, type CustomerSaleRecognitionCommand } from '../accountingCustomerTreasury';
import { requireAllocationReservationWithin } from '../accountingCustomerAllocationFence';
import { getEffectiveUserAccess } from '../effectiveAccessService';
import { resolveNarrowFeatureAccess } from '../narrowFeatureAccess';
import { partnerOwner } from '../accountingPartnerWorkspace';
import { auditSalesInvoice } from './lifecycle';
import { invoicePortions } from './reservations';
import { restoreConsumption } from './restoreConsumption';
import { bytesHash, invoiceSourceHash, sourceHash, SalesInvoiceError, type InvoiceSource } from './source';
import type { IssuedInvoiceSnapshot } from './render';

type Tx = Prisma.TransactionClient;
type Evidence = {dispatch:{invoiceId:string;ruleId:string;taxDeferred?:boolean};assessedLines:CustomerSaleRecognitionCommand['lines']};
type Correction = {actorId:string;source:InvoiceSource;correctionId:string;reason:string};
const invalid = ():never => {throw new SalesInvoiceError('شواهد فروش و تسویه این سفر برای اصلاح مالی نیاز به تطبیق دارد.');};

export async function manager(tx:Tx,userId:string) {
  const user=await tx.user.findUniqueOrThrow({where:{id:userId},include:{partnerProfile:true}});
  const denied=new SalesInvoiceError('اصلاح مالی فاکتور خروج به اختیار مدیر حسابداری و دسترسی خزانه و ثبت مشتری نیاز دارد.',403);
  if (!user.isActive || user.partnerProfile) throw denied;
  const access=await getEffectiveUserAccess(tx,{userId,userRole:user.role});
  if (!access.workspaces.some(w=>w.workspace==='accounting' && w.permission==='admin')) throw denied;
  for (const feature of ['accounting_treasury_manage','accounting_customer_posting_manage']) {
    if (!(await resolveNarrowFeatureAccess(tx,{userId,role:user.role,workspace:'accounting',feature,requiredPermission:'edit'})).allowed) throw denied;
  }
  return {id:userId,profile:'ACCOUNTING_MANAGER' as const};
}

export async function correctPostedTrip(tx:Tx,input:Correction) {
  try { await postDifference(tx,input); }
  catch (error) {
    if (error instanceof AccountingLedgerError || error instanceof AccountingCustomerTreasuryError)
      throw new SalesInvoiceError(error.message,error.status);
    throw error;
  }
}

export async function correctCommercialInvoice(db:PrismaClient,invoiceId:string,actorId:string,body:Record<string,unknown>) {
  const request=parseManualCorrection(body);
  try {
    return await db.$transaction(async tx=>{
      const actor=await manager(tx,actorId);
      const invoice=await tx.accountingCommercialCustomerInvoice.findUnique({where:{id:invoiceId},include:{dispatchInvoice:true}});
      if (!invoice?.dispatchInvoice || invoice.referenceInvoiceId) return invalid();
      const {number,issuedAt,replacesNumber,pdfLayoutVersion,documentStatus,...source}=
        invoice.dispatchInvoice.snapshot as unknown as IssuedInvoiceSnapshot;
      const result=await postDifference(tx,{actorId,source,reason:request.reason,correctionId:randomUUID()},{invoiceId,request,actor});
      return result ?? invalid();
    },{isolationLevel:'Serializable',timeout:30000});
  } catch (error) {
    if ((error as {code?:string})?.code==='P2002')
      throw new AccountingCustomerTreasuryError('DISPATCH_CORRECTION_STALE','سند هم‌زمان تغییر کرد. اطلاعات فاکتور را به‌روز کنید.');
    if (error instanceof SalesInvoiceError)
      throw new AccountingCustomerTreasuryError('DISPATCH_CORRECTION_REJECTED',error.message,error.status);
    throw error;
  }
}

async function postDifference(tx:Tx,{actorId,source,correctionId,reason}:Correction,
  manual?:{invoiceId:string;request:ManualCorrection;actor:Awaited<ReturnType<typeof manager>>}) {
  const evidence=source.evidence[0];
  if (!evidence || source.evidence.length!==1) return invalid();
  const exit=await tx.guardPhysicalExit.findUnique({where:{waybillId:evidence.waybillId}}) ??
    await tx.manualOutageExit.findFirst({where:{waybillId:evidence.waybillId,status:'REGISTERED'}});
  if (!exit) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'dispatch-exit:'+exit.id}))`;
  const posted=await tx.accountingCommercialCustomerInvoice.findMany({where:{controlEvidenceId:exit.id,referenceInvoiceId:null},
    include:{profile:true,openItems:true,dispatchInvoice:true},orderBy:{contractId:'asc'}});
  if (!posted.length) return;
  const amounts=new Map<string,bigint>();
  const portions=await invoicePortions(tx,source,amounts);
  if (portions.length!==posted.length || exit.allocationRevisionId!==evidence.revisionId) return invalid();
  for (const invoice of posted) {
    if (manual && manual.invoiceId!==invoice.id) continue;
    const {profile,contractId,dispatchInvoice:original}=invoice;
    if (!original || original.loadingId!==source.loadingId || original.queueTurnId!==exit.queueTurnId ||
        invoice.status!=='POSTED' || !portions.some(p=>p.contractId===contractId) || invoice.openItems.length!==1 ||
        invoice.openItems[0].kind!=='RECEIVABLE') return invalid();
    const {number,issuedAt,replacesNumber,pdfLayoutVersion,documentStatus,...basis}=original.snapshot as unknown as IssuedInvoiceSnapshot;
    if (bytesHash(original.pdf)!==original.pdfSha256 || invoiceSourceHash(basis)!==original.sourceHash ||
        basis.evidence[0].allocationHash!==evidence.allocationHash || basis.evidence[0].waybillId!==evidence.waybillId ||
        sourceHash(basis.evidence[0].pricing)!==sourceHash(evidence.pricing) ||
        basis.currency!==source.currency || basis.lines.length!==source.lines.length ||
        basis.lines.some(l=>!source.lines.some(v=>v.key===l.key && v.productRowId===l.productRowId))) return invalid();
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'customer-account:'+profile.partySourceId}))`;
    const sale=await tx.accountingLedgerVoucher.findUniqueOrThrow({where:{id:invoice.ledgerVoucherId},include:{period:true}});
    if (sale.status!=='POSTED' || sale.sourceType!=='CONTROL_TRANSFER' || sale.sourceHash!==hashAccountingEvidence(sale.sourcePayload)) return invalid();
    const {dispatch,assessedLines}=sale.sourcePayload as unknown as Evidence;
    if (dispatch.invoiceId!==original.id || !assessedLines.length) return invalid();
    const rule=await tx.accountingCustomerPostingRule.findUniqueOrThrow({where:{id:dispatch.ruleId}});
    if (rule.legalEntityId!==profile.legalEntityId) return invalid();
    const prior=await tx.accountingLedgerVoucher.findMany({where:{sourceType:'DISPATCH_CORRECTION',sourceId:invoice.id},
      orderBy:{sourceVersion:'asc'}});
    if (prior.some((row,i)=>row.status!=='POSTED' || row.sourceVersion!==i+1 || row.sourceHash!==hashAccountingEvidence(row.sourcePayload))) return invalid();
    const last=prior.at(-1)?.sourcePayload as {netRials:string;taxRials:string;sourceHash:string;manual?:unknown}|undefined;
    // Reissuing the same economic evidence must not undo the accountant's adjustment.
    const pricingHash=manual ? last?.sourceHash ?? original.sourceHash : invoiceSourceHash(source);
    const deferred=dispatch.taxDeferred===true;
    if (assessedLines.some(line=>!amounts.has(line.id) || (line.taxRule===null)!==deferred)) return invalid();
    const hasReturn=async ()=>{
      const returns=await tx.accountingCommercialCustomerInvoice.findMany({
        where:{referenceInvoiceId:invoice.id},select:{id:true,status:true}});
      if (!returns.length) return false;
      const withdrawn=await tx.projectReturnCreditReversal.findMany({
        where:{creditInvoiceId:{in:returns.map(row=>row.id)}},select:{creditInvoiceId:true}});
      return hasActiveReturn(returns,withdrawn);
    };
    let net=0n,tax=0n;
    if (manual) {
      if (profile.partySourceKind==='PARTNER') await partnerOwner(tx,profile.partySourceId,{actorId,write:true});
      const rate=deferred ? null : assessedLines[0].taxRule.exempt ? 0 : assessedLines[0].taxRule.rateBasisPoints;
      if (!deferred && assessedLines.some(line=>(line.taxRule.exempt ? 0 : line.taxRule.rateBasisPoints)!==rate)) return invalid();
      const plan=planManualCorrection(manual.request,{id:sale.id,rateBasisPoints:rate,open:sale.period.status==='OPEN',
        hasReturn:await hasReturn()},prior);
      if (plan.replayed) return plan;
      ({net,tax}=plan);
    } else for (const line of assessedLines) {
      const value=amounts.get(line.id);
      if (value===undefined) return invalid();
      if (deferred) {
        net+=value;
        continue;
      }
      const taxRule=await tx.accountingTaxRule.findUniqueOrThrow({where:{legalEntityId_code_version:{
        legalEntityId:rule.legalEntityId,code:line.taxRule.id,version:line.taxRule.version}}});
      const rate=BigInt(line.taxRule.exempt?0:line.taxRule.rateBasisPoints);
      const inclusive=taxRule.allocationRule==='INCLUSIVE';
      const taxable=inclusive ? (value*10000n+(10000n+rate)/2n)/(10000n+rate) : value;
      net+=taxable;
      tax+=inclusive ? value-taxable : (taxable*rate+5000n)/10000n;
    }
    if (!manual && keepManualAmount({netRials:invoice.netRials.toFixed(),taxRials:invoice.taxRials.toFixed()},prior,net,tax)) continue;
    const netDelta=net-BigInt(last?.netRials ?? invoice.netRials.toFixed());
    const taxDelta=tax-BigInt(last?.taxRials ?? invoice.taxRials.toFixed());
    const delta=netDelta+taxDelta;
    if ((!netDelta && !taxDelta) || (manual && !delta)) {
      if (manual) throw new SalesInvoiceError('مبلغ جدید با مبلغ جاری فاکتور تفاوت ندارد.');
      continue;
    }
    const actor=manual?.actor ?? await manager(tx,actorId);
    if (!manual && profile.partySourceKind==='PARTNER') await partnerOwner(tx,profile.partySourceId,{actorId,write:true});
    await requireAllocationReservationWithin(tx,profile.id);
    if (!manual && (sale.period.status!=='OPEN' || await hasReturn()))
      throw new SalesInvoiceError('ابتدا دوره مالی یا برگشت فروش وابسته به فاکتور را تعیین تکلیف کنید.');
    const documentDate=new Date();
    const description='اصلاح فاکتور خروج '+invoice.number+' · '+reason;
    const payload={correctionId,...(deferred && {taxDeferred:true}),
      ...(manual && {manual:{...manual.request,totalRials:manual.request.totalRials.toString()}}),
      originalVoucherId:sale.id,dispatchInvoiceId:original.id,exitId:exit.id,contractId,
      priorVoucherId:prior.at(-1)?.id ?? sale.id,invoiceId:invoice.id,netRials:net.toString(),taxRials:tax.toString(),
      sourceHash:pricingHash,reason,actorId};
    const witness={type:'DISPATCH_CORRECTION',id:invoice.id,version:prior.length+1,payload,hash:hashAccountingEvidence(payload)};
    const taxAccount=taxDelta && await tx.accountingLedgerAccount.findUniqueOrThrow({where:{id:rule.outputTaxAccountId}});
    const line=(accountId:string,value:bigint,party=false)=>{
      const absolute=(value<0n?-value:value).toString();
      return value ? [{accountId,debitRials:value>0n?value:0n,creditRials:value<0n?-value:0n,
        ...(party && {partyId:profile.accountingPartyId}),description,dimensions:[],originalAmount:absolute,
        originalCurrency:'IRR',rawAmountBeforeRounding:absolute,roundingRuleVersion:IRR_ROUNDING_RULE_V1,evidence:witness}] : [];
    };
    const app=createAccountingLedgerApplication(createAccountingLedgerPrismaRepository(tx,true),{now:()=>documentDate,nextReference:()=> 'ACC-'+randomUUID()});
    const context={bookId:sale.bookId,periodId:sale.periodId,fiscalYearId:sale.fiscalYearId,actor,documentDate};
    const draft=await app.createManualDraft({...context,source:witness,occurredAt:documentDate,description,
      idempotencyKey:'dispatch-correction:'+witness.hash,correlationId:correctionId,lines:[
        ...line(rule.receivableAccountId,delta,true),...line(rule.revenueAccountId,-netDelta),
        ...line(rule.outputTaxAccountId,-taxDelta,!!taxAccount && taxAccount.partyRequirement==='REQUIRED')]});
    const voucher=await app.postVoucher({voucherId:draft.id,actor,reason:description});
    let reversed:string[]=[];
    if (delta) {
      const item=await tx.accountingCustomerOpenItem.create({data:{profileId:profile.id,contractId,ledgerVoucherId:voucher.id,
        sourceKind:witness.type,description,kind:delta>0n?'RECEIVABLE':'CREDIT',originalRials:(delta<0n?-delta:delta).toString(),
        postedAt:voucher.postedAt!,dueAt:documentDate}});
      if (delta<0n) {
        const increases=await tx.accountingCustomerOpenItem.findMany({where:{profileId:profile.id,kind:'RECEIVABLE',contractId,
          sourceKind:witness.type,ledgerVoucherId:{in:prior.map(row=>row.id)}}});
        reversed=await restoreConsumption(tx,{...context,rule,profileId:profile.id,invoiceId:original.id,exitId:exit.id},
          {contractId,correctionId,creditItemId:item.id,debtIds:[invoice.openItems[0].id,...increases.map(row=>row.id)],reduction:-delta,reason:description});
      }
    }
    await auditSalesInvoice(tx,original.id,'FINANCIAL_CORRECTION',{...payload,reversed,voucherId:voucher.id},actorId);
    if (manual) return {voucherId:voucher.id,replayed:false};
  }
}
