import * as XLSX from 'xlsx';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';

type Movement = {
  id: string; at: string; debit: string; credit: string; label: string;
  contract: string; project: string; cheque: string; receipt: string; voucher: string;
  voucherId: string | null; contractId: string | null; receiptVoucherId: string | null;
};

export function customerStatement(name: string, movements: Movement[], range: { from?: Date; asOf: Date },
  snapshot?: { at:string; measures:ReturnType<typeof import('./customerMeasures').customerMeasures>; ledgerClosing:string|null }) {
  const from = range.from?.toISOString();
  const asOf = range.asOf.toISOString();
  if (from && from > asOf) throw new AccountingCustomerTreasuryError('INVALID_STATEMENT_RANGE', 'بازه صورتحساب معتبر نیست.', 400);
  let opening = 0n, debit = 0n, credit = 0n;
  const rows: Array<Movement & { balance: string }> = [];
  for (const movement of movements) {
    if (movement.at > asOf) continue;
    if (from && movement.at < from) {
      opening += BigInt(movement.debit) - BigInt(movement.credit);
      continue;
    }
    debit += BigInt(movement.debit);
    credit += BigInt(movement.credit);
    rows.push({ ...movement, balance: String(opening + debit - credit) });
  }
  return { name, from, asOf, snapshot, opening: String(opening), debit: String(debit), credit: String(credit),
    closing: String(opening + debit - credit), rows };
}

type Report = ReturnType<typeof customerStatement>;
const date = (value: string) => new Date(value).toLocaleDateString('fa-IR', { timeZone: 'UTC' });
const side = (amount: string) => BigInt(amount) > 0n ? 'بدهکار' : BigInt(amount) < 0n ? 'بستانکار' : 'تراز';
const columns = ['تاریخ', 'شرح', 'پروژه', 'قرارداد', 'رسید', 'چک', 'سند', 'بدهکار', 'بستانکار', 'مانده', 'وضعیت'];
const values = (row: Report['rows'][number]) => [date(row.at), row.label, row.project, row.contract, row.receipt,
  row.cheque, row.voucher, row.debit, row.credit, row.balance, side(row.balance)];
const summary = (report: Report) => ({
  مشتری: report.name, از: report.from ? date(report.from) : 'ابتدای حساب', تا: date(report.asOf), واحد: 'ریال',
  'مانده اول دوره': report.opening, 'جمع بدهکار': report.debit, 'جمع بستانکار': report.credit,
  'مانده پایان دوره': report.closing, وضعیت: side(report.closing),
  ...(report.snapshot ? { 'مانده دفتر پایان دوره':report.snapshot.ledgerClosing ?? 'نامشخص',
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
  append('خلاصه ریالی', [Object.keys(summary(report)), Object.values(summary(report))]);
  if (report.snapshot) {
    const {at,measures}=report.snapshot;
    append('شاخص‌ها',[['تاریخ گزارش','شاخص','ریال'],...measures.map(row=>[date(at),row.label,row.amountRials ?? 'نیازمند بررسی'])]);
    append('گردش شاخص‌ها',[['شاخص','تاریخ','شرح','ریال','شناسه','گروه رسید','جزء رسید','اعتبار','منشأ','قرارداد','فاکتور','چک','سند'],
      ...measures.flatMap(metric=>metric.rows.map(row=>[metric.label,date(row.at),row.label,row.amountRials,row.id,
        row.groupId ?? '',row.receiptId ?? '',row.creditItemId ?? '',row.originId ?? '',row.contractId ?? '',
        row.invoiceId ?? '',row.checkInstrumentId ?? '',row.voucherId ?? '']))]);
  }
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export function statementHtml(report: Report) {
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const money = (text: string) => BigInt(text).toLocaleString('fa-IR');
  const totals = Object.entries(summary(report)).map(([key, text]) =>
    '<span>' + key + ' <b>' + escape(/^(مانده|جمع)/.test(key) && /^-?\d+$/.test(text) ? money(text) : text) + '</b></span>').join('');
  const measures = report.snapshot?.measures.map(row=>'<span>'+escape(row.label)+' <b>'+
    (row.amountRials===null?'نیازمند بررسی':money(row.amountRials))+'</b></span>').join('');
  const headings = ['تاریخ', 'شرح و مستندات', 'بدهکار', 'بستانکار', 'مانده', 'وضعیت'];
  const lines = report.rows.map(row => {
    const details = Object.entries({ پروژه: row.project, قرارداد: row.contract, رسید: row.receipt, چک: row.cheque, سند: row.voucher })
      .filter(([, value]) => value)
      .map(([key, value]) => '<div>' + key + ' <bdi dir="auto">' + escape(value) + '</bdi></div>').join('');
    const amounts = [row.debit, row.credit, row.balance].map(value =>
      '<td class="amount" dir="ltr">' + money(value) + '</td>').join('');
    return '<tr><td>' + date(row.at) + '</td><td class="description">' + escape(row.label) + details
      + '</td>' + amounts + '<td>' + side(row.balance) + '</td></tr>';
  }).join('');
  return `<!doctype html><html dir="rtl" lang="fa"><meta charset="utf-8"><style>
    @page{size:A4 landscape;margin:12mm}body{font-family:Tahoma,Arial,sans-serif;color:#172b3a}
    table{width:100%;border-collapse:collapse;font-size:11px}th,td{border-bottom:1px solid #d4dce2;padding:8px 6px;text-align:right;white-space:nowrap;vertical-align:top}
    .description{width:40%;white-space:normal;overflow-wrap:anywhere;line-height:1.6}
    .description div{font-size:10px;color:#40576a}.amount{font-variant-numeric:tabular-nums}
    thead{display:table-header-group}
    th,section{background:#edf2f5}tr{break-inside:avoid}h1{font-size:20px}section{padding:10px;margin-bottom:16px}
    span{display:inline-block;max-width:95%;overflow-wrap:anywhere;margin:5px 10px;font-size:13px}span b{unicode-bidi:isolate}p{font-size:11px}
    </style><h1>صورتحساب مشتری</h1><section>${totals}</section>
    ${report.snapshot ? '<h2>شاخص‌ها در '+date(report.snapshot.at)+' (ریال)</h2><section>'+measures+'</section>' : ''}
    <table><thead><tr>${headings.map(text => '<th>' + text + '</th>').join('')}</tr></thead><tbody>${lines}</tbody></table>
    <p>تخصیص و برگشت تخصیص، خالص مانده را تغییر نمی‌دهند.</p></html>`;
}
