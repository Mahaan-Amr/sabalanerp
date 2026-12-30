import * as XLSX from 'xlsx';
import type { BalanceRow } from './customerBalances';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';

type Selection={customerId:string;kind:string;id:string;remaining:string};
const key=(r:Selection)=>JSON.stringify([r.customerId,r.kind,r.id]);
const headings={invoice:'فاکتورهای تسویه‌نشده',contract:'قراردادهای تسویه‌نشده',receipt:'مبالغ باز تخصیص‌نیافته'};
const labels={original:'مبلغ کل',allocated:'تخصیص از دریافت',credit:'اعتبار',discount:'تخفیف',invoicedPaid:'فاکتورشده تسویه‌شده',invoicedOpen:'فاکتورشده باز',uninvoicedPaid:'فاکتورنشده تسویه‌شده',designated:'پیش‌دریافت مصرف‌نشده',reserved:'رزرو',totalOpen:'مانده کل قرارداد',refundable:'قابل استرداد',remaining:'مانده'};
const date=(at?:string|Date)=>at ? new Date(at).toLocaleDateString('fa-IR',{timeZone:'Asia/Tehran'}):'';
const money=(value?:string)=>value==null?'':value.replace('-','').length>15?value:Number(value);

export function selectBalanceRows(selected:Selection[],available:BalanceRow[]){
  const map=new Map(available.map(r=>[key(r),r]));
  return selected.map(item=>{
    const row=map.get(key(item));
    if(!row || row.kind!==selected[0].kind || row.remaining!==item.remaining)
      throw new AccountingCustomerTreasuryError('BALANCE_CHANGED','مانده تغییر کرده است. گزارش را به‌روز کنید.',409);
    map.delete(key(item));
    return row;
  });
}

function table(rows:BalanceRow[],at:Date){
  const title=headings[rows[0].kind]+' · '+date(at)+' · ریال';
  const pool=rows[0].kind==='receipt';
  const columns=(Object.keys(labels) as (keyof typeof labels)[]).filter(field=>
    !(rows[0].kind==='contract' && field==='designated') && rows.some(row=>row[field]!=null));
  const header=['مشتری','شرح',...(pool?['توضیح منشأ']:[]),'تاریخ','وضعیت',
    ...columns.map(k=>k==='remaining' && rows[0].kind==='contract'?'فاکتورنشده باز':labels[k])];
  const body=rows.map(row=>[row.customerName,row.label,...(pool?[row.description??'']:[]),date(row.at),row.status??'',...columns.map(k=>money(row[k]))]);
  const total=(label:string,selected:BalanceRow[])=>[label,...Array(header.length-2).fill(''),
    money(String(selected.reduce((sum,row)=>sum+BigInt(row.remaining),0n)))];
  const footer=[total('جمع مانده',rows)];
  if(pool) footer.unshift(total('جمع دریافت‌های باز',rows.filter(row=>row.sourceKind==='RECEIPT')));
  return {title,header,body,footer};
}

export function balanceWorkbook(rows:BalanceRow[],at:Date){
  const {title,header,body,footer}=table(rows,at);
  const book=XLSX.utils.book_new();
  book.Workbook={Views:[{RTL:true}]};
  const sheets=[
    {name:'مانده‌ها',values:[[title],header,...body,...footer]},
    {name:'جزئیات',values:[['مشتری','مرجع','شرح','قرارداد','تاریخ','مبلغ (ریال)'],...rows.flatMap(row=>row.details.map(d=>
      [row.customerName,row.label,d.label,d.contractNumber??'',date(d.at),money(d.amount)]))]},
  ];
  for(const sheet of sheets){
    const ws=XLSX.utils.aoa_to_sheet(sheet.values);
    ws['!cols']=sheet.values[sheet.name==='مانده‌ها'?1:0].map((_,i)=>({wch:i<3?32:22}));
    XLSX.utils.book_append_sheet(book,ws,sheet.name);
  }
  return XLSX.write(book,{type:'buffer',bookType:'xlsx'}) as Buffer;
}

function safe(text:string|number){
  return String(typeof text==='number'?text.toLocaleString('fa-IR'):text).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
export function balanceHtml(rows:BalanceRow[],at:Date){
  const {title,header,body,footer}=table(rows,at);
  const cells=(values:(string|number)[])=>values.map(v=>'<td>'+safe(v)+'</td>').join('');
  return `<!doctype html><html dir="rtl" lang="fa"><meta charset="utf-8"><style>
    body{font:11px Tahoma,sans-serif;color:#142332}table{border-collapse:collapse;width:100%}td{padding:6px;border:1px solid #9faab5;overflow-wrap:anywhere}
    tbody,tr{break-inside:avoid}thead,.total{background:#e8eef3;font-weight:bold}.detail{font-size:10px;line-height:1.9}
    </style><table><thead><tr><td colspan="${header.length}">بازار بزرگ سنگ سبلان · ${safe(title)}</td></tr><tr>${cells(header)}</tr></thead>
    ${body.map((values,i)=>`<tbody><tr>${cells(values)}</tr>${rows[i].details.map(d=>`<tr><td class="detail" colspan="${header.length}">${[d.label,d.contractNumber,date(d.at),money(d.amount)].filter(v=>v!=null&&v!=='').map(v=>safe(v!)).join(' · ')}</td></tr>`).join('')}</tbody>`).join('')}
    <tbody>${footer.map(values=>`<tr class="total">${cells(values)}</tr>`).join('')}</tbody></table></html>`;
}
