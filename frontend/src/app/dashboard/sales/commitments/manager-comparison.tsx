import { useEffect, useState } from 'react';
import { ErpButton, ErpCard, ErpField, ErpInlineState, ErpLoading, ErpSection, ErpSearchableSelect } from '@/components/erp';
import api from '@/lib/api';
import { BulkTargets } from './bulk-targets';
import { CommitmentEvidence, IndividualTargetEditor } from './commitment-sheets';
import { errorText, money, refreshTime, sellerName, type MonthView } from './presentation';

type Row = {sellerId: string; actualToman: string; targetToman: string | null; percentage: number | null; revision: number};
type Comparison = {refreshedAt: string; rows: Row[]; page: number; pages: number};

export function ManagerComparison({view}: {view: MonthView}) {
  const [metric, setMetric] = useState(view.metrics[0].key);
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [sheet, setSheet] = useState<{kind: 'bulk'} | {kind: 'edit'|'details'; row: Row}>();
  const [result, setResult] = useState<{key: string; data?: Comparison; error?: string}>();
  const key = JSON.stringify([view.month, metric, page, attempt]);
  const data = result?.key === key ? result.data : undefined;
  const error = result?.key === key ? result.error : undefined;
  useEffect(() => {
    const controller = new AbortController();
    void api.get('/sales/commitments/comparison', {params: {month: view.month, metric, page}, signal: controller.signal})
      .then(reply => {if (!controller.signal.aborted) setResult({key, data: reply.data.data});})
      .catch(cause => {if (!controller.signal.aborted) setResult({key, error: errorText(cause)});});
    return () => controller.abort();
  }, [key, metric, page, view.month]);
  const close = () => setSheet(undefined);
  const refresh = () => {close(); setAttempt(value => value + 1);};
  const names = new Map(view.sellers.map(row => [row.id, sellerName(row)]));
  return <ErpSection title="مقایسه فروشندگان">
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <ErpField label="شاخص مقایسه"><ErpSearchableSelect aria-label="شاخص مقایسه" searchable={false} value={metric} onChange={event => {setMetric(event.target.value); setPage(1);}}>
          {view.metrics.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
        </ErpSearchableSelect></ErpField>
        {!view.locked && <ErpButton label="تعیین گروهی اهداف" variant="solid" onClick={() => setSheet({kind:'bulk'})}/>}
      </div>
      {error ? <ErpInlineState kind="error" title={error} action={{label: 'تلاش دوباره', onClick: refresh}}/> : !data ? <ErpLoading/> :
        <div className="grid gap-3 sm:grid-cols-2">{data.rows.map(row => <ErpCard key={row.sellerId} className="min-w-0 p-4">
          <div role="group" aria-label={names.get(row.sellerId)} className="space-y-2">
            <h3 className="break-words font-bold">{names.get(row.sellerId)}</h3>
            <p>هدف · {row.targetToman ? money(row.targetToman) : 'تعیین نشده'}</p>
            <p>عملکرد · {money(row.actualToman)}</p>
            {row.percentage !== null && <p>درصد تحقق · <strong>{row.percentage.toLocaleString('fa-IR')}٪</strong></p>}
            <div className="flex flex-wrap gap-2">
              {!view.locked && <ErpButton label={row.revision ? 'ویرایش هدف' : 'تعیین هدف'} onClick={() => setSheet({kind:'edit',row})}/>}
              {row.revision > 0 && <ErpButton label="ریز عملکرد و سابقه" onClick={() => setSheet({kind:'details',row})}/>}
            </div>
          </div>
        </ErpCard>)}</div>}
      {data && <p className="sds-text-secondary">آخرین به‌روزرسانی · {refreshTime.format(new Date(data.refreshedAt))}</p>}
      {data && data.pages > 1 && <div className="flex flex-wrap items-center gap-2">
        <ErpButton label="قبلی" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}/>
        <span>{data.page.toLocaleString('fa-IR')} از {data.pages.toLocaleString('fa-IR')}</span>
        <ErpButton label="بعدی" disabled={data.page >= data.pages} onClick={() => setPage(data.page + 1)}/>
      </div>}
      {sheet?.kind === 'bulk' && <BulkTargets view={view} close={close} saved={refresh}/>}
      {sheet?.kind === 'details' && <CommitmentEvidence view={{...view, sellerId: sheet.row.sellerId}} metric={metric} close={close}/>}
      {sheet?.kind === 'edit' && <IndividualTargetEditor view={{...view, sellerId: sheet.row.sellerId}} metric={metric}
        existing={sheet.row.targetToman ? {targetToman: sheet.row.targetToman, revision: sheet.row.revision} : undefined}
        close={close} refresh={refresh}/>}
    </div>
  </ErpSection>;
}
