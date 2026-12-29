import { Prisma, type PrismaClient } from '@prisma/client';
import { assessDispatchTax } from './dispatchTax';
import { randomUUID } from 'node:crypto';
import { AccountingCustomerTreasuryError, hashCustomerTreasuryEvidence, type CustomerSaleRecognitionCommand, type CustomerTreasuryActor } from '../accountingCustomerTreasury';
import { issueCustomerTaxWithin, type CommercialSaleLine } from '../accountingCustomerTreasuryPrisma';
import { createAccountingLedgerApplication, hashAccountingEvidence, IRR_ROUNDING_RULE_V1 } from '../accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository } from '../accountingLedgerPrismaRepository';

import { partnerOwner } from '../accountingPartnerWorkspace';
type Line = CustomerSaleRecognitionCommand['lines'][number];
type Source = {dispatch:{ruleId:string;invoiceId:string;taxDeferred?:boolean};assessedLines:CommercialSaleLine[]};
type Result = { costRials:string; taxInvoiceId:string|null; voucherId:string|null; actorId:string };
function unavailable(): never {
  throw new AccountingCustomerTreasuryError('DISPATCH_COST_REQUIRED','برای همه ردیف‌های همین خروج، آخرین شاهد معتبر بهای انبار و دوره باز لازم است.',409);
}

// Valuation can only be published after shipment evidence commits. Never invent
// a zero cost in a tax line or expose a pending line as a return candidate.
export async function completeDispatchCost(db: PrismaClient, input:{invoiceId:string;actor:CustomerTreasuryActor; reconcileDocument?:boolean}) {
  const { actor,invoiceId } = input;
  if (actor.profile!=='ACCOUNTING_MANAGER') throw new AccountingCustomerTreasuryError('ACCOUNTING_MANAGER_REQUIRED','تکمیل بهای خروج به مدیر حسابداری نیاز دارد.',403);
  return db.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'dispatch-cost:'+invoiceId}))`;
    const invoice=await tx.accountingCommercialCustomerInvoice.findUnique({where:{id:invoiceId},include:{profile:true}});
    if (!invoice?.dispatchInvoiceId || invoice.status!=='POSTED') return unavailable();
    if (invoice.profile.partySourceKind==='PARTNER') await partnerOwner(tx,invoice.profile.partySourceId,{actorId:actor.id,write:true});
    const pending=await tx.accountingExceptionCase.findFirst({where:{code:'DISPATCH_COST_PENDING',sourceType:'COMMERCIAL_INVOICE',sourceId:invoiceId}});
    if (!pending || pending.evidenceHash!==invoice.commandHash) return unavailable();
    const sale=await tx.accountingLedgerVoucher.findUniqueOrThrow({where:{id:invoice.ledgerVoucherId},include:{period:true}});
    if (sale.status!=='POSTED' || sale.sourceType!=='CONTROL_TRANSFER' || sale.sourceHash!==hashAccountingEvidence(sale.sourcePayload)) return unavailable();
    // Cost completion and later reconciliation are independent, immutable steps.
    const previous=pending.status==='RESOLVED' ? pending.resolutionEvidence as Result & {costEvidenceIds?:string[]} : null;
    if (previous && !input.reconcileDocument) return previous;
    const review=input.reconcileDocument ? await tx.accountingExceptionCase.findFirst({
      where:{sourceType:'COMMERCIAL_INVOICE',sourceId:invoiceId,code:'DISPATCH_DOCUMENT_PENDING'}}) : null;
    if (input.reconcileDocument && (!previous || !review || review.evidenceHash!==invoice.commandHash)) return unavailable();
    if (review?.status==='RESOLVED') return review.resolutionEvidence as Result;
    const {dispatch,assessedLines}=sale.sourcePayload as unknown as Source;
    if (dispatch.invoiceId!==invoice.dispatchInvoiceId || !assessedLines.length || sale.period.status!=='OPEN') return unavailable();
    const rule=await tx.accountingCustomerPostingRule.findUniqueOrThrow({where:{id:dispatch.ruleId}});
    if (rule.legalEntityId!==invoice.profile.legalEntityId) return unavailable();
    const deferred=dispatch.taxDeferred===true;
    if (!invoice.taxInvoiceId || (review && !deferred) ||
        assessedLines.some(line=>deferred ? line.taxRule!==null || BigInt(line.taxRials)!==0n : !line.taxRule)) return unavailable();
    // Never manufacture an exemption or alter the booked sale during reconciliation.
    if (review) {
      const rules=await tx.accountingTaxRule.findMany({where:{legalEntityId:rule.legalEntityId,
        effectiveFrom:{lte:invoice.issuedAt},OR:[{effectiveTo:null},{effectiveTo:{gte:invoice.issuedAt}}],
        invoiceType:'SALE',invoicePattern:{in:['DISPATCH','ORIGINAL']}}});
      const matched=assessDispatchTax(assessedLines.map(l=>BigInt(l.netRials)),rules);
      if (!matched || matched.some(l=>l.taxRials!==0n) || await tx.accountingLedgerVoucher.count({
        where:{sourceType:'DISPATCH_CORRECTION',sourceId:invoice.id}}))
        throw new AccountingCustomerTreasuryError('DISPATCH_DOCUMENT_MISMATCH','مرجع مؤثر با سند قطعی فروش تطبیق ندارد. مبلغ سند تغییر نکرد.',409);
      assessedLines.forEach((l,i)=>Object.assign(l,matched[i]));
    }
    const lines:Line[]=[];
    const costEvidenceIds:string[]=[];
    let total=0n;
    for (const line of assessedLines) {
      const witnesses=await tx.shipmentQuantityEvidence.findMany({where:{sourceId:invoice.controlEvidenceId+':'+line.id,
        kind:{in:['PHYSICAL_EXIT','MANUAL_OUTAGE_EXIT']},productRowId:line.productRowId,effectiveAt:invoice.issuedAt}});
      if (witnesses.length!==1) return unavailable();
      const shipment=witnesses[0];
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'inventory-valuation:'+shipment.id}))`;
      const latest=await tx.inventoryValuationEvidence.findFirst({where:{shipmentQuantityEvidenceId:shipment.id},orderBy:{valuationVersion:'desc'}});
      if (!latest || latest.valuationMethod!=='SPECIFIC_IDENTIFICATION' || latest.contractId!==invoice.contractId ||
          latest.productRowId!==line.productRowId || !latest.quantity.equals(line.quantity) || !shipment.quantity.eq(line.quantity)) return unavailable();
      const cost=await tx.accountingInventoryCostEvidence.findUnique({where:{sourceType_sourceId_sourceVersion:{
        sourceType:'INVENTORY_VALUATION_EVIDENCE',sourceId:latest.id,sourceVersion:latest.valuationVersion}}});
      if (!cost || cost.legalEntityId!==rule.legalEntityId || cost.contractId!==invoice.contractId || cost.productRowId!==line.productRowId ||
          !cost.quantity.eq(line.quantity) || !cost.costRials.eq(latest.totalCostRials) || cost.effectiveAt.getTime()!==invoice.issuedAt.getTime() ||
          cost.evidenceHash!==hashCustomerTreasuryEvidence({legalEntityId:cost.legalEntityId,sourceType:cost.sourceType,
            sourceId:cost.sourceId,sourceVersion:cost.sourceVersion,contractId:cost.contractId,productRowId:cost.productRowId,
            quantity:cost.quantity.toFixed(3),costRials:BigInt(cost.costRials.toFixed()),effectiveAt:cost.effectiveAt,payload:cost.payload})) return unavailable();
      costEvidenceIds.push(cost.id);
      total+=BigInt(cost.costRials.toFixed());
      if (line.taxRule) lines.push({...line,taxRule:line.taxRule,netRials:BigInt(line.netRials),taxRials:BigInt(line.taxRials),costEvidenceId:cost.id,costRials:BigInt(cost.costRials.toFixed())});
    }
    const payload={invoiceId,originalVoucherId:sale.id,costEvidenceIds};
    const source={type:'DISPATCH_COST',id:invoiceId,version:1,payload,hash:hashAccountingEvidence(payload)};
    let voucherId:string|null=null;
    if (previous) {
      if (previous.costRials!==String(total) || JSON.stringify(previous.costEvidenceIds)!==JSON.stringify(costEvidenceIds)) return unavailable();
      voucherId=previous.voucherId;
    } else if (total>0n) {
      const app=createAccountingLedgerApplication(createAccountingLedgerPrismaRepository(tx,true),{now:()=>new Date(),nextReference:()=> 'ACC-'+randomUUID()});
      const line=(accountId:string,debit:boolean)=>({accountId,debitRials:debit?total:0n,creditRials:debit?0n:total,dimensions:[],
        description:'بهای موجودی فروش خروج',originalAmount:total.toString(),originalCurrency:'IRR',rawAmountBeforeRounding:total.toString(),
        roundingRuleVersion:IRR_ROUNDING_RULE_V1,evidence:source});
      const draft=await app.createManualDraft({bookId:sale.bookId,periodId:sale.periodId,fiscalYearId:sale.fiscalYearId,actor,source,
        documentDate:invoice.issuedAt,occurredAt:invoice.issuedAt,idempotencyKey:'dispatch-cost:'+invoiceId,correlationId:sale.correlationId,
        description:'بهای موجودی فروش خروج',lines:[line(rule.costAccountId,true),line(rule.inventoryAccountId,false)]});
      voucherId=(await app.postVoucher({voucherId:draft.id,actor,reason:'تکمیل بهای موجودی با شناسایی ویژه'})).id;
    }
    if (!deferred || review) await issueCustomerTaxWithin(tx,{taxInvoiceId:invoice.taxInvoiceId,invoiceId,legalEntityId:rule.legalEntityId,voucherId:sale.id,
      recognizedAt:invoice.issuedAt,netRials:BigInt(invoice.netRials.toFixed()),taxRials:BigInt(invoice.taxRials.toFixed()),lines});
    if (deferred && !review) await tx.accountingExceptionCase.create({data:{
      sourceType:'COMMERCIAL_INVOICE',sourceId:invoice.id,sourceVersion:1,code:'DISPATCH_DOCUMENT_PENDING',
      assignedProfile:'ACCOUNTING_MANAGER',evidenceHash:pending.evidenceHash,
      messagePersian:'بها ثبت شد. مرجع صورتحساب اصلی برای مرجوعی مستند هنوز تکمیل نشده است.'}});
    const result={voucherId,costRials:total.toString(),taxInvoiceId:deferred && !review ? null : invoice.taxInvoiceId,
      actorId:actor.id,...(deferred && {costEvidenceIds})};
    await tx.accountingExceptionCase.update({where:{id:review?.id ?? pending.id,status:'OPEN'},data:{status:'RESOLVED',resolvedAt:new Date(),resolutionEvidence:result}});
    return result;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:30000});
}
