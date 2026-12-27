import { useRef, useState } from 'react';
import { ErpButton, ErpCheckbox, ErpDisclosure, ErpField, ErpInlineState, ErpInput, ErpSection, ErpTextarea } from '@/components/erp';
import api, { accountingAPI } from '@/lib/api';
import { toPersianDigits as fa } from '@/lib/numberFormat';
import { accountingFailureMessage, dateFa } from './accountingUi';
import { accountMoney, type CustomerAccount, type DispatchTrip } from './customerAccountModel';
import { tomanInput, tomanRials, ZERO } from './customerAllocationPlan';
import { dispatchDocumentApiPaths } from './dispatch-documents/dispatchDocumentApiPaths';
import { assignedShares, type InvoiceRelease } from './customerAssigned';

function TripDetails({trip,readOnly=false}:{trip:DispatchTrip;readOnly?:boolean}) {
  const [failure,setFailure]=useState('');
  async function pdf(path:string) {
    const preview=window.open('', '_blank');
    if (!preview) return setFailure('برای چاپ، باز شدن پنجره جدید را مجاز کنید.');
    preview.opener=null;
    try {
      const file=await api.get(path,
        {responseType:'blob',params:{download:false}});
      const url=URL.createObjectURL(new Blob([file.data],{type:'application/pdf'}));
      preview.location.replace(url);
      setTimeout(()=>URL.revokeObjectURL(url),120000);
      setFailure('');
    } catch (error) {
      preview.close(); setFailure(accountingFailureMessage(error,'نمایش سند ممکن نشد.'));
    }
  }
  return <div className="space-y-2 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      {readOnly ? <span>{fa('بارگیری '+trip.loadingNumber)}</span> : <ErpButton tone="neutral" label={fa('بارگیری '+trip.loadingNumber)}
        href={'/dashboard/accounting/dispatch?loading='+encodeURIComponent(trip.loadingNumber)} />}
      {trip.waybillArtifactId ? <ErpButton tone="neutral" label={fa('مشاهده بارنامه '+trip.waybill)}
        onClick={()=>void pdf(dispatchDocumentApiPaths('/accounting').artifact(trip.waybillId,trip.waybillArtifactId!))}/>
        : <span>{fa('بارنامه '+trip.waybill)}</span>}
      {trip.invoiceId && <ErpButton tone="neutral" label={fa('مشاهده و چاپ فاکتور '+trip.number)} onClick={()=>void pdf(
        '/accounting/loadings/'+encodeURIComponent(trip.loadingId)+'/sales-invoices/'+encodeURIComponent(trip.invoiceId!)+'/pdf')} />}
      <span>{dateFa(trip.at)} · {new Date(trip.at).toLocaleTimeString('fa-IR',{timeZone:'Asia/Tehran',hour:'2-digit',minute:'2-digit'})}</span>
    </div>
    {failure && <ErpInlineState kind="error" title={failure}/>}
    {trip.drivers.map((d,i)=><p key={i}>{d.name} · {fa(d.plate)}</p>)}
    {trip.lines.map((l,i)=><div className="flex flex-wrap justify-between gap-2" key={i}>
      <span>{l.label} · {fa(l.quantity)} {l.unit}</span>
      <span>تخفیف {accountMoney(l.discountAmount,trip.currency)} · خالص {accountMoney(l.netAmount,trip.currency)}</span>
    </div>)}
  </div>;
}

export function PendingDepartures({account,refresh}:{account:CustomerAccount;refresh:()=>Promise<void>}) {
  const trips=(account.dispatchTrips??[]).filter(t=>!t.postings.length);
  const [selected,select]=useState<string[]>([]);
  const lock=useRef(false);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [errors,setErrors]=useState<string[]>([]);
  const manager=account.capabilities.canReviewDispatch;
  async function post(rows:DispatchTrip[]) {
    if (!manager || lock.current || !rows.length) return;
    lock.current=true;setBusy(true);setErrors([]);setNotice('');
    const failures:string[]=[];
    let done=0;
    try {
      for (const row of rows) {
        if (!row.invoiceId) continue;
        try {
          const result=await accountingAPI.reconcileDispatchExit(row.exitId,row.invoiceId,'تطبیق خروج با فاکتور فروش '+row.number+' از ریزگردش مشتری');
          const data=result.data?.data;
          if (data?.kind!=='POSTED' || data.invoiceId!==row.invoiceId || !data.postingIds?.length) throw new Error();
          done++;
        } catch (error) {
          failures.push(fa('فاکتور '+row.number+' · ')+accountingFailureMessage(error,'وضعیت ثبت را بازخوانی کنید.'));
        }
      }
      if (done) setNotice(fa(String(done))+' خروج در حساب ثبت شد.');
      select([]);
      await refresh();
    } catch { failures.push('مانده‌ها را به‌روزرسانی کنید.'); }
    finally { setErrors(failures);lock.current=false;setBusy(false); }
  }
  const picked=trips.filter(t=>t.invoiceId && selected.includes(t.exitId));
  return <>
    {notice && <ErpInlineState kind="success" title={notice}/>}
    {errors.map((e,i)=><ErpInlineState key={i} kind="error" title={e}/>)}
    {!!trips.length && <ErpSection title="خروج‌های در انتظار ثبت" description="این بارها خارج شده‌اند و هنوز در مانده قطعی حساب منظور نشده‌اند.">
      <div role="region" aria-label="خروج‌های در انتظار ثبت" className="space-y-4">
        {manager && trips.length>1 && <div className="flex flex-wrap gap-2">
          <ErpButton label="انتخاب همه خروج‌ها" tone="neutral" disabled={busy} onClick={()=>select(trips.filter(t=>t.invoiceId).map(t=>t.exitId))}/>
          <ErpButton label={'ثبت انتخاب‌شده‌ها · '+fa(String(picked.length))} disabled={busy || !picked.length} onClick={()=>void post(picked)}/>
        </div>}
        {trips.map(t=><div key={t.exitId} className="space-y-2 border-b border-[var(--sds-border-subtle)] pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {manager && t.invoiceId && <ErpCheckbox label={fa('فاکتور '+t.number)} checked={selected.includes(t.exitId)} disabled={busy}
              onChange={e=>select(e.target.checked?[...selected,t.exitId]:selected.filter(id=>id!==t.exitId))}/>}
            <strong>قرارداد {fa(t.contracts.join('، '))}</strong>
            <strong>{t.invoiceId?accountMoney(t.amount,t.currency):'نیازمند تطبیق فاکتور'}</strong>
            {manager && t.invoiceId && <ErpButton label="ثبت در حساب مشتری" disabled={busy} onClick={()=>void post([t])}/>}
          </div>
          {t.message && <p className="text-xs sds-text-secondary">{t.message}</p>}
          <TripDetails trip={t}/>
        </div>)}
      </div>
    </ErpSection>}
  </>;
}

export function SaleDocuments({account,invoiceId,relatedItemIds,open}:{
  account:CustomerAccount;invoiceId:string;relatedItemIds?:string[];open:(id:string)=>void;
}) {
  const trip=account.dispatchTrips?.find(t=>t.postings.some(p=>p.id===invoiceId));
  const related=account.activityItems.filter(i=>i.correctionInvoiceId===invoiceId || relatedItemIds?.includes(i.id));
  if(!trip && !related.length) return null;
  return <ErpDisclosure title={trip?fa('جزئیات بار و فاکتور '+trip.number):'اسناد مرتبط'}>
    <div className="space-y-2">
      {trip && <TripDetails trip={trip} readOnly/>}
        {related.map(i=><ErpButton key={i.id} tone="neutral" label={(i.sourceKind==='DISPATCH_CORRECTION'?'اصلاح فروش ':i.sourceKind==='PROJECT_RETURN_REVERSAL'?'ابطال برگشت فروش ':'برگشت فروش ')+accountMoney(i.originalRials)} disabled={!i.ledgerVoucherId} onClick={()=>open(i.ledgerVoucherId)}/>)}
    </div>
  </ErpDisclosure>;
}

export function SaleActions({account,invoiceId,receive,allocate,release,refresh}:{
  account:CustomerAccount;invoiceId:string;receive:(ids:string[])=>void;allocate:(ids:string[])=>void;
  release:(id:string,invoice?:InvoiceRelease)=>void; refresh:()=>Promise<void>;
}) {
  const trip=account.dispatchTrips?.find(t=>t.postings.some(p=>p.id===invoiceId));
  const posting=trip?.postings.find(p=>p.id===invoiceId);
  const [value,setValue]=useState('');
  const [reason,setReason]=useState('');
  const [failure,setFailure]=useState('');
  const [busy,setBusy]=useState(false);
  const request=useRef<{key:string;id:string}>();
  const lock=useRef(false);
  if (!posting || !trip) return null;
  const items=account.activityItems.filter(i=>i.invoiceId===invoiceId || i.correctionInvoiceId===invoiceId);
  const debts=items.filter(i=>i.kind==='RECEIVABLE' && BigInt(i.remainingRials)>ZERO).map(i=>i.id);
  const shares=assignedShares(account).filter(row=>items.some(i=>row.key.endsWith(':'+i.id)));
  const total=tomanRials(value);
  async function correct() {
    if (!posting || !total || total<=ZERO || total===BigInt(posting.grossRials) || reason.trim().length<8 || lock.current) return;
    lock.current=true;setBusy(true);setFailure('');
    const body={totalRials:total.toString(),expectedVoucherId:posting.expectedVoucherId,reason:reason.trim()};
    const key=JSON.stringify(body);
    if(request.current?.key!==key) request.current={key,id:crypto.randomUUID()};
    try {
      await api.post('/accounting/ledger/customer-sales/dispatch-invoices/'+encodeURIComponent(invoiceId)+'/corrections',
        {...body,commandId:request.current.id});
      await refresh();
    } catch (error) { setFailure(accountingFailureMessage(error,'نتیجه اصلاح را با بازخوانی حساب بررسی کنید.')); }
    finally {lock.current=false;setBusy(false);}
  }
  return <ErpDisclosure title={fa('بار و تسویه فاکتور '+trip.number+' · قرارداد '+(account.contracts.find(c=>c.id===posting.contractId)?.contractNumber ?? '—'))}>
    <div className="space-y-3">
      <TripDetails trip={trip}/>
      <div className="flex flex-wrap gap-2">
        {account.capabilities.canManageTreasury && debts.length>0 && <>
          <ErpButton label="ثبت دریافت" onClick={()=>receive(debts)}/>
          <ErpButton label="تسویه از اعتبار موجود" tone="neutral" onClick={()=>allocate(debts)}/>
        </>}
      </div>
      {shares.map(row=><div key={row.key} className="flex flex-wrap items-center justify-between gap-2">
        <span>{row.source} · {accountMoney(String(row.amount))}</span>
        {row.available>ZERO && account.capabilities.canReverseSettlement && account.capabilities.canManageTreasury &&
          <ErpButton label={row.invoiceRelease?'آزادسازی دریافت':'برگشت اعتبار'} tone="neutral"
            onClick={()=>release(row.invoiceRelease?.allocationId ?? row.creditAllocationId!,row.invoiceRelease)}/>}
      </div>)}
      {account.capabilities.canReviewDispatch && <ErpDisclosure title="اصلاح مبلغ فروش">
        <div className="space-y-2">
          <p>مبلغ فعلی سهم قرارداد {accountMoney(posting.grossRials)}</p>
          <ErpField label="مبلغ صحیح سهم قرارداد (تومان)" required>
            <ErpInput numberFormat="persian-money" value={value} placeholder={fa(tomanInput(BigInt(posting.grossRials)))} disabled={busy} onChange={e=>setValue(e.target.value)}/>
          </ErpField>
          <ErpField label="دلیل اصلاح" required><ErpTextarea value={reason} required disabled={busy} minLength={8} onChange={e=>setReason(e.target.value)}/></ErpField>
          {total!==null && total>ZERO && <p>اختلاف {accountMoney(String(total-BigInt(posting.grossRials)))}</p>}
          {failure && <ErpInlineState kind="error" title={failure}/>}
          <ErpButton label="ثبت سند اختلاف" disabled={busy || !total || total<=ZERO || total===BigInt(posting.grossRials) || reason.trim().length<8} onClick={()=>void correct()}/>
        </div>
      </ErpDisclosure>}
    </div>
  </ErpDisclosure>;
}
