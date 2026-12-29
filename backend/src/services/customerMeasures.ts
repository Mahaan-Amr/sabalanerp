type Link = string | null;
type Entry = { id: string; at: Date; label: string; amountRials: bigint; receiptId?: Link; groupId?: Link;
  contractId?: Link; invoiceId?: Link; originId?: Link; voucherId?: Link; creditItemId?: Link; checkInstrumentId?: Link };
type Source = { id: string; occurredAt: Date; freeRials: bigint; contractId?: Link; checkInstrumentId?: Link };
type Account = {
  receipts: (Source & { receiptGroupId?: Link; sourceParentId?: Link; componentKind?: Link; postedVoucherId?: Link;
    effectiveAmountRials: bigint; source?: { type: string; id: string }; payerName?: string })[];
  activityItems: (Source & { invoiceId: Link; correctionInvoiceId?: Link; discountInvoiceId?: Link; invoiceNumber: string; kind: string; dueAt: Date;
    sourceKind: string; ledgerVoucherId: Link; originalRials: bigint; remainingRials: bigint })[];
  advanceMovements: { id: string; receiptId?: Link; contractId: string; invoiceId: Link; originId: Link;
    occurredAt: Date; creditItemId?: Link; reason: string; deltaRials: bigint; reservedDeltaRials: bigint }[];
};
type Check = { id: string; serialNumber: string; status: string; direction: string; dueAt: Date;
  amountRials: bigint; clearedRials: bigint; unpaidRials: bigint; replacedRials: bigint };
type Contract = { historyUnavailable?: boolean; id: string; contractNumber: string; createdAt: Date; advance?: {
  grossRials: bigint; awaitingExitRials: bigint; needsReview: boolean } };

const kinds: Record<string,string> = { CASH:'نقد', BANK:'واریز بانکی', CARD:'کارت', CHECK:'چک' };

// The inputs already reflect the report cutoff. Each column has its own additive detail.
// A resolved parent remains in the statement only. Its effective components live in receipts.
export function customerMeasures(account: Account | null, contracts: Contract[], checks: Check[], ledger: Entry[] | null, asOf: Date) {
  function measure(key: string, label: string, entries: Entry[], unavailable = false) {
    const rows = entries.sort((a,b) => a.at.getTime()-b.at.getTime() || a.id.localeCompare(b.id))
      .map(row => ({ ...row, at: row.at.toISOString(), amountRials: String(row.amountRials) }));
    return { key, label, amountRials: unavailable ? null : String(entries.reduce((sum,row)=>sum+row.amountRials,0n)), rows };
  }
  const missingHistory = contracts.some(row => row.historyUnavailable);
  const finalized = contracts.flatMap(row => row.advance ? [{ id: row.id, contractId: row.id,
    at: row.createdAt, label: row.contractNumber, amountRials: row.advance.grossRials, advance: row.advance }] : []);
  const numbers = new Map(contracts.map(row=>[row.id,row.contractNumber]));
  const items = (account?.activityItems ?? []).map(item => ({ item, ref: { id:item.id, at:item.occurredAt,
    label:item.invoiceNumber, contractId:item.contractId, invoiceId:item.invoiceId ?? item.correctionInvoiceId ?? item.discountInvoiceId,
    voucherId:item.ledgerVoucherId, checkInstrumentId:item.checkInstrumentId } }));
  const discounts=items.filter(({item})=>['DISCOUNT','REVERSE_DISCOUNT','SETTLEMENT_DISCOUNT','SETTLEMENT_DISCOUNT_REVERSAL'].includes(item.sourceKind));
  const invoices = items.filter(({item,ref})=>ref.invoiceId && ['SALE','DISPATCH_CORRECTION'].includes(item.sourceKind));
  const sourceVouchers = new Map([
    ...(account?.receipts ?? []).map(row=>[row.id,row.postedVoucherId] as const),
    ...items.map(({item})=>[item.id,item.ledgerVoucherId] as const),
  ]);
  const history = (account?.advanceMovements ?? []).map(row=>({row, ref:{id:row.id, at:row.occurredAt,
    label:[numbers.get(row.contractId),row.reason].filter(Boolean).join(' · '), contractId:row.contractId,
    voucherId:sourceVouchers.get(row.receiptId ?? row.creditItemId ?? ''),
    receiptId:row.receiptId, creditItemId:row.creditItemId, invoiceId:row.invoiceId, originId:row.originId ?? row.id }}));
  const byId = new Map(checks.map(check=>[check.id,check]));
  const receipts = (account?.receipts ?? []).map(row=>{
    const checkInstrumentId = row.checkInstrumentId ?? (row.source?.type==='CHECK_INSTRUMENT' ? row.source.id : null);
    const check = checkInstrumentId && byId.get(checkInstrumentId);
    // Unused dishonoured funds were adjusted in treasury. Consumed funds instead
    // created an obligation. Remove both once, even after the obligation is paid.
    const amountRials = check ? check.status==='CANCELLED' ? 0n :
      check.amountRials-check.unpaidRials-check.replacedRials : row.effectiveAmountRials;
    return { row, ref:{id:row.id, at:row.occurredAt, receiptId:row.id, voucherId:row.postedVoucherId,
      groupId:row.sourceParentId ?? row.receiptGroupId ?? row.id, checkInstrumentId, amountRials,
      label:[kinds[row.componentKind ?? ''] ?? 'دریافت',row.payerName,check && check.serialNumber].filter(Boolean).join(' · ')} };
  });
  return [
    measure('finalized','قراردادهای قطعی',finalized.map(({advance,...row})=>row),missingHistory),
    measure('awaitingExit','در انتظار خروج',finalized.filter(row=>!row.advance.needsReview)
      .map(({advance,...row})=>({...row,amountRials:advance.awaitingExitRials})),missingHistory || finalized.some(row=>row.advance.needsReview)),
    measure('invoiced','فاکتورهای فروش',invoices.map(({item,ref})=>({...ref,amountRials:item.kind==='CREDIT'?-item.originalRials:item.originalRials}))),
    ...(discounts.length ? [measure('discounts','خالص تخفیفات تسویه',discounts.map(({item,ref})=>({
      ...ref,amountRials:item.kind==='CREDIT'?item.originalRials:-item.originalRials,
    })))] : []),
    measure('outstanding','مانده فاکتورها',invoices.filter(({item})=>item.kind==='RECEIVABLE')
      .map(({item,ref})=>({...ref,amountRials:item.remainingRials}))),
    measure('designated','پیش‌دریافت اختصاص‌یافته',history.filter(({row})=>row.deltaRials!==0n).map(({row,ref})=>({...ref,amountRials:row.deltaRials}))),
    measure('free','اعتبار آزاد',[...receipts.map(({row,ref})=>({...ref,amountRials:row.freeRials})),
      ...items.filter(({item})=>item.kind==='CREDIT').map(({item,ref})=>({...ref,creditItemId:item.id,amountRials:item.freeRials}))]),
    measure('uncollected','چک‌های وصول‌نشده',checks.filter(row=>['INBOUND','RECEIVABLE'].includes(row.direction) && row.status!=='CANCELLED')
      .map(row=>({id:row.id,at:row.dueAt,label:'سررسید چک '+row.serialNumber,checkInstrumentId:row.id,
        amountRials:row.amountRials-row.clearedRials-row.unpaidRials-row.replacedRials}))),
    measure('overdue','تعهدات معوق و برگشتی',items.filter(({item})=>item.kind==='RECEIVABLE' &&
      (item.sourceKind==='BOUNCED_CHECK' || item.dueAt<asOf)).map(({item,ref})=>({...ref,amountRials:item.remainingRials}))),
    measure('net','مانده خالص دفتر',ledger ?? [],!ledger),
    measure('receipts','مجموع دریافت‌ها',receipts.map(({ref})=>ref)),
    measure('reserved','مبلغ رزروشده',history.filter(({row})=>row.reservedDeltaRials!==0n).map(({row,ref})=>({...ref,amountRials:row.reservedDeltaRials}))),
  ];
}
