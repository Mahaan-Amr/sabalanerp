import { advanceShares } from './customerAdvanceRelease';
import type { projectCustomerAccountPrisma } from './accountingCustomerTreasuryPrisma';
import type { customerPosition } from './customerPosition';

type Account = Awaited<ReturnType<typeof projectCustomerAccountPrisma>>;
type Contract = Awaited<ReturnType<typeof customerPosition>>['contracts'][number];
type Detail = { openShare?:boolean; label:string; amount?:string; at?:string; contractId?:string; contractNumber?:string; voucherId?:string; invoiceId?:string };
export type BalanceRow = {
  kind:'invoice'|'contract'|'receipt'|'other'|'advance'; id:string; customerId:string; customerName:string;
  label:string; at?:string; contractId?:string; contractNumber?:string; invoiceId?:string; original:string; remaining:string;
  allocated?:string; discount?:string; returned?:string; corrected?:string; credit?:string; goods?:string;
  invoices?:string; designated?:string; reserved?:string; refundable?:string; status?:string; details:Detail[];
};
type Input = {
  customerId:string; customerName:string; account:Account|null; contracts:Contract[];
  dispatch:Map<string,{id:string;number:string}>; checks:Map<string,{serialNumber:string;status:string}>;
};
type Category = 'allocated'|'discount'|'returned'|'corrected'|'credit';
const labels = { allocated:'تخصیص دریافت', discount:'تخفیف', returned:'برگشت از فروش', corrected:'اصلاح فروش', credit:'سایر اعتبارها' };
const displayText = (value:string|null|undefined) => value && !/(?:ACC|TRIP)-/i.test(value) ? value : undefined;
const kinds:Record<string,string> = { CASH:'نقدی', BANK:'واریز بانکی', CARD:'کارت‌خوان', CHECK:'چک' };

export function customerBalanceRows({customerId,customerName,account,contracts,dispatch,checks}:Input) {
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
    const item = items.get(allocation.creditItemId);
    const kind = item?.sourceKind;
    const category = kind==='DISPATCH_CORRECTION' ? 'corrected' : kind==='SETTLEMENT_DISCOUNT' || kind==='DISCOUNT' ? 'discount'
      : kind==='PROJECT_RETURN' || item?.invoiceId ? 'returned' : 'credit';
    record(allocation,category,item?.invoiceId ? displayText(item.invoiceNumber) : undefined);
  }

  // Keep paid shares in a partly open invoice. A separate cheque obligation
  // never changes the original sale or the amount settled by that instrument.
  const groups = new Map<string,Account['activityItems']>();
  const sales = new Map<string,string>();
  for (const item of items.values()) {
    if (item.kind!=='RECEIVABLE') continue;
    const posting = item.invoiceId ?? item.correctionInvoiceId;
    if (posting && item.invoiceId) sales.set(posting,item.invoiceNumber);
    const key = posting ? 'sale:'+(dispatch.get(posting)?.id ?? posting) : 'item:'+item.id;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key,group);
  }
  const unpaid = new Map<string,Detail[]>();
  for (const group of groups.values()) {
    const first = group.find(item=>item.remainingRials>0n);
    if (!first) continue;
    const invoiceId = first.invoiceId ?? first.correctionInvoiceId;
    const doc = invoiceId && dispatch.get(invoiceId);
    const label = invoiceId ? ['فاکتور',doc ? doc.number : displayText(sales.get(invoiceId))].filter(Boolean).join(' ')
      : first.sourceKind==='BOUNCED_CHECK' ? 'چک برگشتی '+(checks.get(first.checkInstrumentId ?? '')?.serialNumber ?? '')
      : displayText(first.description) || 'سایر بدهی‌ها';
    const totals = {original:0n,remaining:0n,allocated:0n,discount:0n,returned:0n,corrected:0n,credit:0n};
    const details:Detail[] = [];
    for (const item of group) {
      const link = {...contractLink(item.contractId),invoiceId:item.invoiceId ?? item.correctionInvoiceId};
      const correction = Boolean(item.correctionInvoiceId);
      totals[correction?'corrected':'original'] += item.originalRials;
      totals.remaining += item.remainingRials;
      details.push({...link,label:correction ? labels.corrected : invoiceId ? 'سهم فاکتور' : label,
        amount:String(item.originalRials),at:item.occurredAt.toISOString(),voucherId:item.ledgerVoucherId ?? undefined});
      for (const {category,value,detail} of settlements.get(item.id) ?? []) {
        totals[category] += category==='corrected' ? -value : value;
        details.push({...link,...detail});
      }
      if (invoiceId && item.contractId) {
        const share = {...link,openShare:item.remainingRials>0n,label:'مانده '+label,amount:String(item.remainingRials),at:item.occurredAt.toISOString()};
        details.push(share);
        const debts = unpaid.get(item.contractId) ?? [];
        if (item.remainingRials>0n) debts.push(share);
        unpaid.set(item.contractId,debts);
      }
    }
    const original = group.find(item=>item.invoiceId) ?? first;
    rows.push({...identity,kind:invoiceId?'invoice':'other',id:doc ? doc.id : invoiceId ?? first.id,label,
      invoiceId, ...contractLink(first.contractId),at:original.occurredAt.toISOString(),details,
      original:String(totals.original),remaining:String(totals.remaining),allocated:String(totals.allocated),
      corrected:String(totals.corrected),discount:String(totals.discount),returned:String(totals.returned),credit:String(totals.credit)});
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
    entries.push(detail);
    movementDetails.set(origin.contractId,entries);
    rows.push({...identity,...link,kind:'advance',id:origin.id,label:'پیش‌دریافت · '+label,at:detail.at,
      original:String(origin.deltaRials),remaining:String(remaining),reserved:String(reserved),
      details:[detail,{label:'قابل آزادسازی',amount:String(remaining-reserved)}]});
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
    const remaining = advance.awaitingExitRials + invoices - advance.designatedRials;
    if (remaining<=0n) continue;
    rows.push({...identity,...contractLink(id),kind:'contract',id,label:'قرارداد '+contractNumber,at:contract.createdAt.toISOString(),
      original:String(advance.grossRials),remaining:String(remaining),goods:String(advance.awaitingExitRials),
      invoices:String(invoices),designated:String(advance.designatedRials),details:[...debts,...movementDetails.get(id) ?? []]});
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
      original:String(receipt.effectiveAmountRials),remaining:String(receipt.freeRials),allocated:String(receipt.allocatedRials),
      refundable:String(receipt.refundableRials),designated:String(receipt.designatedRials),reserved:String(receipt.reservedRials),details});
  }
  return {rows,issues};
}
