import { useState } from 'react';
import { ErpButton, ErpCheckbox, ErpField, ErpInlineState, ErpInput, ErpSheet } from '@/components/erp';
import api from '@/lib/api';
import { createClientRequestId } from '@/lib/requestIdentity';
import { targetError, validTarget, errorText, money, sellerName, type MonthView } from './presentation';

type Target = {sellerId: string; metric: string; targetToman: string; revision: number};
const cell = (sellerId: string, metric: string) => JSON.stringify([sellerId, metric]);
const toggle = (values: string[], key: string) => values.includes(key) ? values.filter(value => value !== key) : [...values,key];

export function BulkTargets({view, close, saved}: {view: MonthView; close: () => void; saved: () => void}) {
  const [sellers, setSellers] = useState<string[]>([]);
  const [metrics, setMetrics] = useState<string[]>([]);
  const [amounts, setAmounts] = useState<Record<string,string>>({});
  const [targets, setTargets] = useState<Target[]>();
  const [replacements, setReplacements] = useState<string[]>([]);
  const [requestId, setRequestId] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const current = new Map(targets?.map(row => [cell(row.sellerId,row.metric), row]));
  const commands = metrics.map(metric => ({
    metric, targetToman: amounts[metric],
    sellers: sellers.flatMap(sellerId => {
      const key = cell(sellerId, metric);
      const existing = current.get(key);
      if (existing && !replacements.includes(key)) return [];
      return [{sellerId, expectedRevision: existing?.revision ?? 0}];
    }),
  })).filter(group => group.sellers.length);
  const valid = sellers.length > 0 && metrics.length > 0 && metrics.every(key => validTarget(amounts[key]));
  const count = commands.reduce((sum, group) => sum + group.sellers.length, 0);

  async function review() {
    setPending(true);
    setError('');
    try {
      const result = await api.get('/sales/commitments/targets', {params: {month: view.month}});
      setTargets(result.data.data.filter((target: Target) => sellers.includes(target.sellerId) && metrics.includes(target.metric)));
      setReplacements([]);
      setRequestId(createClientRequestId());
    } catch (cause) {setError(errorText(cause));}
    finally {setPending(false);}
  }
  async function save() {
    setError('');
    setPending(true);
    try {
      await api.put('/sales/commitments/targets', {month: view.month, requestId, metrics: commands});
      saved();
    } catch (cause) {
      setError(errorText(cause));
      if ((cause as {response?: {status: number}}).response?.status === 409) setTargets(undefined);
    } finally {setPending(false);}
  }
  return <ErpSheet open pending={pending} onClose={close} title="تعیین گروهی اهداف" footer={<div className="flex flex-wrap gap-2">
    {targets && <ErpButton disabled={pending} label="بازگشت به انتخاب" onClick={() => {setError(''); setTargets(undefined);}}/>}
    <ErpButton variant="solid" disabled={pending || (targets ? count === 0 : !valid)}
      label={targets ? 'ثبت اهداف' : 'بررسی اهداف'} onClick={targets ? save : review}/>
  </div>}>
    <div className="space-y-4">
      {targets ? <>
        <p>{count.toLocaleString('fa-IR')} هدف برای ثبت</p>
        {metrics.map(key => <p key={key}>{view.metrics.find(metric => metric.key === key)?.label} · هدف هر فروشنده · {money(amounts[key])}</p>)}
        {targets.length > 0 && <fieldset className="space-y-1">
          <legend>هدف‌های موجود · فقط موارد انتخاب‌شده جایگزین می‌شوند</legend>
          {targets.map(target => {
            const key = cell(target.sellerId, target.metric);
            const name = sellerName(view.sellers.find(row => row.id === target.sellerId)!);
            const metric = view.metrics.find(row => row.key === target.metric)!.label;
            return <ErpCheckbox key={key} className="flex" disabled={pending} checked={replacements.includes(key)}
              label={name + ' · ' + metric + ' · ' + money(target.targetToman) + ' ← ' + money(amounts[target.metric])}
              onChange={() => {setReplacements(values => toggle(values,key)); setRequestId(createClientRequestId());}}/>;
          })}
        </fieldset>}
      </> : <>
        <fieldset><legend>فروشندگان</legend>
          <ErpCheckbox label="همه فروشندگان" disabled={pending} checked={sellers.length === view.sellers.length}
            onChange={event => setSellers(event.target.checked ? view.sellers.map(row => row.id) : [])}/>
          <div className="grid gap-x-3 sm:grid-cols-2">{view.sellers.map(row => <ErpCheckbox key={row.id}
            label={sellerName(row)} disabled={pending} checked={sellers.includes(row.id)} onChange={() => setSellers(values => toggle(values,row.id))}/>)}</div>
        </fieldset>
        <fieldset className="space-y-2"><legend>شاخص‌ها</legend>
          {view.metrics.map(metric => <div key={metric.key}>
            <ErpCheckbox label={metric.label} checked={metrics.includes(metric.key)} disabled={pending}
              onChange={() => setMetrics(values => toggle(values,metric.key))}/>
            {metrics.includes(metric.key) && <ErpField label={'هدف هر فروشنده (تومان) · ' + metric.label}
              error={amounts[metric.key] && !validTarget(amounts[metric.key]) ? targetError : undefined}>
              <ErpInput numberFormat="money" disabled={pending} value={amounts[metric.key] ?? ''}
                onChange={event => setAmounts({...amounts, [metric.key]: event.target.value})}/>
            </ErpField>}
          </div>)}
        </fieldset>
      </>}
      {error && <ErpInlineState kind="error" title={error}/>}
    </div>
  </ErpSheet>;
}
