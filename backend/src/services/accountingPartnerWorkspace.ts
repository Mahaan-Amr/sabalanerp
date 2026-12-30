import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { createAuditedPartnerAuthorization } from './partnerSales/authorization/audited';
import { readCurrentPartnerCaseViews } from './partnerSales/cases/lifecycle';
import { preparePartnerFinancialSource } from './partnerSales/accounting/source';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';
import { readPartnerShipmentQuantityProjection } from './partnerSales/fulfillment/quantityStore';
import { amountInToman } from './sellerCommitments/money';
import { awaitingExitValue } from './customerAdvanceBalance';

type Tx = Prisma.TransactionClient;
export type PartnerAccess = { actorId: string; write?:boolean };
const forbidden = ():never=>{throw new AccountingCustomerTreasuryError('PARTNER_ACCOUNT_FORBIDDEN','دسترسی به حساب داخلی فروش همکار مجاز نیست.',403);};

// A shared balance reveals the sum of all case activity. Partial case access
// therefore never authorizes a projection of the account.
export async function partnerOwner(tx:Tx, id:string, access?:PartnerAccess) {
  if (!access?.actorId) return forbidden();
  const account=await tx.partnerCommercialAccount.findUnique({where:{id},include:{
    profile:{select:{userId:true,user:{select:{firstName:true,lastName:true}}}},
    saleRecords:{select:{id:true,caseId:true,case:{select:{profileId:true,internalRecordId:true,state:true}}},orderBy:{caseId:'asc'}},
  }});
  if (!account || !account.saleRecords.length || account.profile.userId===access.actorId) return forbidden();
  const authority=createAuditedPartnerAuthorization(tx,{actorId:access.actorId,purpose:'ACCOUNTING',channel:'DETAIL'},
    {correlationId:randomUUID(),reason:'بررسی دسترسی پرونده مالی همکار'});
  for (const row of account.saleRecords) {
    if (row.case.profileId!==account.profileId || row.case.internalRecordId!==row.id ||
        !(await authority.authorize(access.write?'ACCOUNTING_WRITE':'ACCOUNTING_READ',{kind:'CASE',id:row.caseId})).ok) return forbidden();
  }
  return account;
}

import { recordPendingProduct } from './customerAdvanceBalance';
export async function internalContracts(tx:Tx, commercialAccountId:string, asOf:Date, pending?: Map<string,string[]>) {
  const sales=await tx.sabalanToPartnerSaleRecord.findMany({where:{commercialAccountId,
    case:{state:'COMMITTED',committedAt:{lte:asOf}}},include:{case:{select:{committedAt:true,profile:{select:{userId:true}}}}},
    orderBy:{id:'asc'}});
  return Promise.all(sales.map(async sale=>{
    const current=await readCurrentPartnerCaseViews(tx,sale.caseId);
    if (!current?.accounting || current.accounting.recordId!==sale.id || current.accounting.commercialAccountId!==commercialAccountId)
      return forbidden();
    const prepared=await preparePartnerFinancialSource({view:current.accounting,partnerSellerId:sale.case.profile.userId},current.accounting.owner);
    if (!prepared.ok) return forbidden();
    const {amount,products}=prepared.value;
    const gross=amountInToman(amount.amount,amount.currency)?.mul(10);
    if (!gross?.isInteger()) return forbidden();
    const projection=await readPartnerShipmentQuantityProjection(tx,sale.caseId,{cutoff:asOf.toISOString()});
    let needsReview=false;
    const lines=products.map((item,index)=>{
      const row=projection.rows.find(row=>row.productRowId===item.productRowId);
      if (!row?.quantities || row.health!=='CURRENT') needsReview=true;
      if (pending && row?.quantities && row.health==='CURRENT') {
        recordPendingProduct(pending,sale.id,'ردیف '+(index+1).toLocaleString('fa-IR'),row.unit,row.quantities);
      }
      return {id:item.productRowId,gross:item.wholesaleLineTotal ?? new Prisma.Decimal(item.quantity).mul(item.wholesaleUnitPrice).toFixed(),contracted:row?.quantities?.contracted ?? '1',
        approvedGrossContracted: row?.quantities?.approvedGrossContracted,
        dispatched: row?.quantities?.physicallyDispatched ?? '0'};
    });
    return {id:sale.id,contractNumber:sale.recordNumber,titlePersian:'فروش داخلی سبلان به همکار',
      status:'SIGNED' as const,isInactive:false,totalAmount:new Prisma.Decimal(amount.amount),currency:amount.currency,
      commercialRevision:sale.expectedRevision,createdAt:sale.case.committedAt!,
      customerCreditAmountRials:new Prisma.Decimal(0),customerCreditPromisedDate:null,commercialFlowVersion:0,salesApprovalRevision:null,customerAcceptanceRevision:null,
      internal:{needsReview,awaitingExitRials:awaitingExitValue(BigInt(gross.toFixed()),lines),hash:sale.integrityHash}};
  }));
}
