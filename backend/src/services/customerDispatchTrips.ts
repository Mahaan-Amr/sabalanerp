import type { Prisma } from '@prisma/client';
import type { IssuedInvoiceSnapshot } from './salesDispatchInvoice/render';

// Scope by the account's authoritative contracts, never by printed names or numbers.
export async function customerDispatchTrips(tx: Prisma.TransactionClient, contracts: {id:string;contractNumber:string}[],
  partner: boolean, profileId: string | undefined, asOf: Date) {
  const numbers = new Map(contracts.map(c => [c.id,c.contractNumber]));
  const ids = [...numbers.keys()];
  if (!ids.length) return [];
  const revisions = await tx.logisticsAllocationRevision.findMany({
    where: {
      ...(partner ? {partnerInternalRecordId:{in:ids}} : {partnerCaseId:null,
        lines:{some:{sourceContractId:{in:ids}},every:{sourceContractId:{in:ids}}}}),
      OR:[{physicalExit:{occurredAt:{lte:asOf},recordedAt:{lte:asOf}}},
        {manualOutageExit:{status:'REGISTERED',actualOccurredAt:{lte:asOf}}}],
    },
    select:{id:true,loadingId:true,queueTurnId:true,partnerInternalRecordId:true,
      lines:{select:{sourceContractId:true}},loading:{select:{loadingNumber:true}},
      physicalExit:{select:{id:true,occurredAt:true,waybill:{select:{number:true}}}},
      manualOutageExit:{select:{id:true,actualOccurredAt:true,waybill:{select:{number:true}}}}},
  });
  const exits = revisions.flatMap(r=>{
    const exit=r.physicalExit ?? r.manualOutageExit;
    const keys=partner ? [r.partnerInternalRecordId] : r.lines.map(l=>l.sourceContractId);
    if (!exit || keys.some(k=>!k || !numbers.has(k))) return [];
    return [{exitId:exit.id,at:'occurredAt' in exit?exit.occurredAt:exit.actualOccurredAt,
      contracts:[...new Set(keys.map(k=>numbers.get(k!)!))],waybill:String(exit.waybill.number),
      loadingId:r.loadingId,loadingNumber:r.loading.loadingNumber,turn:r.queueTurnId,revision:r.id}];
  });
  if (!exits.length) return [];
  const exitIds=exits.map(e=>e.exitId);
  const documents=await tx.salesDispatchInvoice.findMany({where:{queueTurnId:{in:exits.map(e=>e.turn)},
    issuedAt:{lte:asOf},OR:[{voidedAt:null},{voidedAt:{gt:asOf}}]},
    select:{id:true,number:true,queueTurnId:true,loadingId:true,snapshot:true}});
  const postings=profileId ? await tx.accountingCommercialCustomerInvoice.findMany({
    where:{profileId,controlEvidenceId:{in:exitIds},referenceInvoiceId:null,issuedAt:{lte:asOf}},
    select:{id:true,contractId:true,controlEvidenceId:true,ledgerVoucherId:true,grossRials:true}}) : [];
  const changes=postings.length ? await tx.accountingLedgerVoucher.findMany({
    where:{sourceType:'DISPATCH_CORRECTION',sourceId:{in:postings.map(p=>p.id)},status:'POSTED',documentDate:{lte:asOf}},
    orderBy:{sourceVersion:'asc'},select:{sourceId:true,id:true,sourcePayload:true}}) : [];
  const reviews=await tx.accountingExceptionCase.findMany({where:{code:'DISPATCH_REVIEW',status:'OPEN',
    sourceType:'DISPATCH_EXIT',sourceId:{in:exitIds}},select:{sourceId:true,messagePersian:true}});
  return exits.sort((a,b)=>b.at.getTime()-a.at.getTime()).map(({turn,revision,...exit})=>{
    const matches=documents.filter(d=>d.queueTurnId===turn && d.loadingId===exit.loadingId);
    const doc=matches.length===1 ? matches[0] : undefined;
    const snapshot=doc?.snapshot as unknown as IssuedInvoiceSnapshot | undefined;
    const valid=snapshot?.evidence?.length===1 && snapshot.evidence[0].revisionId===revision;
    const message=reviews.find(r=>r.sourceId===exit.exitId)?.messagePersian;
    return {...exit, invoiceId:valid ? doc?.id : null, number:doc?.number.toString(),
      message:message?.includes('قاعده مالیاتی') ? 'خروج قبلی آماده بررسی و ثبت تجاری است.' : message,
      currency:snapshot?.currency, amount:valid ? snapshot.netAmount : null,
      drivers:valid ? snapshot.drivers.map(({name,plate})=>({name,plate})) : [],
      lines:valid ? snapshot.lines.map(({label,quantity,unit,discountAmount,netAmount})=>({label,quantity,unit,discountAmount,netAmount})) : [],
      postings:postings.filter(p=>p.controlEvidenceId===exit.exitId).map(p=>{
        const latest=changes.filter(c=>c.sourceId===p.id).at(-1);
        const amounts=latest?.sourcePayload as {netRials:string;taxRials:string}|undefined;
        return {id:p.id,contractId:p.contractId,expectedVoucherId:latest?.id ?? p.ledgerVoucherId,
          grossRials:amounts ? String(BigInt(amounts.netRials)+BigInt(amounts.taxRials)) : p.grossRials.toFixed()};
      })};
  });
}
