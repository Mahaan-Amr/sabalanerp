import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { seedHistoricalAccountingRead } from './partnerAccountingHistoricalReadSeed';
import { invoiceSourceHash, bytesHash, type InvoiceSource } from '../salesDispatchInvoice/source';
import { guardPhysicalExitIntegrityHash } from '../physicalGateExit';
import { reservationState } from '../salesDispatchInvoice/reservations';

export async function partnerExitFixture(tx:Prisma.TransactionClient,
  f:Awaited<ReturnType<typeof seedHistoricalAccountingRead>>['fixture'], actorId:string) {
  const {id:caseId,integrityHash,internalRecordId}=f.row;
  const {productRowId,unit,quantity,configurationHash}=f.revision.wholesaleEnvelope.products[0];
  const deliveryId='historical-dispatch-row';
  const lineage=await tx.partnerFulfillmentLineage.findUniqueOrThrow({where:{id:deliveryId}});
  const owner={sourceKind:'PARTNER_CASE' as const,partnerCaseId:caseId,partnerCaseRevision:1,partnerIntegrityHash:integrityHash,partnerDeliveryId:deliveryId};
  const loading=await tx.logisticsLoading.create({data:{...owner,loadingNumber:randomUUID(),status:'FINALIZED',customerId:'historical-customer',
    partnerSourceSnapshot:{},partnerSourceHash:randomUUID(),createdBy:actorId}});
  const loadingId=loading.id;
  const batch=await tx.logisticsAllocationBatch.create({data:{loadingId,idempotencyKey:randomUUID(),finalizedBy:actorId}});
  const driver=await tx.externalDriver.findFirstOrThrow();
  const vehicle=await tx.externalVehicle.findFirstOrThrow();
  const turn=await tx.guardDriverQueueTurn.create({data:{loadingId,driverSource:'EXTERNAL',externalDriverId:driver.id,
    externalVehicleId:vehicle.id,status:'EXIT_RECORDED',admittedBy:actorId,admissionSnapshot:{},integrityHash:randomUUID()}});
  const queueTurnId=turn.id;
  const revision=await tx.logisticsAllocationRevision.create({data:{...owner,partnerInternalRecordId:internalRecordId,
    loadingId,batchId:batch.id,queueTurnId,revisionNumber:1,snapshot:{},integrityHash:randomUUID(),finalizedBy:actorId}});
  const line=await tx.logisticsAllocationRevisionLine.create({data:{...owner,partnerLineageId:lineage.id,revisionId:revision.id,
    productRowId,quantity,unit,snapshot:{},integrityHash:randomUUID()}});
  await tx.logisticsAllocationRevision.update({where:{id:revision.id},data:{sealedAt:new Date()}});
  const candidate=await tx.accountingDispatchCandidate.create({data:{allocationRevisionId:revision.id,status:'ACCEPTED'}});
  const waybill=await tx.accountingDispatchWaybill.create({data:{number:1818001n,candidateId:candidate.id,snapshot:{},integrityHash:randomUUID(),issuedBy:actorId}});
  const totals={grossAmount:f.invoice.amount,netAmount:f.invoice.amount,discountAmount:'0'};
  const snapshot:InvoiceSource={...totals,schemaVersion:1,loadingId,loadingNumber:loading.loadingNumber,
    customerId:loading.customerId,customerName:'آزمون',counterparty:'همکار',currency:f.invoice.currency,
    lines:[{...totals,key:line.id,contractNumber:f.row.customerContract.contractNumber,project:'',productRowId,
      code:'',label:'',length:'',width:'',details:[],quantity,unit,driverId:queueTurnId}],
    drivers:[{id:queueTurnId,name:'آزمون',plate:'۱۲',waybillNumber:waybill.number.toString()}],
    evidence:[{revisionId:revision.id,waybillId:waybill.id,allocationHash:revision.integrityHash,waybillHash:waybill.integrityHash,
      financialRecordIds:[f.invoice.id],pricing:[],corrections:[]}]};
  const pdf=Buffer.from('internal invoice');
  const hash=invoiceSourceHash(snapshot);
  const invoice=await tx.salesDispatchInvoice.create({data:{loadingId,queueTurnId,number:1818001n,
    snapshot:{...snapshot,issuedAt:new Date().toISOString(),number:'1818001',replacesNumber:null} as Prisma.InputJsonValue,
    pdf,pdfSha256:bytesHash(pdf),sourceHash:hash,requestKey:randomUUID(),issuedBy:actorId}});
  const reservation=await reservationState(tx,invoice.id,snapshot,hash);
  await reservation.apply(actorId);
  const scope={queueTurnId,allocationRevisionId:revision.id,waybillId:waybill.id};
  const witness={...scope,salesInvoiceId:invoice.id};
  const exit=await tx.guardPhysicalExit.create({data:{...scope,method:'MANAGER_RECORDED_PAST_EXIT',recordedBy:actorId,
    occurredAt:new Date(),snapshot:witness,integrityHash:guardPhysicalExitIntegrityHash(witness)}});
  return {exitId:exit.id,invoiceId:invoice.id};
}
