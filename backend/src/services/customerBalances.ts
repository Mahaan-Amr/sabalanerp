import { Prisma, type PrismaClient } from '@prisma/client';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';
import { resolveTehranDayRange } from './accountingPopulations';
import { customerWorkspacePage } from './accountingCustomerWorkspace';
import { customerName, resolveCustomerWorkspace } from './accountingCustomerIdentity';
import { projectCustomerAccountsPrisma } from './accountingCustomerTreasuryPrisma';
import { previewAdvances } from './customerAdvance';
import { internalContracts } from './accountingPartnerWorkspace';
import { commercialDeadlinePassed, isCommerciallyFinal } from './ordinaryContractLifecycle';
import { customerCheckAt } from './accountingCustomerReceiptBalance';
import { customerBalanceRows, type BalanceRow } from './customerBalanceRows';
export type { BalanceRow } from './customerBalanceRows';

export function customerBalanceCutoff(value:unknown) {
  if (value==null) return new Date();
  const day = typeof value==='string' && resolveTehranDayRange(value);
  if (day) return new Date(day.lt.getTime()-1);
  if (typeof value==='string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && resolveTehranDayRange(value.slice(0,10))
      && Number.isFinite(Date.parse(value))) return new Date(value);
  throw new AccountingCustomerTreasuryError('INVALID_DATE','زمان گزارش معتبر نیست.',400);
}

type Query = {all?:boolean;selectedIds?:Set<string>;customerId?:string;actorId:string;asOf:Date;page?:number;pageSize?:number;search?:string};
async function loadPage(tx:Prisma.TransactionClient,input:Query) {
  if (input.customerId!==undefined) {
    const resolved = await resolveCustomerWorkspace(tx,input.customerId,{actorId:input.actorId});
    const projections = await projectCustomerAccountsPrisma(tx,{profileIds:resolved.profile?[resolved.profile.id]:[],asOf:input.asOf});
    return {owners:[resolved],projections,page:1,totalPages:1};
  }
  const {customers,pagePartners,profiles,projections,page,pageSize,total} = await customerWorkspacePage(tx,input,input.all?250:50);
  const owners = [
    ...customers.map(row=>({customerId:row.id,displayName:customerName(row),sourceKind:'CUSTOMER' as const})),
    ...pagePartners.map(row=>({customerId:row.id,displayName:row.displayName,sourceKind:'PARTNER' as const})),
  ].map(row=>({...row,profile:profiles.find(p=>p.partySourceKind===row.sourceKind && p.partySourceId===row.customerId)}));
  return {owners,projections,page,totalPages:Math.max(1,Math.ceil(total/pageSize))};
}

export async function readCustomerBalances(database:PrismaClient,input:Query) {
  if ([input.page,input.pageSize].some(n=>n!==undefined && (!Number.isSafeInteger(n) || n<1 || n>21474836)))
    throw new AccountingCustomerTreasuryError('INVALID_PAGINATION','شماره صفحه معتبر نیست.',400);
  return database.$transaction(async tx=>{
    if(!input.all || input.customerId) return reportPage(tx,input);
    const rows:BalanceRow[]=[];
    const issues:string[]=[];
    const append=(data:{rows:BalanceRow[];issues:string[]})=>{
      rows.push(...data.rows);
      issues.push(...data.issues);
    };
    if(input.selectedIds && input.selectedIds.size<=8){
      for(const customerId of input.selectedIds) append(await reportPage(tx,{...input,customerId}));
    } else {
      for(let page=1;;page++){
        const data=await reportPage(tx,{...input,page,pageSize:250});
        append(data);
        if(page>=data.totalPages) break;
      }
    }
    return {rows,issues,page:1,totalPages:1};
  },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,timeout:30_000});
}

async function reportPage(tx:Prisma.TransactionClient,input:Query){
    const {asOf}=input;
    const {owners,projections,page,totalPages} = await loadPage(tx,input);
    const customerIds = owners.filter(row=>row.sourceKind==='CUSTOMER').map(row=>row.customerId);
    const ordinary = await tx.salesContract.findMany({
      where:{customerId:{in:customerIds},partnerKind:null,partnerCaseId:null,partnerCaseLink:null,createdAt:{lte:asOf}},
      select:{customerId:true,id:true,contractNumber:true,titlePersian:true,totalAmount:true,currency:true,status:true,isInactive:true,
        firstFinancialRecordAt:true,commercialExpiresAt:true,dispatchExpiryExempt:true,createdAt:true,updatedAt:true,
        commercialFlowVersion:true,commercialRevision:true,salesApprovalRevision:true,customerAcceptanceRevision:true,
        customerCreditAmountRials:true,customerCreditPromisedDate:true},orderBy:{id:'asc'},
    });
    // Never expose a partial partner account or let its inaccessible records block unrelated customers.
    const pending = new Map<string,string[]>();
    const unavailable=new Set<string>();
    const internal = (await Promise.all(owners.filter(row=>row.sourceKind==='PARTNER').map(async owner=>{
      try {
        return (await internalContracts(tx,owner.customerId,asOf,pending)).map(row=>({...row,customerId:owner.customerId}));
      } catch(error) {
        if(input.customerId || !(error instanceof AccountingCustomerTreasuryError && error.code==='PARTNER_ACCOUNT_FORBIDDEN')) throw error;
        unavailable.add(owner.customerId);
        return [];
      }
    }))).flat();
    const contracts = [...ordinary,...internal].map(contract=>({...contract,
      historyUnavailable:'updatedAt' in contract && contract.updatedAt>asOf,
      currentFinal:isCommerciallyFinal(contract) && !commercialDeadlinePassed(contract,asOf),
    }));
    const advances = await previewAdvances(tx,contracts.filter(row=>row.currentFinal && !row.historyUnavailable),
      {advanceMovements:projections.flatMap(row=>row.advanceMovements)},'',asOf,pending);
    const postings = projections.flatMap(account=>account.activityItems.flatMap(item=>item.invoiceId?[item.invoiceId]:[]));
    const invoices = postings.length ? await tx.accountingCommercialCustomerInvoice.findMany({
      where:{id:{in:postings},dispatchInvoiceId:{not:null}},select:{id:true,dispatchInvoice:{select:{id:true,number:true}}},
    }) : [];
    const dispatch = new Map(invoices.flatMap(row=>row.dispatchInvoice?
      [[row.id,{id:row.dispatchInvoice.id,number:String(row.dispatchInvoice.number)}] as const]:[]));
    const checkIds = projections.flatMap(account=>[
      ...account.receipts.flatMap(row=>row.checkInstrumentId?[row.checkInstrumentId]:row.source.type==='CHECK_INSTRUMENT'?[row.source.id]:[]),
      ...account.activityItems.flatMap(row=>row.checkInstrumentId?[row.checkInstrumentId]:[]),
    ]);
    const instruments = checkIds.length ? await tx.accountingCheckInstrument.findMany({
      where:{id:{in:checkIds},profileId:{in:projections.map(row=>row.profile.id)}},
      select:{id:true,serialNumber:true,status:true,amountRials:true,_count:{select:{events:true}},
        events:{where:{occurredAt:{lte:asOf}},select:{eventType:true,sequence:true,occurredAt:true,evidence:true}}},
    }) : [];
    const checks = new Map(instruments.map(row=>[row.id,{serialNumber:row.serialNumber,
      status:row._count.events ? customerCheckAt(row,asOf)?.status ?? '' : row.status}]));
    const rows:BalanceRow[] = [];
    const issues:string[] = [];
    if(unavailable.size) issues.push('برخی حساب‌های داخلی همکاران به دلیل محدودیت دسترسی یا نقص مستندات در جمع گزارش منظور نشدند.');
    for (const owner of owners) {
      if(owner.sourceKind==='PARTNER' && unavailable.has(owner.customerId)) continue;
      const account = projections.find(row=>row.profile.id===owner.profile?.id) ?? null;
      const result = customerBalanceRows({
        customerId:owner.profile?.id ?? owner.sourceKind.toLowerCase()+':'+owner.customerId,customerName:owner.displayName,
        account,dispatch,checks,pending,contracts:contracts.filter(row=>row.customerId===owner.customerId &&
          ('internal' in row)===(owner.sourceKind==='PARTNER')).map(row=>({...row,advance:advances.get(row.id)})),
      });
      rows.push(...result.rows);
      issues.push(...result.issues);
    }
    return {rows,issues,page,totalPages};
}
