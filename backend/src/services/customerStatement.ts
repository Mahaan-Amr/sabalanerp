import * as XLSX from 'xlsx';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';

const categories: Record<string,string> = {
  DISCOUNT:'تخفیف تسویه', SALE:'فروش', RETURN:'برگشت فروش', RECEIPT:'دریافت', REFUND:'استرداد', CORRECTION:'اصلاح', TRANSFER:'انتقال اعتبار', UNPAID:'تسویه‌نشده',
};
const normalize = (text: string) => text.trim().toLowerCase().replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) % 16));

type Movement = {
  kind?: string; invoiceId?: string|null; dispatchNumber?: string; unpaidRials?: string|null; invoiceNumber?:string;
  id: string; at: string; debit: string; credit: string; label: string;
  contract: string; project: string; cheque: string; receipt: string; voucher: string;
  voucherId: string | null; contractId: string | null; receiptVoucherId: string | null;
};

export function statementPeriodEnd({asOf,through}:{asOf:Date;through?:Date}) {
  return through && through < asOf ? through : asOf;
}

export function customerStatement(name: string, movements: Movement[], range: { from?: Date; asOf: Date; kind?:string; search?:string },
  snapshot?: { commercial?: NonNullable<Awaited<ReturnType<typeof import('./customerReconciliation').readCustomerReconciliation>>>['commercial'];
    at:string; measures:ReturnType<typeof import('./customerMeasures').customerMeasures>; ledgerClosing:string|null }) {
  const from = range.from?.toISOString();
  const asOf = range.asOf.toISOString();
  if (from && from > asOf) throw new AccountingCustomerTreasuryError('INVALID_STATEMENT_RANGE', 'بازه صورتحساب معتبر نیست.', 400);
  const search = normalize(range.search ?? '');
  let net = 0n;
  let opening = 0n, debit = 0n, credit = 0n;
  const rows: Array<Movement & { balance: string }> = [];
  for (const movement of movements) {
    if (movement.at > asOf || BigInt(movement.debit) === BigInt(movement.credit)) continue;
    if (from && movement.at < from) {
      opening += BigInt(movement.debit) - BigInt(movement.credit);
      continue;
    }
    net += BigInt(movement.debit) - BigInt(movement.credit);
    if (range.kind === 'UNPAID' ? BigInt(movement.unpaidRials ?? '0') <= 0n :
        range.kind && range.kind !== movement.kind) continue;
    if (search && ![movement.contract, movement.dispatchNumber, movement.invoiceNumber, movement.label]
        .some(value => value && normalize(value).includes(search))) continue;
    debit += BigInt(movement.debit);
    credit += BigInt(movement.credit);
    rows.push({ ...movement, balance: String(opening + net) });
  }
  return { name, filter: categories[range.kind ?? ''] ?? 'همه', search, from, asOf, snapshot, opening: String(opening), debit: String(debit), credit: String(credit),
    closing: String(opening + net), rows };
}

type Report = ReturnType<typeof customerStatement>;
const date = (value: string) => new Date(value).toLocaleDateString('fa-IR', { timeZone: 'UTC' });
const side = (amount: string) => BigInt(amount) > 0n ? 'بدهکار' : BigInt(amount) < 0n ? 'بستانکار' : 'تسویه';
const money = (text: string) => {
  const value = BigInt(text);
  const absolute = value < 0n ? -value : value;
  return (value < 0n ? '−' : '') + (absolute / 10n).toLocaleString('fa-IR')
    + (absolute % 10n ? '٫' + (absolute % 10n).toLocaleString('fa-IR') : '');
};
const magnitude = (value:string) => money(value.replace(/^-/, ''));
const columns = ['تاریخ', 'شرح', 'پروژه', 'قرارداد', 'رسید', 'چک', 'سند', 'بدهکار', 'بستانکار', 'مانده', 'وضعیت', 'فاکتور خروج', 'تسویه‌نشده'];
const values = (row: Report['rows'][number]) => [date(row.at), row.label, row.project, row.contract, row.receipt,
  row.cheque, row.voucher, money(row.debit), money(row.credit), magnitude(row.balance), side(row.balance), row.dispatchNumber ?? '', row.unpaidRials == null ? '' : money(row.unpaidRials)];
function commercialWarning(report: Report): Record<string, string> {
  const count = report.snapshot?.commercial?.filter(row => row.flags.length || row.status !== 'EXACT').length;
  return count ? { 'سوابق تجاری': count.toLocaleString('fa-IR') + ' سابقه تجاری نیازمند بررسی' } : {};
}
const summary = (report: Report) => ({
  مشتری: report.name, از: report.from ? date(report.from) : 'ابتدای حساب', تا: date(report.asOf), واحد: 'تومان', فیلتر: report.filter, جستجو:report.search,
  'مانده اول دوره': magnitude(report.opening), 'وضعیت اول دوره': side(report.opening), 'جمع بدهکار': money(report.debit), 'جمع بستانکار': money(report.credit),
  'مانده پایان دوره': magnitude(report.closing), وضعیت: side(report.closing),
  ...commercialWarning(report),
  ...(report.snapshot ? { 'مانده دفتر پایان دوره':report.snapshot.ledgerClosing === null ? 'نامشخص' : magnitude(report.snapshot.ledgerClosing),
    'وضعیت دفتر':report.snapshot.ledgerClosing === null ? 'نامشخص' : side(report.snapshot.ledgerClosing),
    'تطبیق دفتر': report.snapshot.ledgerClosing===report.closing ? 'منطبق' : 'نیازمند بررسی' } : {}),
});

export function statementWorkbook(report: Report) {
  const book = XLSX.utils.book_new();
  function append(name: string, rows: string[][]) {
    const sheet = XLSX.utils.aoa_to_sheet(rows.map(row => row.map(text =>
      /^\s*[=+@-]/.test(text) && !/^-\d+$/.test(text) ? "'" + text : text)));
    sheet['!cols'] = rows[0].map((_, i) => ({ wch: rows.reduce((max, row) => Math.max(max, Math.min(60, row[i].length + 4)), 18) }));
    XLSX.utils.book_append_sheet(book, sheet, name);
  }
  append('صورتحساب مشتری', [columns, ...report.rows.map(values)]);
  append('خلاصه تومانی', [Object.keys(summary(report)), Object.values(summary(report))]);
  if (report.snapshot) {
    const {at,measures}=report.snapshot;
    append('شاخص‌ها',[['تاریخ گزارش','شاخص','تومان','ریال'],...measures.map(row=>[date(at),row.label,row.amountRials === null ? 'نیازمند بررسی' : money(row.amountRials),row.amountRials ?? 'نیازمند بررسی'])]);
    append('گردش شاخص‌ها',[['شاخص','تاریخ','شرح','تومان','ریال','شناسه','گروه رسید','جزء رسید','اعتبار','منشأ','قرارداد','فاکتور','چک','سند'],
      ...measures.flatMap(metric=>metric.rows.map(row=>[metric.label,date(row.at),row.label,money(row.amountRials),row.amountRials,row.id,
        row.groupId ?? '',row.receiptId ?? '',row.creditItemId ?? '',row.originId ?? '',row.contractId ?? '',
        row.invoiceId ?? '',row.checkInstrumentId ?? '',row.voucherId ?? '']))]);
  }
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export function statementHtml(report: Report) {
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const totals = Object.entries(summary(report)).map(([key, text]) =>
    '<span>' + key + ' <b>' + escape(text) + '</b></span>').join('');
  const measures = report.snapshot?.measures.map(row=>'<span>'+escape(row.label)+' <b>'+
    (row.amountRials===null?'نیازمند بررسی':money(row.amountRials))+'</b></span>').join('');
  const headings = ['تاریخ', 'شرح و مستندات', 'بدهکار', 'بستانکار', 'مانده', 'وضعیت'];
  const lines = report.rows.map(row => {
    const details = Object.entries({ پروژه: row.project, قرارداد: row.contract, رسید: row.receipt, چک: row.cheque, سند: row.voucher, 'فاکتور خروج':row.dispatchNumber ?? '', 'تسویه‌نشده':row.unpaidRials == null ? '' : money(row.unpaidRials) })
      .filter(([, value]) => value)
      .map(([key, value]) => '<div>' + key + ' <bdi dir="auto">' + escape(value) + '</bdi></div>').join('');
    const amounts = [row.debit, row.credit, row.balance.replace(/^-/, '')].map(value =>
      '<td class="amount" dir="ltr">' + money(value) + '</td>').join('');
    return '<tr><td>' + date(row.at) + '</td><td class="description">' + escape(row.label) + details
      + '</td>' + amounts + '<td class="' + (BigInt(row.balance)>0n ? 'debt' : BigInt(row.balance)<0n ? 'credit' : '') + '">' + side(row.balance) + '</td></tr>';
  }).join('');
  return `<!doctype html><html dir="rtl" lang="fa"><meta charset="utf-8"><style>
    @page{size:A4 landscape;margin:12mm}body{font-family:Tahoma,Arial,sans-serif;color:#172b3a}
    table{width:100%;border-collapse:collapse;font-size:11px}th,td{border-bottom:1px solid #d4dce2;padding:8px 6px;text-align:right;white-space:nowrap;vertical-align:top}
    .debt{color:#962b38}.credit{color:#136545}
    .description{width:40%;white-space:normal;overflow-wrap:anywhere;line-height:1.6}
    .description div{font-size:10px;color:#40576a}.amount{font-variant-numeric:tabular-nums}
    thead{display:table-header-group}
    th,section{background:#edf2f5}tr{break-inside:avoid}h1{font-size:20px}section{padding:10px;margin-bottom:16px}
    span{display:inline-block;max-width:95%;overflow-wrap:anywhere;margin:5px 10px;font-size:13px}span b{unicode-bidi:isolate}p{font-size:11px}
    </style><h1>صورتحساب مشتری</h1><section>${totals}</section>
    ${report.snapshot ? '<h2>شاخص‌ها در '+date(report.snapshot.at)+' (تومان)</h2><section>'+measures+'</section>' : ''}
    <table><thead><tr>${headings.map(text => '<th>' + text + '</th>').join('')}</tr></thead><tbody>${lines}</tbody></table>
    <p>جمع‌ها برای ردیف‌های انتخاب‌شده و مانده‌ها برای کل حساب هستند.</p></html>`;
}

export function statementInvoiceLinks(
  invoices: Array<{id:string; number:string; referenceInvoiceId:string|null; dispatchInvoice:{number:bigint}|null}>,
  items: Array<{id:string; invoiceId:string|null; sourceKind:string; discountInvoiceId?:string|null; correctionInvoiceId?:string|null}>,
  settlements: Array<{creditItemId:string; lines:Array<{openItemId:string}>}>,
) {
  const byInvoice = new Map(invoices.map(invoice => [invoice.id,invoice]));
  const byItem = new Map(items.map(item => [item.id,item]));
  const reversedCredits = new Map(settlements.flatMap(link =>
    link.lines.map(line => [line.openItemId,link.creditItemId] as const)));
  const related = new Map<string,string[]>();
  const links = new Map<string,{relatedItemIds?:string[]; kind:string; invoiceId:string|null; invoiceNumber:string; dispatchNumber:string}>();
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
    links.set(item.id,{ kind, invoiceId:original?.id ?? null,
      invoiceNumber:original?.number ?? '', dispatchNumber:original?.dispatchInvoice?.number.toString() ?? '' });
  }
  for (const link of links.values()) {
    if (link.kind==='SALE' && link.invoiceId) link.relatedItemIds=related.get(link.invoiceId);
  }
  return links;
}
