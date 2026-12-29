import type { ReturnGroup } from './projectReturnSettlement';
import { parsePrintNumber, shipmentUnitLabel } from '../documents/dispatch/dispatchPrintLayout';
import { hashAccountingEvidence } from './accountingLedgerFoundation';
import { salesInvoiceDisplayData, type IssuedInvoiceSnapshot } from './salesDispatchInvoice/render';
import type { Prisma } from '@prisma/client';
import { invoiceSourceHash, readIssuedInvoicePrint } from './salesDispatchInvoice/source';

type Movement = {
  id:string; kind:string; label:string; debit:string; credit:string; unpaidRials:string|null;
  invoiceId:string|null; contractId:string|null; voucherId:string|null;
};
type Detail = {label:string; note?:string; length?:string; width?:string; area?:string; rateRials?:string; rateText?:string; unit?:string};
type Expanded<T> = T & {component?:string; details?:Detail[]};
type Posting = {
  id:string; contractId:string; ledgerVoucherId:string;
  frozenPrint?:unknown;
  dispatchInvoice:{id:string; snapshot:unknown; sourceHash:string}|null;
};
type Voucher = {id:string; sourceType:string; sourcePayload:unknown; sourceHash:string};
type SaleEvidence = {
  contractId:string; dispatch:{invoiceId:string};
  assessedLines:{id:string; productRowId:string; netRials:string; taxRials:string}[];
};

// The accounting hash deliberately omits print. Rebuild once per issued
// dispatch from the frozen allocation/pricing bindings, never its cached rows.
export async function statementFrozenPrint(tx: Prisma.TransactionClient, issued: Posting['dispatchInvoice']) {
  if (!issued?.snapshot) return;
  const {number, issuedAt, replacesNumber, pdfLayoutVersion, documentStatus, print, ...source} = issued.snapshot as IssuedInvoiceSnapshot;
  if (invoiceSourceHash(source) !== issued.sourceHash) return;
  return readIssuedInvoicePrint(tx, source);
}

export function statementRate(value:string) {
  const percent = /[%٪]/.test(value);
  const decimal = parsePrintNumber(value.replace(/[%٪]/g,''))?.toFixed();
  if (!decimal) return {};
  const [whole,fraction] = decimal.split('.');
  const rateText = BigInt(whole).toLocaleString('fa-IR') +
    (fraction ? '٫' + fraction.replace(/\d/g,d=>'۰۱۲۳۴۵۶۷۸۹'[+d]) : '') + (percent ? '٪' : '');
  return {rateText,rateRials:percent ? undefined : decimal};
}

function sale<T extends Movement>(movement:T, posting:Posting, voucher:Voucher): Expanded<T>[] {
  const issued = posting.dispatchInvoice;
  const evidence = voucher.sourcePayload as SaleEvidence;
  if (!issued || !posting.frozenPrint || movement.credit !== '0' || movement.debit === '0' || (movement.contractId && movement.contractId !== posting.contractId) ||
      voucher.sourceType !== 'CONTROL_TRANSFER' || voucher.id !== posting.ledgerVoucherId ||
      posting.contractId !== evidence.contractId || evidence.dispatch?.invoiceId !== issued.id) return [movement];
  const snapshot = issued.snapshot as IssuedInvoiceSnapshot;
  const {number, issuedAt, replacesNumber, pdfLayoutVersion, documentStatus, ...source} = snapshot;
  if (invoiceSourceHash(source) !== issued.sourceHash) return [movement];

  // Invoice display amounts already reflect the shipment share, currency and
  // cumulative rounding. Keep the original order even on mixed-contract trips.
  const {groups} = salesInvoiceDisplayData({...snapshot, print:posting.frozenPrint as IssuedInvoiceSnapshot['print'], drivers:[]});
  const byKey = new Map(source.lines.map((line,index)=>[line.key,{line,rows:groups[index].rows}]));
  const details:Detail[] = [];
  const components = new Map<string,bigint>();
  let gross = 0n, discounted = false;
  for (const assessed of evidence.assessedLines) {
    const matched = byKey.get(assessed.id);
    if (!matched || matched.line.productRowId !== assessed.productRowId) return [movement];
    byKey.delete(assessed.id);
    const net = BigInt(assessed.netRials) + BigInt(assessed.taxRials);
    const amounts = matched.rows.map(row=>BigInt(parsePrintNumber(row.total || '')?.toFixed(0) ?? '0'));
    const total = amounts.reduce((sum,value)=>sum+value,0n);
    if (net < 0n || (net && !total)) return [movement];
    const aggregate = matched.rows.length > 1 && !amounts.slice(1).some(Boolean);
    gross += total;
    if (parsePrintNumber(matched.line.discountAmount)?.gt(0)) discounted = true;
    // Distribute only this line's posted value across its priced components.
    // Cumulative shares retain the last rial without another discount entry.
    let cumulative = 0n, previous = 0n;
    for (const [index,row] of matched.rows.entries()) {
      const [rate,unit] = (row.rate ?? '').split(' / ');
      if (![row.description,row.category,row.length,row.width,row.squareMeasurement].every(value=>typeof value === 'string')) return [movement];
      details.push({ label:row.description, note:row.category, length:row.length, width:row.width,
        area:row.squareMeasurement, ...statementRate(rate), unit });
      if (!amounts[index]) continue;
      cumulative += amounts[index];
      const current = (net*cumulative + total/2n)/total;
      const component = aggregate ? 'کالا و خدمات' : index === 0 || row.category === 'سنگ مصرفی' ? 'سنگ'
        : row.category === 'برش' || row.category === 'ابزار' ? row.category : 'سایر خدمات';
      components.set(component,(components.get(component) ?? 0n) + current - previous);
      previous = current;
    }
  }
  const debit = BigInt(movement.debit);
  if ([...components.values()].reduce((sum,value)=>sum+value,0n) !== debit) return [movement];
  if (discounted && gross > debit) details.push({label:'تخفیف فاکتور',note:'پیش از تخفیف ' + gross + ' ریال، تخفیف لحاظ‌شده ' + (gross-debit) + ' ریال'});
  if (components.has('کالا و خدمات') && !components.has('برش') && !components.has('ابزار') && !components.has('سایر خدمات')) return [{...movement,details}];
  return [...components].filter(([,amount])=>amount>0n).map(([component,amount],index)=>({
    ...movement, id:index ? movement.id + ':sale:' + index : movement.id,
    label:movement.label + ' · ' + component, component, debit:String(amount),
    unpaidRials:index ? null : movement.unpaidRials, details:index ? undefined : details,
  }));
}

function returnGroup(voucher:Voucher, profileId:string) {
  if (voucher.sourceType !== 'PROJECT_RETURN' || voucher.sourceHash !== hashAccountingEvidence(voucher.sourcePayload)) return;
  const group = (voucher.sourcePayload as {group?:ReturnGroup}|null)?.group;
  if (group?.profileId === profileId && Array.isArray(group.rows)) return group;
}

export function statementReturnItemIds(vouchers:Voucher[], profileId:string) {
  return vouchers.flatMap(voucher=>returnGroup(voucher,profileId)?.rows.flatMap(row=>
    typeof row?.itemId === 'string' ? [row.itemId] : []) ?? []);
}

export function statementInvoiceMovements<T extends Movement>(
  movements:T[], postings:Posting[], vouchers:Voucher[], profileId:string,
  returnProducts:ReadonlyMap<string,string> = new Map(),
): Expanded<T>[] {
  const byInvoice = new Map(postings.map(row=>[row.id,row]));
  const byVoucher = new Map(vouchers.map(row=>[row.id,row]));
  return movements.flatMap(row=>{
    const voucher = byVoucher.get(row.voucherId ?? '');
    const posting = byInvoice.get(row.invoiceId ?? '');
    if (!voucher) return [row];
    try {
      if (row.kind === 'SALE' && posting && voucher.sourceHash === hashAccountingEvidence(voucher.sourcePayload))
        return sale(row,posting,voucher);
      if (row.kind === 'RETURN') {
        const group = returnGroup(voucher,profileId);
        if (!group || group.amountRials !== row.credit || (row.contractId && group.contractId !== row.contractId)) return [row];
        const details = group.rows.map(item=>({
          label:returnProducts.get(item.itemId) ?? 'مرجوعی سنگ',
          note:item.quantity + ' ' + shipmentUnitLabel(item.unit),
          ...statementRate(item.netRateRials ?? ''), unit:'متر مربع',
        }));
        return [{...row,details}];
      }
    } catch {
      // Malformed historical JSON cannot invalidate a posted account movement.
      return [row];
    }
    return [row];
  });
}
