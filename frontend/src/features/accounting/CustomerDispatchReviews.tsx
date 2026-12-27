'use client';

import { useEffect, useState } from 'react';
import { ErpButton, ErpDisclosure, ErpField, ErpInlineState, ErpSheet, ErpSummaryGrid, ErpTextarea } from '@/components/erp';
import { accountingAPI } from '@/lib/api';
import { toPersianDigits } from '@/lib/numberFormat';
import { accountingFailureMessage, dateFa } from './accountingUi';
import { accountMoney } from './customerAccountModel';

type Review = {
  id:string; code:string; exitId:string; occurredAt:string; message:string; loadingNumber:string; waybillNumber:string;
  invoice:{id:string;number:string}|null; postingId?:string; portionNumber?:string; amountRials?:string;
};

export default function CustomerDispatchReviews({onClose}:{onClose:()=>void}) {
  const [rows,setRows]=useState<Review[]>();
  const [version,setVersion]=useState(0);
  const [reason,setReason]=useState<Record<string,string>>({});
  const [pending,setPending]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    let current=true;
    setError('');
    accountingAPI.dispatchReviews().then(response=>{
      if (current) setRows(response.data.data);
    }).catch(failure=>{
      if (current) setError(accountingFailureMessage(failure,'فهرست خروج‌ها بارگیری نشد.'));
    });
    return ()=>{current=false;};
  },[version]);

  async function complete(row:Review) {
    if (pending || (!row.invoice && !row.postingId)) return;
    setPending(true);
    setError('');
    setNotice('');
    try {
      if (row.postingId) {
        const response=await accountingAPI.completeDispatchCost(row.postingId,row.code==='DISPATCH_DOCUMENT_PENDING');
        setNotice(row.code==='DISPATCH_DOCUMENT_PENDING'?'مرجع صورتحساب تکمیل شد.':'بهای انبار ثبت شد · '+accountMoney(response.data.data.costRials));
      } else if (row.invoice) {
        await accountingAPI.reconcileDispatchExit(row.exitId,row.invoice.id,reason[row.id].trim());
        setNotice('فروش خروج و مصرف رزروها ثبت شد.');
      }
      setRows(undefined);
      setVersion(value=>value+1);
    } catch (failure) {
      setError(accountingFailureMessage(failure,'ثبت انجام نشد. وضعیت خروج و دوره مالی را بررسی کنید.'));
    } finally {setPending(false);}
  }
  return <ErpSheet appearance="form" open title="رسیدگی به خروج‌ها" presentation="modal" size="wide" pending={pending} onClose={onClose}>
    <div className="space-y-4">
      {notice && <p role="status">{notice}</p>}
      {error && <ErpInlineState kind="error" title={error} action={{label:'بازخوانی',onClick:()=>setVersion(value=>value+1)}} />}
      {!rows && !error && <ErpInlineState kind="empty" title="در حال بارگیری خروج‌ها…" />}
      {rows?.length===0 && <ErpInlineState kind="empty" title="خروج در انتظار رسیدگی وجود ندارد." />}
      {rows?.map(row=><ErpDisclosure key={row.id} title={toPersianDigits('بارنامه '+row.waybillNumber+' · '+(row.code==='DISPATCH_DOCUMENT_PENDING'?'تطبیق مرجع فروش '+row.portionNumber:row.postingId?'تکمیل بهای فروش '+row.portionNumber:'تطبیق خروج'))}>
        <div className="space-y-3">
          <ErpSummaryGrid items={[
            {label:'تاریخ خروج',value:dateFa(row.occurredAt)},
            {label:'بارگیری',value:toPersianDigits(row.loadingNumber)},
            {label:'فاکتور سفر',value:row.invoice?toPersianDigits(String(row.invoice.number)):'صادر نشده'},
            ...(row.amountRials?[{label:'مبلغ فروش',value:accountMoney(row.amountRials)}]:[]),
          ]} />
          <ErpInlineState kind="stale" title={toPersianDigits(row.message)} />
          {row.postingId && row.code==='DISPATCH_DOCUMENT_PENDING' ? <ErpButton disabled={pending} label="تأیید تطبیق و صدور صورتحساب اصلی" onClick={()=>complete(row)}/> : row.postingId ? <>
            <p>با تأیید، بهای مستند انبار ثبت می‌شود. صدور صورتحساب به وجود مرجع معتبر وابسته است.</p>
            <ErpButton disabled={pending} label="تأیید و ثبت بهای مستند" onClick={()=>complete(row)} />
          </> : <>
            <div className="flex flex-wrap gap-2">
              <ErpButton tone="neutral" label="بررسی فاکتور بارگیری" href={'/dashboard/accounting/dispatch?loading='+encodeURIComponent(row.loadingNumber)} />
              <ErpButton tone="neutral" label="قاعده ثبت مشتری" href="/dashboard/accounting/ledger/customer-rules" />
              <ErpButton tone="neutral" label="قاعده مالیاتی فروش" href="/dashboard/accounting/tax-center" />
            </div>
            {row.invoice && <>
              <ErpField label="دلیل تطبیق فاکتور و شناسایی فروش در تاریخ خروج" required>
                <ErpTextarea required minLength={8} value={reason[row.id]??''} onChange={event=>setReason({...reason,[row.id]:event.target.value})} />
              </ErpField>
              <ErpButton label="تأیید فروش خروج و مصرف رزروها" disabled={pending || (reason[row.id]??'').trim().length<8} onClick={()=>complete(row)} />
            </>}
          </>}
        </div>
      </ErpDisclosure>)}
    </div>
  </ErpSheet>;
}
