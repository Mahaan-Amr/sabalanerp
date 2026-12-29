import type { PrismaClient } from '@prisma/client';
import { generatePdfBufferFromHtml } from '../utils/pdf';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';
import { balanceHtml, balanceWorkbook, selectBalanceRows } from './customerBalanceExport';
import { customerBalanceCutoff, readCustomerBalances } from './customerBalances';

export async function exportCustomerBalances(database:PrismaClient,actorId:string,format:string,body:unknown){
  const invalid=()=>new AccountingCustomerTreasuryError('INVALID_BALANCE_EXPORT','تاریخ، ردیف‌ها و قالب گزارش را بررسی کنید.',400);
  if(!body || typeof body!=='object' || !('selected' in body) || !Array.isArray(body.selected) || !body.selected.length ||
     !['xlsx','pdf'].includes(format)) throw invalid();
  const selected=body.selected.map(row=>{
    if(!row || ![row.customerId,row.kind,row.id,row.remaining].every(v=>typeof v==='string' && v.length>0)) throw invalid();
    return {customerId:String(row.customerId),kind:String(row.kind),id:String(row.id),remaining:String(row.remaining)};
  });
  const asOf=customerBalanceCutoff('asOf' in body ? body.asOf || undefined : undefined);
  const ids=new Set(selected.map(r=>r.customerId));
  const {rows:available}=await readCustomerBalances(database,{actorId,asOf,all:true,selectedIds:ids});
  const rows=selectBalanceRows(selected,available);
  if(format==='xlsx') return {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',bytes:balanceWorkbook(rows,asOf)};
  const bytes=await generatePdfBufferFromHtml({htmlContent:balanceHtml(rows,asOf),landscape:true,
    margin:{top:'10mm',bottom:'15mm',left:'8mm',right:'8mm'},displayHeaderFooter:true,headerTemplate:'<span></span>',
    footerTemplate:'<div style="width:100%;text-align:center;font-size:10px;font-family:Tahoma" dir="rtl">صفحه <span class="pageNumber"></span> از <span class="totalPages"></span></div>'});
  return {type:'application/pdf',bytes};
}
