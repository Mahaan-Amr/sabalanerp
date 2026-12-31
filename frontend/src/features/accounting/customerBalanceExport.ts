import api from '@/lib/api';
import type { BalanceRow } from './CustomerBalances';

export async function exportBalances(format:'pdf'|'xlsx',title:string,asOf:string,rows:BalanceRow[]) {
  const selected=rows.map(({customerId,kind,id,remaining})=>({customerId,kind,id,remaining}));
  const response=await api.post('/accounting/ledger/customer-balances/export.'+format,{selected,asOf},{responseType:'blob'});
  const url=URL.createObjectURL(response.data);
  const anchor=document.createElement('a');
  anchor.href=url;
  anchor.download=[title,asOf].filter(Boolean).join(' - ')+'.'+format;
  anchor.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),60000);
}
