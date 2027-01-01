import { advanceShares } from './customerAdvanceRelease';
import type { projectCustomerAccountPrisma } from './accountingCustomerTreasuryPrisma';
import type { customerPosition } from './customerPosition';

type Account = Awaited<ReturnType<typeof projectCustomerAccountPrisma>>;
type Contract = Awaited<ReturnType<typeof customerPosition>>['contracts'][number];
type Detail = { part?:'invoicedPaid'|'invoicedOpen'|'uninvoicedPaid'|'uninvoicedOpen'; openShare?:boolean; label:string; amount?:string; at?:string; contractId?:string; contractNumber?:string; voucherId?:string; invoiceId?:string };
export type BalanceRow = {
  kind:'invoice'|'contract'|'receipt'; id:string; customerId:string; customerName:string;
  label:string; at?:string; contractId?:string; contractNumber?:string; invoiceId?:string; original:string; initialReceiptRials?:string; remaining:string;
  sourceKind?:'RECEIPT'|'PROJECT_RETURN'|'DISCOUNT'|'DISPATCH_CORRECTION'|'TRANSFER'|'CREDIT'; description?:string;
  allocated?:string; discount?:string; credit?:string; goods?:string;
  totalOpen?:string; invoicedPaid?:string; invoicedOpen?:string; uninvoicedPaid?:string; uninvoicedOpen?:string;
  invoices?:string; designated?:string; reserved?:string; refundable?:string; status?:string; details:Detail[];
};
type Input = {
  customerId:string; customerName:string; account:Account|null; contracts:Contract[];
  pending?:Map<string,string[]>; dispatch:Map<string,{id:string;number:string}>; checks:Map<string,{serialNumber:string;status:string}>;
};
type Category = 'allocated'|'discount'|'credit';
const labels = { allocated:'تخصیص دریافت', discount:'تخفیف', credit:'تخصیص اعتبار' };
const displayText = (value:string|null|undefined) => value && !/(?:ACC|TRIP)-|^مرجوعی پروژه(?: c[a-z0-9]{24})?$/i.test(value) ? value : undefined;
const kinds:Record<string,string> = { CASH:'نقدی', BANK:'واریز بانکی', CARD:'کارت‌خوان', CHECK:'چک' };

function creditOrigin(item:Account['activityItems'][number]):[NonNullable<BalanceRow['sourceKind']>,string,string] {
  switch (item.sourceKind) {
    case 'DISCOUNT': return ['DISCOUNT','تخفیف مستقل','فقط برای فاکتورهای فروش همین مشتری'];
    case 'SETTLEMENT_DISCOUNT': return ['DISCOUNT','تخفیف تسویه','تخفیف ثبت‌شده برای تسویهٔ فاکتور'];
    case 'TRANSFER_IN': return ['TRANSFER','اعتبار انتقالی','انتقال اعتبار از حساب دیگر'];
    case 'TRANSFER_OUT_REVERSAL': return ['TRANSFER','برگشت انتقال','برگشت اعتبار منتقل‌شده به حساب دیگر'];
    case 'DISPATCH_CORRECTION': return ['DISPATCH_CORRECTION','اصلاحیهٔ بستانکار','اصلاح مبلغ فروش خروج'];
    case 'OPENING': return ['CREDIT','ماندهٔ افتتاحیه','اعتبار ابتدای دوره'];
    case 'SET_BALANCE': return ['CREDIT','تنظیم مانده','اعتبار ناشی از تنظیم ماندهٔ حساب'];
    default: return item.invoiceId || item.sourceKind==='PROJECT_RETURN'
      ? ['PROJECT_RETURN','برگشت از فروش','اعتبار حاصل از مرجوعی']
      : ['CREDIT','ثبت بستانکاری','اعتبار مستقل حساب مشتری'];
  }
}

export function customerBalanceRows({customerId,customerName,account,contracts,dispatch,checks,pending}:Input) {
  const identity = {customerId,customerName};
  const rows:BalanceRow[] = [];
  const issues:string[] = [];
  const items = new Map(account?.activityItems.map(item=>[item.id,item]));
  const numbers = new Map(contracts.map(contract=>[contract.id,contract.contractNumber]));
  const contractLink = (id?:string|null) => id ? {contractId:id,contractNumber:numbers.get(id)} : {};
  const receiptName = (receipt:Account['receipts'][number]) => [
    kinds[receipt.componentKind ?? ''] ?? 'دریافت', checks.get(receipt.checkInstrumentId ?? receipt.source.id)?.serialNumber,
    receipt.payerName,
  ].filter(Boolean).join(' · ');
  const settlements = new Map<string,{category:Category;value:bigint;detail:Detail}[]>();
  function record(allocation:Pick<Account['creditAllocations'][number],'lines'|'occurredAt'|'reversedAt'|'ledgerVoucherId'>,
      category:Category, source?:string) {
    if (allocation.reversedAt) return;
    for (const line of allocation.lines) {
      const links = settlements.get(line.openItemId) ?? [];
      links.push({category,value:line.amountRials,detail:{label:[labels[category],source].filter(Boolean).join(' · '),
        amount:String(line.amountRials),at:allocation.occurredAt.toISOString(),voucherId:allocation.ledgerVoucherId ?? undefined}});
      settlements.set(line.openItemId,links);
    }
  }
  for (const receipt of account?.receipts ?? []) {
    for (const allocation of receipt.allocations) record(allocation,'allocated',receiptName(receipt));
  }
  for (const allocation of account?.creditAllocations ?? []) {
    const kind = items.get(allocation.creditItemId)?.sourceKind;
    record(allocation,kind==='SETTLEMENT_DISCOUNT' || kind==='DISCOUNT' ? 'discount' : 'credit');
  }

  // Keep paid shares in a partly open invoice. A separate cheque obligation
  // never changes the original sale or the amount settled by that instrument.
  const groups = new Map<string,Account['activityItems']>();
  const invoicedPaid = new Map<string,bigint>();
  const sales = new Map<string,string>();
  for (const item of items.values()) {
    if (item.kind!=='RECEIVABLE') continue;
    const posting = item.invoiceId ?? item.correctionInvoiceId;
    if (!posting) continue;
    if (item.contractId) {
      const paid = item.originalRials - item.remainingRials;
      invoicedPaid.set(item.contractId,(invoicedPaid.get(item.contractId) ?? 0n) + paid);
    }
    if (item.invoiceId) sales.set(posting,item.invoiceNumber);
    const key = dispatch.get(posting)?.id ?? posting;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key,group);
  }
  const paidDetails = new Map<string,Detail[]>();
  const unpaid = new Map<string,Detail[]>();
  for (const group of groups.values()) {
    const first = group.find(item=>item.remainingRials>0n);
    const representative = first ?? group[0];
    const invoiceId = representative.invoiceId ?? representative.correctionInvoiceId!;
    const doc = dispatch.get(invoiceId);
    const label = ['فاکتور',doc?.number ?? displayText(sales.get(invoiceId))].filter(Boolean).join(' ');
    for (const item of group) {
      if (!item.contractId || item.originalRials===item.remainingRials) continue;
      const entries=paidDetails.get(item.contractId) ?? [];
      entries.push({part:'invoicedPaid',label,amount:String(item.originalRials-item.remainingRials),
        at:item.occurredAt.toISOString(),voucherId:item.ledgerVoucherId ?? undefined});
      paidDetails.set(item.contractId,entries);
    }
    if (!first) continue;
    const totals = {original:0n,remaining:0n,allocated:0n,discount:0n,credit:0n};
    const details:Detail[] = [];
    for (const item of group) {
      const link = {...contractLink(item.contractId),invoiceId:item.invoiceId ?? item.correctionInvoiceId};
      totals.original += item.originalRials;
      totals.remaining += item.remainingRials;
      details.push({...link,label:'سهم فاکتور',
        amount:String(item.originalRials),at:item.occurredAt.toISOString(),voucherId:item.ledgerVoucherId ?? undefined});
      for (const {category,value,detail} of settlements.get(item.id) ?? []) {
        totals[category] += value;
        details.push({...link,...detail});
      }
      if (item.contractId) {
        const share = {...link,openShare:item.remainingRials>0n,label:'مانده '+label,amount:String(item.remainingRials),at:item.occurredAt.toISOString()};
        details.push(share);
        const debts = unpaid.get(item.contractId) ?? [];
        if (item.remainingRials>0n) debts.push({...share,part:'invoicedOpen',voucherId:item.ledgerVoucherId ?? undefined});
        unpaid.set(item.contractId,debts);
      }
    }
    const original = group.find(item=>item.invoiceId) ?? first;
    rows.push({...identity,kind:'invoice',id:doc?.id ?? invoiceId,label,
      invoiceId, ...contractLink(first.contractId),at:original.occurredAt.toISOString(),details,
      original:String(totals.original),remaining:String(totals.remaining),allocated:String(totals.allocated),
      discount:String(totals.discount),credit:String(totals.credit)});
  }
  const receiptById = new Map(account?.receipts.map(row=>[row.id,row]));
  const movementDetails = new Map<string,Detail[]>();
  for (const {origin,remaining,reserved} of advanceShares(account?.advanceMovements ?? [])) {
    if (remaining<=0n) continue;
    const source = receiptById.get(origin.receiptId ?? '');
    const credit = items.get(origin.creditItemId ?? '');
    const link = contractLink(origin.contractId);
    const label = source ? receiptName(source) : displayText(credit?.description) || 'اعتبار غیرنقدی';
    const detail = {...link,label,amount:String(remaining),at:origin.occurredAt.toISOString(),
      voucherId:source?.postedVoucherId ?? credit?.ledgerVoucherId ?? undefined};
    const entries = movementDetails.get(origin.contractId) ?? [];
    entries.push({...detail,part:'uninvoicedPaid'});
    movementDetails.set(origin.contractId,entries);
    if (reserved>0n) entries.push({...link,part:'uninvoicedPaid',label:'از این مبلغ رزرو شده',amount:String(reserved)});
  }
  for (const contract of contracts) {
    const {id,contractNumber,advance,historyUnavailable,currentFinal} = contract;
    if (historyUnavailable || (currentFinal && (!advance || advance.needsReview))) {
      issues.push(customerName+' · قرارداد '+contractNumber+' · مبلغ یا سابقه خروج در تاریخ گزارش نیاز به بررسی دارد.');
      continue;
    }
    if (!currentFinal || !advance) continue;
    const debts = unpaid.get(id) ?? [];
    const invoices = debts.reduce((sum,row)=>sum+BigInt(row.amount!),0n);
    const remaining = BigInt(advance.awaitingExitRials) - BigInt(advance.designatedRials);
    if (remaining<=0n) continue;
    rows.push({...identity,...contractLink(id),kind:'contract',id,label:'قرارداد '+contractNumber,at:contract.createdAt.toISOString(),
      original:String(advance.grossRials),remaining:String(remaining),goods:String(advance.awaitingExitRials),
      invoicedPaid:String(invoicedPaid.get(id) ?? 0n),invoicedOpen:String(invoices),
      uninvoicedPaid:String(advance.designatedRials),uninvoicedOpen:String(remaining),
      invoices:String(invoices),designated:String(advance.designatedRials),totalOpen:String(invoices+remaining),
      details:[...paidDetails.get(id) ?? [],...debts,...movementDetails.get(id) ?? [],
        ...(pending?.get(id) ?? []).map(label=>({part:'uninvoicedOpen' as const,label}))]});
  }
  const statuses:Record<string,string> = {RECEIVED:'دریافت شده',CLEARED:'وصول شده',DEPOSITED:'در جریان وصول',
    PARTIAL_SETTLED:'بخشی وصول، بخشی پرداخت‌نشده',ENDORSED:'واگذار شده',BOUNCED:'برگشتی',RETURNED:'مسترد شده',CANCELLED:'باطل شده',REPLACED:'جایگزین شده'};
  for (const receipt of receiptById.values()) {
    if (receipt.freeRials<=0n) continue;
    const cheque = receipt.componentKind==='CHECK' || receipt.source.type==='CHECK_INSTRUMENT';
    const check = checks.get(receipt.checkInstrumentId ?? receipt.source.id);
    const status = cheque ? statuses[check?.status ?? ''] ?? 'نیازمند بررسی چک' : undefined;
    const at = receipt.occurredAt.toISOString();
    const details:Detail[] = [{label:'مبلغ مؤثر',amount:String(receipt.effectiveAmountRials),at,voucherId:receipt.postedVoucherId ?? undefined}];
    for (const allocation of receipt.allocations) {
      if (allocation.reversedAt) continue;
      for (const line of allocation.lines) {
        const debt = items.get(line.openItemId);
        const id = debt?.invoiceId ?? debt?.correctionInvoiceId;
        const number = id && (dispatch.get(id)?.number ?? displayText(sales.get(id)));
        details.push({...contractLink(debt?.contractId),label:'تخصیص · '+(number ? 'فاکتور '+number : displayText(debt?.description) ?? 'بدهی'),
          amount:String(line.amountRials),at:allocation.occurredAt.toISOString(),voucherId:allocation.ledgerVoucherId ?? undefined});
      }
    }
    if (receipt.refundedRials) details.push({label:'استرداد',amount:String(receipt.refundedRials)});
    for (const change of receipt.adjustments) details.push({label:'اصلاح دریافت',amount:String(change.deltaRials),
      at:change.occurredAt.toISOString(),voucherId:change.ledgerVoucherId});
    rows.push({...identity,kind:'receipt',id:receipt.id,at,label:receiptName(receipt),status,
      sourceKind:'RECEIPT',description:cheque ? 'ماندهٔ آزاد دریافت چک' : 'ماندهٔ آزاد دریافت مشتری',
      initialReceiptRials:String(receipt.amountRials),original:String(receipt.effectiveAmountRials),remaining:String(receipt.freeRials),allocated:String(receipt.allocatedRials),
      refundable:String(receipt.refundableRials),designated:String(receipt.designatedRials),reserved:String(receipt.reservedRials),details});
  }
  for (const item of items.values()) {
    if (item.kind!=='CREDIT' || item.freeRials<=0n) continue;
    const [sourceKind,label,origin]=creditOrigin(item);
    const at=item.occurredAt.toISOString();
    const link=contractLink(item.contractId);
    const invoiceId=item.invoiceId ?? item.correctionInvoiceId;
    const number=invoiceId && (dispatch.get(invoiceId)?.number ?? displayText(item.invoiceNumber));
    const description=[origin,number && 'فاکتور '+number,link.contractNumber && 'قرارداد '+link.contractNumber,
      displayText(item.description)].filter(Boolean).join(' · ');
    rows.push({...identity,...link,kind:'receipt',sourceKind,id:item.id,at,label,description,
      original:String(item.originalRials),remaining:String(item.freeRials),
      refundable:String(item.refundableRials),designated:String(item.designatedRials),reserved:String(item.reservedRials),
      details:[{...link,label,at,amount:String(item.originalRials),voucherId:item.ledgerVoucherId ?? undefined,invoiceId}]});
  }
  return {rows,issues};
}
