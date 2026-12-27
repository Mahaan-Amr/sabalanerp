import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { reverseCustomerAllocationPrisma } from '../accountingCustomerTreasuryPrisma';
import { readShipmentQuantityProjection } from '../shipmentQuantityProjectionStore';
import { readPartnerShipmentQuantityProjection } from '../partnerSales/fulfillment/quantityStore';
import { postDispatchShares, type DispatchContext } from './consumeReservations';
import { SalesInvoiceError } from './source';

type Tx = Prisma.TransactionClient;
const amount = (v:Prisma.Decimal) => BigInt(v.toFixed());
type Origin = { originId:string; contractId:string; amountRials:string };
type Intent = { retainedOrigins?:Origin[]; reservations?:Origin[] };

async function closed(tx:Tx,contractId:string) {
  const ordinary=await tx.salesContract.findUnique({where:{id:contractId}});
  if (ordinary?.isInactive || ordinary?.status==='CANCELLED') return true;
  const projection=ordinary ? await readShipmentQuantityProjection(tx,{contractId}) :
    await readPartnerShipmentQuantityProjection(tx,(await tx.sabalanToPartnerSaleRecord.findUniqueOrThrow({where:{id:contractId}})).caseId);
  return projection.rows.length>0 && projection.rows.every(row=>row.health==='CURRENT' && row.quantities &&
    new Prisma.Decimal(row.quantities.contracted).eq(row.quantities.physicallyDispatched) && new Prisma.Decimal(row.quantities.finalizedReserved).isZero());
}

// A settlement is immutable. Reverse only affected children, carrying forward
// the unaffected destinations and retained origins under a fresh grouped intent.
export async function restoreConsumption(tx:Tx,ctx:DispatchContext,input:{
  contractId:string; correctionId:string; creditItemId:string; debtIds:string[]; reduction:bigint; reason:string;
}) {
  const {contractId,correctionId,creditItemId,debtIds,reduction,reason}=input;
  const debts=await tx.accountingCustomerOpenItem.findMany({where:{id:{in:debtIds},profileId:ctx.profileId,contractId,kind:'RECEIVABLE'},
    include:{allocationLines:{where:{allocation:{reversesId:null,reversedById:null}},
      include:{allocation:{include:{lines:true,creditSource:true}}}}},orderBy:[{postedAt:'desc'},{id:'desc'}]});
  const orderEvidence=await tx.dispatchLifecycleAudit.findFirst({where:{aggregateId:ctx.invoiceId,
    aggregateType:'SALES_DISPATCH_INVOICE',eventType:'RESERVATION'},orderBy:[{recordedAt:'desc'},{id:'desc'}]});
  const order=(orderEvidence?.payload as {plan?:{contractId:string;order:string[]}[]})?.plan?.find(p=>p.contractId===contractId)?.order ?? [];
  const lines=debts.flatMap(d=>d.allocationLines);
  const remaining=debts.reduce((s,d)=>s+amount(d.originalRials),0n)-lines.reduce((s,l)=>s+amount(l.amountRials),0n);
  let excess=reduction-remaining;
  const shares:Array<{a:typeof lines[number]['allocation'];openItemId:string;sourceId:string;origins:Origin[];
    origin?:Origin;rank:number;available:bigint}>=[];
  for (const {allocation:a,openItemId,amountRials} of lines) {
    if (a.creditSource?.sourceKind==='SETTLEMENT_DISCOUNT') throw new SalesInvoiceError('ابتدا تخفیف تسویه وابسته را برگشت دهید.');
    if (a.creditSource?.sourceKind==='DISPATCH_CORRECTION') continue;
    const sourceId=a.treasuryTransactionId ?? a.creditItemId!;
    const intent=a.parentCommandKey ? await tx.accountingCustomerAllocationIntent.findUniqueOrThrow({where:{idempotencyKey:a.parentCommandKey}}) : null;
    const command=intent?.command as Intent | null;
    const origins=command?.retainedOrigins ?? (command?.reservations ?? []).filter((row:Origin & {receiptId?:string;creditItemId?:string})=>
      (row.receiptId ?? row.creditItemId)===sourceId);
    const matching=origins.filter(row=>row.contractId===contractId);
    if (matching.length && matching.reduce((s,row)=>s+BigInt(row.amountRials),0n)!==amount(amountRials))
      throw new SalesInvoiceError('سهم منابع تسویه با گردش پیش‌دریافت مطابقت ندارد.');
    if (!matching.length) shares.push({a,openItemId,sourceId,origins,rank:Number.MAX_SAFE_INTEGER,available:amount(amountRials)});
    for (const origin of matching) shares.push({a,openItemId,sourceId,origins,origin,rank:order.indexOf(origin.originId),available:BigInt(origin.amountRials)});
  }
  // Release later free allocations first, then unwind the accountant's
  // reservation order from the end. Multiple origins may share one receipt.
  shares.sort((x,y)=>y.rank-x.rank || y.a.createdAt.getTime()-x.a.createdAt.getTime() || y.a.id.localeCompare(x.a.id));
  const affected=new Map<string,{share:typeof shares[number];cuts:Map<string,bigint>;restores:Origin[]}>();
  for (const share of shares) {
    if (excess<=0n) break;
    const cut=excess<share.available ? excess : share.available;
    const entry=affected.get(share.a.id) ?? {share,cuts:new Map<string,bigint>(),restores:[] as Origin[]};
    entry.cuts.set(share.openItemId,(entry.cuts.get(share.openItemId) ?? 0n)+cut);
    if (share.origin) {
      share.origin.amountRials=(share.available-cut).toString();
      entry.restores.push({contractId,originId:share.origin.originId,amountRials:cut.toString()});
    }
    affected.set(share.a.id,entry);
    excess-=cut;
  }
  if (excess>0n) throw new SalesInvoiceError('کاهش مبلغ از بدهی قابل اصلاح این فاکتور بیشتر است.');
  const reversed:string[]=[];
  for (const {share:{a,sourceId,origins},cuts,restores} of affected.values()) {
    const reversal=await reverseCustomerAllocationPrisma(tx,{actor:ctx.actor,bookId:ctx.bookId,fiscalYearId:ctx.fiscalYearId,
      periodId:ctx.periodId,documentDate:ctx.documentDate,allocationId:a.id,reason,reference:correctionId,
      idempotencyKey:randomUUID(),correlationId:correctionId,customerAdvanceLedgerId:ctx.rule.customerAdvanceAccountId,
      receivableLedgerId:ctx.rule.receivableAccountId});
    reversed.push(reversal.id);
    for (const {originId,amountRials} of restores) {
      const row={invoiceId:ctx.invoiceId,profileId:ctx.profileId,actorId:ctx.actor.id,occurredAt:ctx.documentDate,
        contractId,originId,commandKey:reversal.id,receiptId:a.treasuryTransactionId,creditItemId:a.creditItemId};
      await tx.accountingCustomerAdvanceMovement.create({data:{...row,kind:'RESTORE',reason,deltaRials:amountRials}});
      if (await closed(tx,contractId)) await tx.accountingCustomerAdvanceMovement.create({data:{
        ...row,kind:'RELEASE',reason:'آزادسازی سهم اصلاح‌شده قرارداد بسته',deltaRials:'-'+amountRials}});
    }
    const allocations=a.lines.flatMap(line=>{
      const amountRials=amount(line.amountRials)-(cuts.get(line.openItemId) ?? 0n);
      return amountRials ? [{openItemId:line.openItemId,amountRials}] : [];
    });
    if (allocations.length) await postDispatchShares(tx,ctx,new Map([[sourceId,{allocationId:randomUUID(),allocations,
      ...(a.creditItemId ? {creditItemId:sourceId}:{receiptId:sourceId})}]]),reason,
      {correctionId,priorAllocationId:a.id,retainedOrigins:origins.filter(o=>BigInt(o.amountRials)>0n)});
  }
  let left=reduction;
  const allocations=debts.flatMap(debt=>{
    const available=debt.allocationLines.reduce((s,l)=>s-amount(l.amountRials)+(affected.get(l.allocationId)?.cuts.get(debt.id) ?? 0n),amount(debt.originalRials));
    const amountRials=left<available ? left : available;
    left-=amountRials;
    return amountRials ? [{openItemId:debt.id,amountRials}] : [];
  });
  if (left) throw new SalesInvoiceError('بدهی قابل تهاتر برای اصلاح فاکتور کافی نیست.');
  await postDispatchShares(tx,ctx,new Map([[creditItemId,{creditItemId,allocationId:randomUUID(),allocations}]]),reason,{correctionId,reversed});
  return reversed;
}
