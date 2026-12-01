'use client';

import { useEffect, useState } from 'react';
import { ErpButton, ErpCard, ErpField, ErpInput, ErpInlineState, ErpLoading, ErpSearchableSelect, ErpSection,
  ErpSelect, ErpSheet, ErpWorkspacePage } from '@/components/erp';
import { useAuth } from '@/contexts/AuthContext';
import api from '@/lib/api';
import { formatNumericInputText } from '@/lib/numberFormat';

type Commitment = {sellerId: string; metric: string; actualToman: string; targetToman: string; revision: number; percentage: number};
type MonthView = {
  month: string; sellerId: string; locked: boolean; canManage: boolean;
  sellers: Array<{id: string; firstName: string; lastName: string; username: string}>;
  metrics: Array<{key: string; label: string}>; commitments: Commitment[];
};
type Details = {
  evidence: Array<{id: string; occurredAt: string; amountToman: string; reference: string; note?: string}>;
  history: Array<{revision: number; targetToman: string; createdAt: string; actorName: string}>;
};

const months = ['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
const money = (value: string) => formatNumericInputText(value).displayText.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[+digit])
  .replace(/,/g, '٬').replace('.', '٫') + ' تومان';
const date = new Intl.DateTimeFormat('fa-IR', {timeZone: 'Asia/Tehran', dateStyle: 'medium'});
const errorText = (error: unknown) => (error as {response?: {data?: {error?: string}}})?.response?.data?.error || 'ارتباط با فروش برقرار نشد. دوباره تلاش کنید.';

function CommitmentEvidence({view, metric, close}: {view: MonthView; metric: string; close: () => void}) {
  const [details,setDetails] = useState<Details>();
  const [error,setError] = useState('');
  const [attempt,setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void api.get('/sales/commitments/details', {params: {sellerId: view.sellerId, month: view.month, metric}, signal: controller.signal})
      .then(result => {if (!controller.signal.aborted) setDetails(result.data.data);})
      .catch(cause => {if (!controller.signal.aborted) setError(errorText(cause));});
    return () => controller.abort();
  }, [view.month,view.sellerId,metric,attempt]);
  return <ErpSheet open onClose={close} title={view.metrics.find(item => item.key === metric)?.label}>
    {error ? <ErpInlineState kind="error" title={error} action={{label: 'تلاش دوباره', onClick: () => setAttempt(n => n + 1)}}/> :
      !details ? <ErpLoading/> : <div className="space-y-4">
        <ErpSection title="ریز عملکرد">
          {details.evidence.map(row => <div key={row.id} className="flex flex-wrap justify-between gap-2 py-2">
            <span>{row.reference} · {date.format(new Date(row.occurredAt))}</span><strong>{money(row.amountToman)}</strong>
            {row.note && <p className="w-full sds-text-secondary">{row.note}</p>}
          </div>)}
          {!details.evidence.length && <ErpInlineState kind="empty" title="برای این ماه سندی ثبت نشده است."/>}
        </ErpSection>
        <ErpSection title="سابقه هدف">{details.history.map(row => <div key={row.revision} className="flex flex-wrap justify-between gap-2 py-2">
          <span>{row.actorName} · {date.format(new Date(row.createdAt))}</span><strong>{money(row.targetToman)}</strong>
        </div>)}</ErpSection>
      </div>}
  </ErpSheet>;
}

function IndividualTargetEditor({view, metric, close, refresh}: {view: MonthView; metric: string; close: () => void; refresh: () => void}) {
  const existing = view.commitments.find(row => row.metric === metric);
  const [target,setTarget] = useState(existing?.targetToman ?? '');
  const [pending,setPending] = useState(false);
  const [error,setError] = useState('');
  const [stale,setStale] = useState(false);
  const [requestId,setRequestId] = useState(() => crypto.randomUUID());
  async function save() {
    setPending(true);
    setError('');
    try {
      await api.put('/sales/commitments/target', {month: view.month, sellerId: view.sellerId, metric,
        targetToman: target, expectedRevision: existing?.revision ?? 0, requestId});
      refresh();
    } catch (cause) {
      setError(errorText(cause));
      setStale((cause as {response?: {status: number}}).response?.status === 409);
    } finally {setPending(false);}
  }
  return <ErpSheet open onClose={close} pending={pending} title={existing ? 'ویرایش هدف' : 'تعیین هدف'}
    footer={<ErpButton disabled={pending || !target} variant="solid" label={stale ? 'مشاهده هدف فعلی' : 'ثبت هدف'}
      onClick={stale ? refresh : save}/>}>
    <div className="space-y-4"><p>{view.metrics.find(item => item.key === metric)?.label}</p>
      {existing && <p>هدف فعلی · {money(existing.targetToman)}</p>}
      <ErpField label="هدف هر فروشنده (تومان)"><ErpInput numberFormat="money" value={target} disabled={pending || stale}
        onChange={event => {setTarget(event.target.value); setRequestId(crypto.randomUUID());}}/></ErpField>
      {error && <ErpInlineState kind="error" title={error}/>}
    </div>
  </ErpSheet>;
}

export default function SellerCommitmentsPage() {
  const {user} = useAuth();
  const [month,setMonth] = useState('');
  const [seller,setSeller] = useState('');
  const [attempt,setAttempt] = useState(0);
  const [result,setResult] = useState<{key: string; view?: MonthView; error?: string}>();
  const [sheet,setSheet] = useState<{kind: 'details'|'target'; metric: string}>();
  const key = JSON.stringify([user?.id,month,seller,attempt]);
  const view = result?.key === key ? result.view : undefined;
  const error = result?.key === key ? result.error : undefined;
  useEffect(() => {
    if (!user?.id) return;
    const controller = new AbortController();
    void api.get('/sales/commitments', {params: {month: month || undefined, sellerId: seller || undefined}, signal: controller.signal})
      .then(response => {if (!controller.signal.aborted) setResult({key,view: response.data.data});})
      .catch(cause => {if (!controller.signal.aborted) setResult({key,error: errorText(cause)});});
    return () => controller.abort();
  }, [key,month,seller,user?.id]);
  const refresh = () => {setSheet(undefined); setAttempt(value => value + 1);};
  const [year, selectedMonth] = (view?.month ?? '').split('-');
  return <ErpWorkspacePage title="برنامه و بودجه فروشندگان" backHref="/dashboard/sales">
    {error ? <ErpInlineState kind="error" title={error} action={{label: 'تلاش دوباره', onClick: refresh}}/> :
      !view ? <ErpLoading/> : <div dir="rtl" className="space-y-4">
        <ErpCard className="grid gap-3 p-4 sm:grid-cols-2">
          <ErpField label="ماه شمسی"><ErpSelect value={selectedMonth} onChange={event => setMonth(year + '-' + event.target.value)}>
            {months.map((label,i) => <option key={label} value={String(i+1).padStart(2,'0')}>{label}</option>)}
          </ErpSelect></ErpField>
          <ErpField label="سال"><ErpSelect value={year} onChange={event => setMonth(event.target.value + '-' + selectedMonth)}>
            {Array.from({length: 11}, (_,i) => Number(year) + i - 5).map(value => <option key={value} value={value}>{value.toLocaleString('fa-IR',{useGrouping:false})}</option>)}
          </ErpSelect></ErpField>
          {view.canManage && <ErpField label="فروشنده"><ErpSearchableSelect value={view.sellerId} aria-label="فروشنده" onChange={event => setSeller(event.target.value)}>
            {view.sellers.map(row => <option key={row.id} value={row.id}>{(row.firstName + ' ' + row.lastName).trim() || row.username}</option>)}
          </ErpSearchableSelect></ErpField>}
        </ErpCard>
        {!view.commitments.length && <ErpInlineState kind="empty" title="برای این ماه هدفی تعیین نشده است."/>}
        {view.metrics.map(metric => {
          const row = view.commitments.find(item => item.metric === metric.key);
          if (!row && (!view.canManage || view.locked)) return null;
          return <ErpSection key={metric.key} title={metric.label}>
            {row && <div className="space-y-2 pb-3">
              <p>عملکرد <strong>{money(row.actualToman)}</strong> از هدف <strong>{money(row.targetToman)}</strong></p>
              <p>درصد تحقق <strong>{row.percentage.toLocaleString('fa-IR')}٪</strong></p>
              <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-[var(--sds-surface-subtle)]">
                <div className="h-full bg-[var(--sds-accent)]" style={{width: Math.min(Math.max(row.percentage,0),100) + '%'}}/>
              </div>
            </div>}
            <div className="flex flex-wrap gap-2">
              {row && <ErpButton label="ریز عملکرد و سابقه" onClick={() => setSheet({kind:'details',metric:metric.key})}/>}
              {view.canManage && !view.locked && <ErpButton label={row ? 'ویرایش هدف' : 'تعیین هدف'} onClick={() => setSheet({kind:'target',metric:metric.key})}/>}
            </div>
          </ErpSection>;
        })}
        {sheet?.kind === 'details' && <CommitmentEvidence view={view} metric={sheet.metric} close={() => setSheet(undefined)}/>}
        {sheet?.kind === 'target' && <IndividualTargetEditor view={view} metric={sheet.metric} close={() => setSheet(undefined)} refresh={refresh}/>}
      </div>}
  </ErpWorkspacePage>;
}
