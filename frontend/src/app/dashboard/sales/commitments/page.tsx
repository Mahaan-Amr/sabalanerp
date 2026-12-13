'use client';

import { useEffect, useState } from 'react';
import { ErpButton, ErpCard, ErpField, ErpInlineState, ErpLoading, ErpSection,
  ErpAdaptiveSelect, ErpPage, ErpSegmentedControl, ErpSummaryGrid } from '@/components/erp';
import { useAuth } from '@/contexts/AuthContext';
import api from '@/lib/api';
import { errorText, money, months, refreshTime, type MonthView } from './presentation';
import { CommitmentEvidence } from './commitment-sheets';
import { ManagerComparison } from './manager-comparison';

import { ConfigurableGoals } from './configurable-goals';
import { TeamGoals } from './team-goals';

export default function SellerCommitmentsPage() {
  const {user} = useAuth();
  const [view, setView] = useState<'monthly' | 'configurable'>('monthly');
  return <ErpPage appearance="glass" title="برنامه و بودجه فروشندگان" backHref="/dashboard/sales">
    <div dir="rtl" className="space-y-4">
      <ErpSegmentedControl value={view} onChange={setView} options={[
        {value: 'monthly', label: 'اهداف ماهانه'}, {value: 'configurable', label: 'اهداف بازه‌ای'},
      ]}/>
      <div hidden={view !== 'monthly'}><MonthlyCommitments/></div>
      {view === 'configurable' && (user?.id ? <ConfigurableGoals key={user.id}/> : <ErpLoading/>)}
    </div>
  </ErpPage>;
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
          <ErpField label="ماه شمسی"><ErpAdaptiveSelect label="ماه شمسی" value={selectedMonth} onValueChange={value => setMonth(year + '-' + value)}>
            {months.map((label,i) => <option key={label} value={String(i+1).padStart(2,'0')}>{label}</option>)}
          </ErpAdaptiveSelect></ErpField>
          <ErpField label="سال"><ErpAdaptiveSelect label="سال" value={year} onValueChange={value => setMonth(value + '-' + selectedMonth)}>
            {Array.from({length: 11}, (_,i) => Number(year) + i - 5).map(value => <option key={value} value={value}>{value.toLocaleString('fa-IR',{useGrouping:false})}</option>)}
          </ErpAdaptiveSelect></ErpField>
        </ErpCard>
        <TeamGoals key={view.month} view={view}/>
        {view.canManage ? <ManagerComparison key={view.month} view={view}/> : <>
        <p className="sds-text-secondary">آخرین به‌روزرسانی · {refreshTime.format(new Date(view.refreshedAt))}</p>
        {!view.commitments.length && <ErpInlineState kind="empty" title="برای این ماه هدف فردی تعیین نشده است."/>}
        <div className="grid gap-4 xl:grid-cols-2">{view.metrics.map(metric => {
          const row = view.commitments.find(item => item.metric === metric.key);
          if (!row) return null;
          return <ErpSection key={metric.key} title={metric.label}>
            <div className="space-y-3 pb-3">
              <ErpSummaryGrid columns={3} items={[
                { label: 'عملکرد', value: money(row.actualToman) },
                { label: 'هدف', value: money(row.targetToman) },
                { label: 'درصد تحقق', value: `${row.percentage.toLocaleString('fa-IR')}٪` },
              ]} />
              <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-[var(--sds-surface-subtle)]">
                <div className="h-full bg-[var(--sds-accent)]" style={{width: Math.min(Math.max(row.percentage,0),100) + '%'}}/>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <ErpButton label="ریز عملکرد و سابقه" onClick={() => setSheet(metric.key)}/>
            </div>
          </ErpSection>;
        })}</div>
        {sheet && <CommitmentEvidence view={view} metric={sheet} close={() => setSheet(undefined)}/>}
        </>}
      </div>}
  </>;
}
