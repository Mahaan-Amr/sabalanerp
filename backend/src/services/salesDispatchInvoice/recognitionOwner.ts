import type { Prisma } from '@prisma/client';

// A financially approved trip source belongs to the exit workflow even before
// the loading has been finalized. Keep legacy non-trip reconciliation possible.
export async function requiresTripRecognition(tx: Prisma.TransactionClient, contractId:string, partner=false) {
  const governed = partner
    ? await tx.partnerSaleCase.findFirst({where:{internalRecordId:contractId,commercialFlowVersion:1},select:{id:true}})
    : await tx.contractApprovedPricingHead.findUnique({where:{contractId},select:{contractId:true}});
  if (governed) return true;
  const finalized = partner
    ? await tx.logisticsAllocationRevision.findFirst({where:{partnerInternalRecordId:contractId,loading:{status:'FINALIZED'}},select:{id:true}})
    : await tx.logisticsAllocationRevisionLine.findFirst({where:{sourceContractId:contractId,revision:{loading:{status:'FINALIZED'}}},select:{id:true}});
  return Boolean(finalized || await tx.accountingCommercialCustomerInvoice.findFirst({
    where:{contractId,dispatchInvoiceId:{not:null}},select:{id:true},
  }));
}
