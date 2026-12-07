'use client';

import { useEffect, useState } from 'react';
import { ErpButton, ErpCard, ErpField, ErpInlineState, ErpLoading, ErpSection,
  ErpSearchableSelect, ErpSegmentedControl, ErpWorkspacePage } from '@/components/erp';
import { useAuth } from '@/contexts/AuthContext';
import api from '@/lib/api';
import { errorText, money, months, refreshTime, type MonthView } from './presentation';
import { CommitmentEvidence } from './commitment-sheets';
import { ManagerComparison } from './manager-comparison';

import { ConfigurableGoals } from './configurable-goals';

export default function SellerCommitmentsPage() {
  const {user} = useAuth();
  const [view, setView] = useState<'monthly' | 'configurable'>('monthly');
  return <ErpWorkspacePage title="برنامه و بودجه فروشندگان" backHref="/dashboard/sales">
    <div dir="rtl" className="space-y-4">
      <ErpSegmentedControl value={view} onChange={setView} options={[
        {value: 'monthly', label: 'اهداف ماهانه'}, {value: 'configurable', label: 'اهداف بازه‌ای'},
      ]}/>
      <div hidden={view !== 'monthly'}><MonthlyCommitments/></div>
      {view === 'configurable' && (user?.id ? <ConfigurableGoals key={user.id}/> : <ErpLoading/>)}
    </div>
  </ErpWorkspacePage>;
}

function MonthlyCommitments() {
  const {user} = useAuth();
  const [month,setMonth] = useState('');
  const [attempt,setAttempt] = useState(0);
  const [result,setResult] = useState<{key: string; view?: MonthView; error?: string}>();
  const [sheet,setSheet] = useState<string>();
  const key = JSON.stringify([user?.id,month,attempt]);
  const view = result?.key === key ? result.view : undefined;
  const error = result?.key === key ? result.error : undefined;
  useEffect(() => {
    if (!user?.id) return;
    const controller = new AbortController();
    void api.get('/sales/commitments', {params: {month: month || undefined}, signal: controller.signal})
      .then(response => {if (!controller.signal.aborted) setResult({key,view: response.data.data});})
      .catch(cause => {if (!controller.signal.aborted) setResult({key,error: errorText(cause)});});
    return () => controller.abort();
  }, [key,month,user?.id]);
  const refresh = () => {setSheet(undefined); setAttempt(value => value + 1);};
  const [year, selectedMonth] = (view?.month ?? '').split('-');
  return <>
    {error ? <ErpInlineState kind="error" title={error} action={{label: 'تلاش دوباره', onClick: refresh}}/> :
      !view ? <ErpLoading/> : <div dir="rtl" className="space-y-4">
        <ErpCard className="grid gap-3 p-4 sm:grid-cols-2">
          <ErpField label="ماه شمسی"><ErpSearchableSelect aria-label="ماه شمسی" searchable={false} value={selectedMonth} onChange={event => setMonth(year + '-' + event.target.value)}>
            {months.map((label,i) => <option key={label} value={String(i+1).padStart(2,'0')}>{label}</option>)}
          </ErpSearchableSelect></ErpField>
          <ErpField label="سال"><ErpSearchableSelect aria-label="سال" searchable={false} value={year} onChange={event => setMonth(event.target.value + '-' + selectedMonth)}>
            {Array.from({length: 11}, (_,i) => Number(year) + i - 5).map(value => <option key={value} value={value}>{value.toLocaleString('fa-IR',{useGrouping:false})}</option>)}
          </ErpSearchableSelect></ErpField>
        </ErpCard>
        {view.canManage ? <ManagerComparison key={view.month} view={view}/> : <>
        <p className="sds-text-secondary">آخرین به‌روزرسانی · {refreshTime.format(new Date(view.refreshedAt))}</p>
        {!view.commitments.length && <ErpInlineState kind="empty" title="برای این ماه هدفی تعیین نشده است."/>}
        {view.metrics.map(metric => {
          const row = view.commitments.find(item => item.metric === metric.key);
          if (!row) return null;
          return <ErpSection key={metric.key} title={metric.label}>
            {row && <div className="space-y-2 pb-3">
              <p>عملکرد <strong>{money(row.actualToman)}</strong> از هدف <strong>{money(row.targetToman)}</strong></p>
              <p>درصد تحقق <strong>{row.percentage.toLocaleString('fa-IR')}٪</strong></p>
              <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-[var(--sds-surface-subtle)]">
                <div className="h-full bg-[var(--sds-accent)]" style={{width: Math.min(Math.max(row.percentage,0),100) + '%'}}/>
              </div>
            </div>}
            <div className="flex flex-wrap gap-2">
              {row && <ErpButton label="ریز عملکرد و سابقه" onClick={() => setSheet(metric.key)}/>}
            </div>
          </ErpSection>;
        })}
        {sheet && <CommitmentEvidence view={view} metric={sheet} close={() => setSheet(undefined)}/>}
        </>}
      </div>}
  </>;
}
