import { useEffect, useState } from 'react';
import { ErpButton, ErpField, ErpInput, ErpInlineState, ErpLoading, ErpSection,
  ErpSheet } from '@/components/erp';
import api from '@/lib/api';
import { createClientRequestId } from '@/lib/requestIdentity';
import { date, errorText, money, targetError, validTarget, type Details, type MonthView } from './presentation';

export function CommitmentEvidence({view, metric, close}: {view: Pick<MonthView,'month'|'sellerId'|'metrics'>; metric: string; close: () => void}) {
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

export function IndividualTargetEditor({view, metric, existing, close, refresh}: {
  view: Pick<MonthView,'month'|'sellerId'|'metrics'>; metric: string; existing?: {targetToman: string; revision: number};
  close: () => void; refresh: () => void;
}) {
  const [target,setTarget] = useState(existing?.targetToman ?? '');
  const [pending,setPending] = useState(false);
  const [error,setError] = useState('');
  const [stale,setStale] = useState(false);
  const [requestId,setRequestId] = useState(() => createClientRequestId());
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
    footer={<ErpButton disabled={pending || (!stale && !validTarget(target))} variant="solid" label={stale ? 'مشاهده هدف فعلی' : 'ثبت هدف'}
      onClick={stale ? refresh : save}/>}>
    <div className="space-y-4"><p>{view.metrics.find(item => item.key === metric)?.label}</p>
      {existing && <p>هدف فعلی · {money(existing.targetToman)}</p>}
      <ErpField label="هدف هر فروشنده (تومان)" error={target && !validTarget(target) ? targetError : undefined}><ErpInput numberFormat="money" value={target} disabled={pending || stale}
        onChange={event => {setTarget(event.target.value); setRequestId(createClientRequestId());}}/></ErpField>
      {error && <ErpInlineState kind="error" title={error}/>}
    </div>
  </ErpSheet>;
}
