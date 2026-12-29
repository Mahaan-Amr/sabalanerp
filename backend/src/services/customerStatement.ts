import { statementRate } from './customerStatementSales';
import * as XLSX from 'xlsx';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';

const categories: Record<string,string> = {
  DISCOUNT:'تخفیف', SALE:'فروش', RETURN:'برگشت فروش', RECEIPT:'دریافت', REFUND:'استرداد', CORRECTION:'اصلاح', TRANSFER:'انتقال اعتبار', UNPAID:'تسویه‌نشده',
};
const normalize = (text: string) => text.trim().toLowerCase().replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) % 16));

function publicReference(value:string, dispatch?:string) {
  return value.replace(/\bTRIP-([0-9]+)-[0-9]+\b/gi,(_,number)=>'فاکتور خروج '+(dispatch || number))
    .replace(/\b(?:ACC-|TRIP-)?(?:\d{4}-)?[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi,'').trim();
}

export type StatementFilters = {
  direction?:string; contracts?:string; project?:string; dispatch?:string; document?:string; detailed?:boolean;
};
type Movement = {
  component?:string;
  details?: {label:string;note?:string;length?:string;width?:string;area?:string;rateRials?:string;rateText?:string;unit?:string}[];
  kind?: string; invoiceId?: string|null; dispatchNumber?: string; unpaidRials?: string|null; invoiceNumber?:string;
  id: string; at: string; debit: string; credit: string; label: string;
  contract: string; project: string; cheque: string; receipt: string; voucher: string;
  voucherId: string | null; contractId: string | null; receiptVoucherId: string | null;
};

export function statementPeriodEnd({asOf,through}:{asOf:Date;through?:Date}) {
  return through && through < asOf ? through : asOf;
}

export function customerStatement(name: string, movements: Movement[], range: StatementFilters & { from?: Date; asOf: Date; kind?:string; search?:string },
  snapshot?: { accountCode?:string; commercial?: NonNullable<Awaited<ReturnType<typeof import('./customerReconciliation').readCustomerReconciliation>>>['commercial'];
    at:string; measures:ReturnType<typeof import('./customerMeasures').customerMeasures>; ledgerClosing:string|null }) {
  const from = range.from?.toISOString();
  const asOf = range.asOf.toISOString();
  if (from && from > asOf) throw new AccountingCustomerTreasuryError('INVALID_STATEMENT_RANGE', 'بازه صورتحساب معتبر نیست.', 400);
  const search = normalize(range.search ?? '');
  const contracts = new Set(range.contracts?.split(',').filter(Boolean));
  const options = new Map<string,string>();
  const projects = new Set<string>();
  const filters = [range.direction==='debit'?'بدهکار':range.direction==='credit'?'بستانکار':'',range.project,
    range.dispatch && 'فاکتور '+range.dispatch,range.document && 'سند '+range.document];
  const unpaid = new Set(movements.filter(row=>BigInt(row.unpaidRials ?? '0')>0n).map(row=>row.id.replace(/:sale:\d+$/,'')));
  const saleId = (id:string) => id.replace(/:sale:\d+$/, '');
  const componentQuery = ['سنگ','برش','ابزار','سایر خدمات','کالا و خدمات'].includes(search);
  const matchingDetails = new Set(search ? movements.filter(row=>row.details?.some(line=>
    [line.label,line.note].some(value=>value && normalize(value).includes(search)))).map(row=>saleId(row.id)) : []);
  let net = 0n;
  let opening = 0n, debit = 0n, credit = 0n;
  const rows: Array<Movement & { balance: string }> = [];
  for (const raw of movements) {
    const movement = {...raw,label:publicReference(raw.label,raw.dispatchNumber),
      voucher:publicReference(raw.voucher),receipt:publicReference(raw.receipt),
      invoiceNumber:raw.invoiceNumber && publicReference(raw.invoiceNumber,raw.dispatchNumber)};
    if (movement.at > asOf || BigInt(movement.debit) === BigInt(movement.credit)) continue;
    if (from && movement.at < from) {
      opening += BigInt(movement.debit) - BigInt(movement.credit);
      continue;
    }
    net += BigInt(movement.debit) - BigInt(movement.credit);
    if (movement.contractId) options.set(movement.contractId, movement.contract);
    if (movement.project) projects.add(movement.project);
    if (contracts.size && !contracts.has(movement.contractId ?? '')) continue;
    if (range.direction === 'debit' && !BigInt(movement.debit)) continue;
    if (range.direction === 'credit' && !BigInt(movement.credit)) continue;
    if (range.project && movement.project !== range.project) continue;
    if (range.dispatch && normalize(movement.dispatchNumber || '') !== normalize(range.dispatch)) continue;
    if (range.document && normalize(movement.voucher) !== normalize(range.document)) continue;
    if (range.kind === 'UNPAID' ? !unpaid.has(movement.id.replace(/:sale:\d+$/,'')) :
        range.kind && range.kind !== movement.kind) continue;
    if (search && componentQuery && movement.component) {
      if (movement.component !== search) continue;
    } else if (search && !matchingDetails.has(saleId(movement.id)) && ![movement.contract, movement.dispatchNumber, movement.invoiceNumber, movement.label, movement.voucher, movement.project, movement.cheque, movement.component]
        .some(value => value && normalize(value).includes(search))) continue;
    debit += BigInt(movement.debit);
    credit += BigInt(movement.credit);
    rows.push({ ...movement, balance: String(opening + net) });
  }
  if (contracts.size) filters.push('قرارداد '+Array.from(contracts,id=>options.get(id) || '—').join('، '));
  return { name, detailed:!!range.detailed, contracts:Array.from(options,([id,label])=>({id,label})), projects:[...projects],
    filter:[categories[range.kind ?? ''] ?? 'همه',...filters].filter(Boolean).join(' · '), search, from, asOf, snapshot, opening: String(opening), debit: String(debit), credit: String(credit),
    closing: String(opening + net), rows };
}

type Report = ReturnType<typeof customerStatement>;
const date = (value: string) => new Date(value).toLocaleDateString('fa-IR', { timeZone: 'UTC' });
const side = (amount: string) => BigInt(amount) > 0n ? 'بدهکار' : BigInt(amount) < 0n ? 'بستانکار' : 'تسویه';
const money = (text:string) => BigInt(text).toLocaleString('fa-IR');
const magnitude = (value:string) => money(value.replace(/^-/, ''));
const columns = ['تاریخ', 'شرح', 'پروژه', 'قرارداد', 'رسید', 'چک', 'سند', 'بدهکار', 'بستانکار', 'مانده', 'وضعیت', 'فاکتور خروج', 'تسویه‌نشده'];
const values = (row: Report['rows'][number]) => [date(row.at), row.label, row.project, row.contract, row.receipt,
  row.cheque, row.voucher, money(row.debit), money(row.credit), magnitude(row.balance), side(row.balance), row.dispatchNumber ?? '', row.unpaidRials == null ? '' : money(row.unpaidRials)];
function commercialWarning(report: Report): Record<string, string> {
  const count = report.snapshot?.commercial?.filter(row => row.flags.length || row.status !== 'EXACT').length;
  return count ? { 'سوابق تجاری': count.toLocaleString('fa-IR') + ' سابقه تجاری نیازمند بررسی' } : {};
}
const summary = (report: Report) => ({
  مشتری: report.name, "کد حساب": report.snapshot?.accountCode || "—", از: report.from ? date(report.from) : 'ابتدای حساب', تا: date(report.asOf), واحد: 'ریال', 'تاریخ چاپ':new Date().toLocaleDateString('fa-IR',{timeZone:'Asia/Tehran'}), فیلتر: report.filter, جستجو:report.search,
  'مانده اول دوره': magnitude(report.opening), 'وضعیت اول دوره': side(report.opening), 'جمع بدهکار': money(report.debit), 'جمع بستانکار': money(report.credit),
  'مانده پایان دوره': magnitude(report.closing), وضعیت: side(report.closing),
  ...commercialWarning(report),
  ...(report.snapshot ? { 'مانده دفتر پایان دوره':report.snapshot.ledgerClosing === null ? 'نامشخص' : magnitude(report.snapshot.ledgerClosing),
    'وضعیت دفتر':report.snapshot.ledgerClosing === null ? 'نامشخص' : side(report.snapshot.ledgerClosing),
    'تطبیق دفتر': report.snapshot.ledgerClosing===report.closing ? 'منطبق' : 'نیازمند بررسی' } : {}),
});

function detailValues(item:NonNullable<Movement['details']>[number]) {
  return [item.note,item.length,item.width,item.area,item.rateText ?? statementRate(item.rateRials ?? '').rateText,item.unit].map(x=>x ?? '');
}

export function statementWorkbook(report: Report) {
  const book = XLSX.utils.book_new();
  function append(name: string, rows: string[][]) {
    const sheet = XLSX.utils.aoa_to_sheet(rows.map(row => row.map(text =>
      /^\s*[=+@-]/.test(text) && !/^-\d+$/.test(text) ? "'" + text : text)));
    sheet['!cols'] = rows[0].map((_, i) => ({ wch: rows.reduce((max, row) => Math.max(max, Math.min(60, row[i].length + 4)), 18) }));
    XLSX.utils.book_append_sheet(book, sheet, name);
  }
  const extra = ['توضیحات','طول','عرض','مترمربع','فی (ریال)','واحد'];
  const header = [...columns,...(report.detailed ? extra : [])];
  const empty = () => header.map(()=>'');
  const body:string[][] = [];
  if (report.from || report.opening !== '0') {
    const opening = empty();
    opening[1]='مانده انتقالی از قبل'; opening[9]=magnitude(report.opening); opening[10]=side(report.opening);
    body.push(opening);
  }
  for(const row of report.rows) {
    if(report.detailed) for(const item of row.details ?? []) {
      const line=empty();
      line[1]=item.label; line[3]=row.contract; line[11]=row.dispatchNumber ?? '';
      line.splice(columns.length,extra.length,...detailValues(item)); body.push(line);
    }
    const financial=values(row);
    financial[1]=row.component || row.label;
    body.push([...financial,...(report.detailed ? extra.map(()=>'') : [])]);
  }
  const total=empty();
  total[1]='جمع گردش دوره'; total[7]=money(report.debit); total[8]=money(report.credit);
  total[9]=magnitude(report.closing); total[10]=side(report.closing);
  append(report.detailed?'ریزگردش حساب':'گردش حساب', [header,...body,total]);
  append('خلاصه ریالی', [Object.keys(summary(report)), Object.values(summary(report))]);
  if (report.snapshot) {
    const {at,measures}=report.snapshot;
    append('شاخص‌ها',[['تاریخ گزارش','شاخص','ریال'],...measures.map(row=>[date(at),row.label,row.amountRials ?? 'نیازمند بررسی'])]);
    append('گردش شاخص‌ها',[['شاخص','تاریخ','شرح','ریال','شناسه','گروه رسید','جزء رسید','اعتبار','منشأ','قرارداد','فاکتور','چک','سند'],
      ...measures.flatMap(metric=>metric.rows.map(row=>[metric.label,date(row.at),publicReference(row.label),row.amountRials,row.id,
        row.groupId ?? '',row.receiptId ?? '',row.creditItemId ?? '',row.originId ?? '',row.contractId ?? '',
        row.invoiceId ?? '',row.checkInstrumentId ?? '',row.voucherId ?? '']))]);
  }
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export function statementHtml(report: Report) {
  const esc = (s:string) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const fa = (s:string) => esc(s).replace(/[0-9]/g,d=>'۰۱۲۳۴۵۶۷۸۹'[+d]);
  const detailed = report.detailed;
  const title = detailed ? 'ریزگردش حساب' : 'گردش حساب';
  const columns = ['ردیف','تاریخ','سند','شرح',...(detailed ? ['توضیحات','طول','عرض','مترمربع','فی','واحد'] : []),'بدهکار','بستانکار','مانده','تشخیص'];
  const span = columns.length - 4;
  const amount = (s:string) => '<td class="amount" dir="ltr">'+money(s)+'</td>';
  const balance = (s:string) => amount(s.replace(/^-/,'') )+'<td>'+side(s)+'</td>';
  let sequence = 0;
  const index = () => '<td>'+(++sequence).toLocaleString('fa-IR')+'</td>';
  const lines = report.rows.map(row=>{
    const refs = Object.entries({ پروژه:row.project,قرارداد:row.contract,رسید:row.receipt,چک:row.cheque,'فاکتور خروج':row.dispatchNumber,
      'تسویه‌نشده':row.unpaidRials==null?'':money(row.unpaidRials) })
      .filter(([,v])=>v).map(([k,v])=>k+' <bdi dir="auto">'+esc(v!)+'</bdi>').join(' · ');
    const details = detailed ? (row.details ?? []).map(item=>'<tr class="line">'+index()+'<td colspan="2"></td><td>'+fa(item.label)+'</td>'+
      detailValues(item).map(text=>'<td>'+fa(text)+'</td>').join('')+'<td colspan="4"></td></tr>').join('') : '';
    return '<tbody>'+details+'<tr>'+index()+'<td>'+date(row.at)+'</td><td>'+fa(row.voucher || '—')+'</td><td class="desc" colspan="'+(span-3)+'"><b>'+
      fa(row.component || row.label)+'</b><div>'+refs+'</div></td>'+amount(row.debit)+amount(row.credit)+balance(row.balance)+'</tr></tbody>';
  }).join('');
  const metadata=summary(report);
  const info=Object.entries(metadata).filter(([k])=>!['جمع بدهکار','جمع بستانکار','مانده پایان دوره','وضعیت'].includes(k))
    .filter(([,v])=>v).map(([k,v])=>'<span>'+k+' <b>'+esc(v)+'</b></span>').join('');
  return `<!doctype html><html dir="rtl" lang="fa"><meta charset="utf-8"><style>
    @page{size:A4 ${detailed?'landscape':'portrait'}}*{box-sizing:border-box}
    body{margin:0;color:#142330;font:11px/1.6 Vazirmatn,Vazir,Tahoma,Arial,sans-serif}
    article{width:${detailed?279:192}mm;break-after:page}article:last-of-type{break-after:auto}
    h1{font-size:16px;margin:0;border-bottom:2px solid;padding:4px}small{float:left}
    header{padding:5px 0}span{display:inline-block;margin-inline-end:12px;max-width:100%;overflow-wrap:anywhere}
    table{width:100%;border-collapse:collapse;font-size:10px}th,td{border:1px solid #adb8c0;padding:4px;text-align:right;vertical-align:middle}
    th,.total{background:#e8eef2;font-weight:bold}tr,tbody{break-inside:avoid}
    .desc{min-width:36mm;overflow-wrap:anywhere}.desc div,.line{color:#415568;font-size:9px}
    .amount{white-space:nowrap}footer{text-align:left;padding-top:4px}
    </style><article><h1>${title} <small>بازار بزرگ سنگ سبلان</small></h1>
    <header>${info}<div>جمع گردش برای ردیف‌های انتخاب‌شده و مانده برای کل حساب است.</div></header>
    <table><thead><tr>${columns.map(c=>'<th>'+c+'</th>').join('')}</tr></thead>
    ${report.from || report.opening !=='0' ? '<tbody><tr><td colspan="'+(span+2)+'">مانده انتقالی از قبل</td>'+balance(report.opening)+'</tr></tbody>':''}
    ${lines}<tbody><tr class="total"><td colspan="${span}">جمع گردش · مانده پایان دوره</td>${amount(report.debit)+amount(report.credit)+balance(report.closing)}</tr></tbody>
    </table></article><script>
    const first=document.querySelector('article'), body=[...first.querySelectorAll('tbody')];
    for(const group of body) group.remove();
    let page=first,table=first.querySelector('table');
    const limit=${detailed?175:262}*96/25.4;
    function next(){
      const footer=document.createElement('footer');footer.textContent='ادامه دارد';page.append(footer);
      page=first.cloneNode(true);page.querySelector('footer')?.remove();
      table=page.querySelector('table');table.querySelectorAll('tbody').forEach(e=>e.remove());document.body.append(page);
    }
    for(const group of body){
      table.append(group);
      if(page.offsetHeight>limit && table.tBodies.length>1){group.remove();next();table.append(group)}
      if(page.offsetHeight>limit && group.rows.length>1){
        const rows=[...group.rows];group.remove();
        for(const row of rows){
          let part=table.createTBody();part.append(row);
          if(page.offsetHeight>limit && table.tBodies.length>1){part.remove();next();table.append(part)}
        }
      }
    }
    </script></html>`;
}

export function statementInvoiceLinks(
  invoices: Array<{id:string; number:string; referenceInvoiceId:string|null; dispatchInvoice:{number:bigint}|null}>,
  items: Array<{id:string; invoiceId:string|null; sourceKind:string; ledgerVoucherId?:string|null; occurredAt?:Date; description?:string|null; discountInvoiceId?:string|null; correctionInvoiceId?:string|null}>,
  settlements: Array<{creditItemId:string; lines:Array<{openItemId:string}>}>,
  voucherNumbers:ReadonlyMap<string,string> = new Map(),
) {
  const byInvoice = new Map(invoices.map(invoice => [invoice.id,invoice]));
  const byItem = new Map(items.map(item => [item.id,item]));
  const reversedCredits = new Map(settlements.flatMap(link =>
    link.lines.map(line => [line.openItemId,link.creditItemId] as const)));
  const related = new Map<string,string[]>();
  const links = new Map<string,{originalDiscount?:string; relatedItemIds?:string[]; kind:string; invoiceId:string|null; invoiceNumber:string; dispatchNumber:string}>();
  for (const item of items) {
    const reversal = item.sourceKind === 'PROJECT_RETURN_REVERSAL';
    const credit = reversal ? byItem.get(reversedCredits.get(item.id) ?? '') : item;
    const invoice = byInvoice.get(credit?.invoiceId ?? '');
    const original = byInvoice.get(invoice?.referenceInvoiceId ?? item.correctionInvoiceId ?? item.discountInvoiceId ?? '') ?? invoice;
    const kind = item.discountInvoiceId || item.sourceKind === 'REVERSE_DISCOUNT' ? "DISCOUNT" : reversal || item.sourceKind === 'DISPATCH_CORRECTION' || item.sourceKind === 'SET_BALANCE' ? 'CORRECTION'
      : invoice?.referenceInvoiceId || item.sourceKind === 'PROJECT_RETURN' ? 'RETURN'
      : item.sourceKind.startsWith('TRANSFER_') ? 'TRANSFER' : item.sourceKind;
    if (original && (reversal || invoice?.referenceInvoiceId || item.correctionInvoiceId || item.discountInvoiceId)) {
      const ids=related.get(original.id) ?? [];
      ids.push(item.id);
      related.set(original.id,ids);
    }
    const grant = item.sourceKind === 'REVERSE_DISCOUNT' ? byItem.get(reversedCredits.get(item.id) ?? '') : undefined;
    const number = voucherNumbers.get(grant?.ledgerVoucherId ?? '');
    const originalDiscount = grant?.sourceKind === 'DISCOUNT' ? (number ? 'سند تخفیف '+number :
      ['تخفیف اولیه',grant.occurredAt && date(grant.occurredAt.toISOString()),grant.description].filter(Boolean).join(' · ')) : undefined;
    links.set(item.id,{ originalDiscount, kind, invoiceId:original?.id ?? null,
      invoiceNumber:original?.number ?? '', dispatchNumber:original?.dispatchInvoice?.number.toString() ?? '' });
  }
  for (const link of links.values()) {
    if (link.kind==='SALE' && link.invoiceId) link.relatedItemIds=related.get(link.invoiceId);
  }
  return links;
}
