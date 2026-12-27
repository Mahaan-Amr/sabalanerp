import { activeReturnDiscounts, discountReturnBlock } from '../projectReturnDiscount';
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createAccountingLedgerApplication, hashAccountingEvidence, IRR_ROUNDING_RULE_V1 } from '../accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository } from '../accountingLedgerPrismaRepository';
import { AccountingCustomerTreasuryError } from '../accountingCustomerTreasury';
import { requireAllocationReservationWithin } from '../accountingCustomerAllocationFence';
import { partnerOwner } from '../accountingPartnerWorkspace';
import { auditSalesInvoice } from './lifecycle';
import { customerCompoundCommandWithin } from '../accountingCustomerCommand';
import { manager } from './financialCorrection';
import { SalesInvoiceError } from './source';

const discount='SETTLEMENT_DISCOUNT';
const reversal='SETTLEMENT_DISCOUNT_REVERSAL';
function reject(message='مانده یا سند فاکتور تغییر کرده است. حساب را به‌روز کنید.'):never {
  throw new AccountingCustomerTreasuryError('SETTLEMENT_DISCOUNT_CONFLICT',message,409);
}

export async function settleDiscount(db:PrismaClient,invoiceId:string,actorId:string,body:Record<string,unknown>) {
  const {commandId,amountRials,expectedRemainingRials,reverseId=null}=body;
  const reason=typeof body.reason==='string' ? body.reason.trim() : '';
  if (typeof commandId!=='string' || !/^[a-f0-9-]{36}$/i.test(commandId) ||
      typeof amountRials!=='string' || !/^[1-9]\d{0,23}$/.test(amountRials) ||
      typeof expectedRemainingRials!=='string' || !/^\d{1,24}$/.test(expectedRemainingRials) ||
      (reverseId!==null && (typeof reverseId!=='string' || !reverseId)) ||
      reason.length<8 || reason.length>500) reject('مبلغ و دلیل تخفیف را بررسی کنید.');
  const idempotencyKey='settlement-discount:'+commandId;
  const request={invoiceId,actorId,reason,amountRials,reverseId,expectedRemainingRials,commandId};
  const amount=BigInt(amountRials);
  try {
    return await db.$transaction(async tx=>{
      const actor=await manager(tx,actorId);
      const invoice=await tx.accountingCommercialCustomerInvoice.findUnique({where:{id:invoiceId},include:{profile:true,dispatchInvoice:true}});
      if (!invoice?.dispatchInvoice || invoice.referenceInvoiceId || invoice.status!=='POSTED' || !invoice.ledgerVoucherId) reject();
      const {profile,contractId}=invoice;
      if (profile.partySourceKind==='PARTNER') await partnerOwner(tx,profile.partySourceId,{actorId,write:true});
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'customer-account:'+profile.partySourceId}))`;
      const existing=await tx.accountingLedgerVoucher.findFirst({where:{idempotencyKey}});
      if (existing) {
        const saved=existing.sourcePayload as {request?:unknown};
        if (existing.status!=='POSTED' || !saved.request || hashAccountingEvidence(saved.request)!==hashAccountingEvidence(request)) reject();
        return {voucherId:existing.id,replayed:true};
      }
      await requireAllocationReservationWithin(tx,profile.id);
      const sale=await tx.accountingLedgerVoucher.findUniqueOrThrow({where:{id:invoice.ledgerVoucherId}});
      const {dispatch}=sale.sourcePayload as {dispatch:{invoiceId:string;ruleId:string}};
      if (sale.status!=='POSTED' || sale.sourceType!=='CONTROL_TRANSFER' || dispatch?.invoiceId!==invoice.dispatchInvoice.id ||
          sale.sourceHash!==hashAccountingEvidence(sale.sourcePayload)) reject();
      const rule=await tx.accountingCustomerPostingRule.findUniqueOrThrow({where:{id:dispatch.ruleId}});
      if (rule.legalEntityId!==profile.legalEntityId) reject();
      const documentDate=new Date();
      const periods=await tx.accountingPostingPeriod.findMany({where:{fiscalYear:{bookId:sale.bookId},status:'OPEN',
        isAdjustment:false,startsAt:{lte:documentDate},endsAt:{gte:documentDate}}});
      if (periods.length!==1) reject('دوره باز برای ثبت تخفیف پیدا نشد.');
      const account=await tx.accountingLedgerAccount.findFirst({where:{bookId:sale.bookId,code:'411002',level:'MOIN',
        statementRole:'REVENUE',normalSide:'DEBIT',contraAccountId:rule.revenueAccountId,retiredAt:null}});
      if (!account) reject('معین تخفیفات تسویه فروش برای این دفتر تنظیم نشده است.');
      const history=await tx.accountingLedgerVoucher.findMany({where:{sourceId:invoiceId,bookId:sale.bookId,
        sourceType:{in:[discount,reversal,'DISPATCH_CORRECTION']},status:'POSTED'}});
      const debts=await tx.accountingCustomerOpenItem.findMany({where:{profileId:profile.id,kind:'RECEIVABLE',contractId,
        OR:[{invoiceId},{sourceKind:'DISPATCH_CORRECTION',ledgerVoucherId:{in:history.map(h=>h.id)}}]},
        include:{allocationLines:{where:{allocation:{reversesId:null,reversedById:null}}}},orderBy:[{postedAt:'asc'},{id:'asc'}]});
      let left=amount,remaining=0n;
      const lines=debts.flatMap(debt=>{
        const open=BigInt(debt.originalRials.toFixed())-debt.allocationLines.reduce((sum,l)=>sum+BigInt(l.amountRials.toFixed()),0n);
        if (open<0n) reject();
        remaining+=open;
        const use=open<left?open:left;
        left-=use;
        return use ? [{openItemId:debt.id,amountRials:String(use)}] : [];
      });
      if (String(remaining)!==expectedRemainingRials || (!reverseId && left)) reject();
      const original=reverseId ? await tx.accountingSettlementAllocation.findUnique({where:{ledgerVoucherId:reverseId},
        include:{creditSource:true,lines:true}}) : null;
      if (reverseId && (!history.some(h=>h.id===reverseId && h.sourceType===discount) ||
          !original?.creditSource || original.reversedById || original.reversesId || original.creditSource.sourceKind!==discount ||
          original.creditSource.profileId!==profile.id || original.creditSource.originalRials.toFixed()!==amountRials)) reject();
      if (reverseId && (await activeReturnDiscounts(tx,[invoiceId])).some(row=>row.voucherIds.includes(reverseId))) {
        reject(discountReturnBlock);
      }
      const type=reverseId?reversal:discount;
      const description=(reverseId?'برگشت تخفیف تسویه':'تخفیف تسویه')+' فاکتور '+invoice.dispatchInvoice.number+' · '+reason;
      const payload={request,contractId,originalVoucherId:sale.id,discountAccountId:account.id};
      const source={type,id:invoiceId,version:history.filter(h=>h.sourceType===type).length+1,payload,hash:hashAccountingEvidence(payload)};
      const line=(accountId:string,debit:boolean,party=false)=>({accountId,debitRials:debit?amount:0n,creditRials:debit?0n:amount,
        ...(party && {partyId:profile.accountingPartyId}),description,dimensions:[],originalAmount:amountRials,
        originalCurrency:'IRR',rawAmountBeforeRounding:amountRials,roundingRuleVersion:IRR_ROUNDING_RULE_V1,evidence:source});
      const app=createAccountingLedgerApplication(createAccountingLedgerPrismaRepository(tx,true),{now:()=>documentDate,nextReference:()=> 'ACC-'+randomUUID()});
      const draft=await app.createManualDraft({bookId:sale.bookId,periodId:periods[0].id,fiscalYearId:periods[0].fiscalYearId,
        actor,documentDate,source,occurredAt:documentDate,description,idempotencyKey,correlationId:commandId,
        lines:[line(account.id,!reverseId),line(rule.receivableAccountId,!!reverseId,true)]});
      const voucher=await app.postVoucher({voucherId:draft.id,actor,reason:description});
      const item=await tx.accountingCustomerOpenItem.create({data:{profileId:profile.id,contractId,ledgerVoucherId:voucher.id,
        sourceKind:type,description,kind:reverseId?'RECEIVABLE':'CREDIT',originalRials:amountRials,postedAt:voucher.postedAt!,dueAt:documentDate}});
      const data={reason,createdBy:actorId,idempotencyKey,ledgerVoucherId:voucher.id};
      if (original) {
        // Reopen the exact debts and offset the two discount items, never freeing cash or spendable credit.
        const undo=await tx.accountingSettlementAllocation.create({data:{...data,reversesId:original.id,creditItemId:original.creditItemId,
          lines:{create:original.lines.map(({openItemId,amountRials})=>({openItemId,amountRials}))}}});
        await tx.accountingSettlementAllocation.update({where:{id:original.id},data:{reversedById:undo.id}});
      }
      const creditItemId=original?.creditItemId ?? item.id;
      const allocations=original ? [{openItemId:item.id,amountRials}] : lines;
      const key=randomUUID(),allocationId=randomUUID();
      const command={kind:'ALLOCATION',confirmed:true,invoiceId,reason,documentDate:documentDate.toISOString(),
        discountVoucherId:voucher.id,sourceAllocations:[{creditItemId,allocationId,allocations}]};
      const sourcePlanHash=hashAccountingEvidence(command);
      await tx.accountingCustomerAllocationIntent.create({data:{profileId:profile.id,accountId:profile.id,ownerId:actorId,
        idempotencyKey:key,commandHash:sourcePlanHash,command}});
      await customerCompoundCommandWithin(tx,{idempotencyKey:key,profileId:profile.id,kind:'ALLOCATION',actor,payload:command},async()=>{
        await tx.accountingSettlementAllocation.create({data:{id:allocationId,creditItemId,reason,createdBy:actorId,
          parentCommandKey:key,sourcePlanHash,idempotencyKey:key+':'+creditItemId,ledgerVoucherId:original?null:voucher.id,
          lines:{create:allocations}}});
        return {id:key,allocationIds:[allocationId],movementIds:[]};
      });
      await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
      await auditSalesInvoice(tx,invoice.dispatchInvoice.id,type,{...payload,voucherId:voucher.id},actorId);
      return {voucherId:voucher.id,replayed:false};
    },{isolationLevel:'Serializable',timeout:30000});
  } catch (error) {
    if (['P2002','P2034'].includes((error as {code:string}).code)) reject();
    if (error instanceof SalesInvoiceError) throw new AccountingCustomerTreasuryError('DISCOUNT_DENIED',error.message,error.status);
    throw error;
  }
}
