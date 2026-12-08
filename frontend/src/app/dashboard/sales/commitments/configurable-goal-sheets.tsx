import { useState } from 'react';
import { ErpButton, ErpCheckbox, ErpField, ErpInlineState, ErpInput, ErpLoading,
  ErpSearchableSelect, ErpSection, ErpSheet, ErpSummaryGrid } from '@/components/erp';
import api from '@/lib/api';
import { GoalRangeFields, GoalTargetEntry } from './configurable-goals-fields';
import { useGoalMutation } from './configurable-indicator-editor';
import { configurableGoalsPath, formatGoalValue, goalDirection, rangeLabel, today, unavailable, useGoalResource, validGoalTarget,
  validRange, type Goal, type GoalCatalog, type GoalDetails, type GoalEvidence, type GoalIndicator, type GoalRange, type GoalUnit } from './configurable-goals-data';
import { date, errorText, sellerName } from './presentation';

export function GoalAmounts({ goal }: {goal: Goal}) {
  return <ErpSummaryGrid columns={2} items={[
    {label: `هدف · ${goalDirection(goal.direction)}`, value: formatGoalValue(goal.target, goal.unit)},
    {label: 'عملکرد', value: formatGoalValue(goal.actual, goal.unit)},
    {label: 'درصد تحقق', value: goal.percentage === null ? unavailable : `${goal.percentage.toLocaleString('fa-IR')}٪`},
    {label: 'باقی‌مانده', value: formatGoalValue(goal.remaining, goal.unit)},
  ]}/>;
}

function EvidenceRows({ rows, unit }: {rows: GoalEvidence[]; unit: GoalUnit}) {
  return <ul className="space-y-2">
    {rows.map(row => <li key={row.id} className="flex flex-wrap justify-between gap-2 py-2">
      <span className="break-words">{row.reference} · {date.format(new Date(row.occurredAt))}</span>
      <strong>{formatGoalValue(row.value, unit)}</strong>
      {row.note && <p className="w-full break-words sds-text-secondary">{row.note}</p>}
    </li>)}
  </ul>;
}

export function GoalEvidence({ goal, close }: {goal: Goal; close: () => void}) {
  const {data, error, refresh} = useGoalResource<GoalDetails>(`/goals/${goal.id}`);
  return <ErpSheet open title={goal.label} onClose={close}>
    <div dir="rtl" className="space-y-4">
      {error ? <ErpInlineState kind="error" title={error} action={{label: 'تلاش دوباره', onClick: refresh}}/>
        : !data ? <ErpLoading/> : <>
          <p>{data.goal.sellerName} · {rangeLabel(data.goal)}</p>
          <GoalAmounts goal={data.goal}/>
          <ErpSection title="ریز عملکرد">
            {data.evidence.length ? <EvidenceRows rows={data.evidence} unit={data.goal.unit}/>
              : <ErpInlineState kind="empty" title={data.goal.actual === null ? unavailable : 'در این بازه سندی ثبت نشده است.'}/>}
          </ErpSection>
          <ErpSection title="سابقه هدف"><ul className="space-y-2">
            {data.history.map(row => <li key={row.version} className="flex flex-wrap justify-between gap-2 py-2">
              <span>{row.actorName} · {date.format(new Date(row.createdAt))}</span>
              <strong>{row.archived ? 'بایگانی' : formatGoalValue(row.target, data.goal.unit)}</strong>
            </li>)}
          </ul></ErpSection>
        </>}
    </div>
  </ErpSheet>;
}

export function GoalTargetEditor({ goal, close, saved }: {goal: Goal; close: () => void; saved: () => void}) {
  const [target, setTarget] = useState(goal.target);
  const {pending, error, stale, submit} = useGoalMutation(saved);
  const valid = validGoalTarget(target, goal.unit, goal.direction, goal.templateKey);
  return <ErpSheet open onClose={close} presentation="modal" title="ویرایش مقدار هدف" pending={pending}
    footer={<ErpButton label={stale ? 'بارگذاری هدف‌ها' : 'ثبت تغییر'} variant="solid" disabled={pending || (!valid && !stale)}
      onClick={stale ? saved : () => submit(() => api.put(`${configurableGoalsPath}/goals/${goal.id}`, {target, expectedVersion: goal.version}))}/>}>
    <div dir="rtl" className="space-y-4">
      <p>{goal.label} · {goal.sellerName}</p>
      <p className="sds-text-secondary">{rangeLabel(goal)}</p>
      <GoalTargetEntry label="مقدار هدف" unit={goal.unit} value={target} invalid={Boolean(target && !valid)} disabled={pending || stale} onChange={setTarget}/>
      <p className="sds-text-secondary">برای تغییر شاخص یا بازه، این هدف را بایگانی و هدف جدیدی ثبت کنید.</p>
      {error && <ErpInlineState kind="error" title={error}/>}
    </div>
  </ErpSheet>;
}

export function ArchiveGoalRecord({ record, kind, close, saved }: {
  record: Goal | GoalIndicator; kind: 'goal' | 'indicator'; close: () => void; saved: () => void;
}) {
  const {pending, error, stale, submit} = useGoalMutation(saved);
  const title = kind === 'goal' ? 'بایگانی هدف' : 'بایگانی شاخص';
  return <ErpSheet open onClose={close} presentation="modal" title={title} pending={pending}
    footer={<ErpButton label={stale ? 'بارگذاری دوباره' : title} tone="danger" variant="solid" disabled={pending}
      onClick={stale ? saved : () => submit(() => api.delete(`${configurableGoalsPath}/${kind === 'goal' ? 'goals' : 'indicators'}/${record.id}`, {
        data: {expectedVersion: record.version},
      }))}/>}>
    <div dir="rtl" className="space-y-3">
      <p className="font-semibold">{record.label}</p>
      {'startsOn' in record && <p>{record.sellerName} · {rangeLabel(record)}</p>}
      <p>{kind === 'goal' ? 'هدف از فهرست فعال خارج می‌شود و سابقه آن حفظ می‌شود.' : 'تعیین هدف جدید با این شاخص متوقف می‌شود و هدف‌های ثبت‌شده حفظ می‌شوند.'}</p>
      {error && <ErpInlineState kind="error" title={error}/>}
    </div>
  </ErpSheet>;
}

function GoalPreview({ indicator, range, sellers }: {
  indicator: GoalIndicator; range: GoalRange; sellers: GoalCatalog['sellers'];
}) {
  const [sellerId, setSellerId] = useState(sellers[0].id);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{actual: string | null; evidence?: GoalEvidence[]}>();
  const [error, setError] = useState('');
  async function preview() {
    setPending(true);
    setResult(undefined);
    setError('');
    try {
      const reply = await api.post<{data: {actual: string | null; evidence?: GoalEvidence[]}}>(`${configurableGoalsPath}/preview`, {
        ...range, sellerId, templateKey: indicator.templateKey, filters: indicator.filters,
      });
      setResult(reply.data.data);
    } catch (cause) { setError(errorText(cause)); }
    finally { setPending(false); }
  }
  return <ErpSection title="پیش‌نمایش عملکرد">
    <div className="space-y-3">
      {sellers.length > 1 && <ErpField label="فروشنده پیش‌نمایش"><ErpSearchableSelect aria-label="فروشنده پیش‌نمایش" value={sellerId} disabled={pending}
        onChange={event => {setSellerId(event.target.value); setResult(undefined); setError('');}}>
        {sellers.map(seller => <option key={seller.id} value={seller.id}>{sellerName(seller)}</option>)}
      </ErpSearchableSelect></ErpField>}
      <ErpButton label="محاسبه عملکرد در این بازه" disabled={pending} onClick={preview}/>
      {pending && <ErpLoading/>}
      {error && <ErpInlineState kind="error" title={error}/>}
      {result && <><p className="font-semibold">{formatGoalValue(result.actual, indicator.unit)}</p>
        {Boolean(result.evidence?.length) && <EvidenceRows rows={result.evidence ?? []} unit={indicator.unit}/>}</>}
    </div>
  </ErpSection>;
}

export function GoalAssignment({ catalog, close, saved }: {catalog: GoalCatalog; close: () => void; saved: () => void}) {
  const [indicatorId, setIndicatorId] = useState('');
  const [range, setRange] = useState<GoalRange>({startsOn: '', endsOn: ''});
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [review, setReview] = useState(false);
  const {pending, error, stale, submit} = useGoalMutation(saved);
  const indicators = catalog.indicators.filter(item => !item.archived);
  const indicator = indicators.find(item => item.id === indicatorId);
  const eligible = catalog.sellers.filter(item => !indicator?.departmentId || item.departmentId === indicator.departmentId);
  const selected = eligible.filter(item => targets[item.id] !== undefined);
  function chooseIndicator(id: string) {
    setIndicatorId(id);
    const departmentId = indicators.find(item => item.id === id)?.departmentId;
    if (!departmentId) return;
    setTargets(current => Object.fromEntries(catalog.sellers
      .filter(item => item.departmentId === departmentId && current[item.id] !== undefined)
      .map(item => [item.id, current[item.id]])));
  }
  const visibleSellers = eligible.filter(item => `${sellerName(item)} ${item.username}`.toLowerCase().includes(search.trim().toLowerCase()));
  const endLimit = today();
  const valid = Boolean(indicator && validRange(range) && range.endsOn >= endLimit && selected.length > 0 && selected.length <= 100 &&
    selected.every(item => validGoalTarget(targets[item.id], indicator.unit, indicator.direction, indicator.templateKey)));
  const save = () => {
    if (!indicator || !valid) return;
    return submit(() => api.post(`${configurableGoalsPath}/goals`, {...range, indicatorId, expectedIndicatorVersion: indicator.version,
      targets: selected.map(item => ({sellerId: item.id, target: targets[item.id]})),
    }));
  };
  return <ErpSheet open presentation="modal" size="wide" onClose={close} title="هدف جدید" pending={pending}
    footer={<div className="flex flex-wrap gap-2">
      {review && !stale && <ErpButton label="بازگشت به فرم" disabled={pending} onClick={() => setReview(false)}/>}
      <ErpButton label={stale ? 'بارگذاری دوباره' : review ? 'ثبت هدف‌ها' : 'بررسی هدف‌ها'} variant="solid" disabled={pending || (!valid && !stale)}
        onClick={stale ? saved : review ? save : () => setReview(true)}/>
    </div>}>
    <div dir="rtl" className="space-y-4">
      {review && indicator ? <>
        <ErpSummaryGrid columns={2} items={[
          {label: 'شاخص هدف', value: indicator.label, hint: `نسخه ${indicator.version.toLocaleString('fa-IR')}`},
          {label: 'بازه هدف', value: rangeLabel(range)},
        ]}/>
        <ul className="space-y-2">{selected.map(item => <li key={item.id} className="flex flex-wrap justify-between gap-2">
          <span>{sellerName(item)}</span><strong>{formatGoalValue(targets[item.id], indicator.unit)}</strong>
        </li>)}</ul>
        <GoalPreview range={range} indicator={indicator} sellers={selected}/>
      </> : <>
        <ErpField label="شاخص هدف" required><ErpSearchableSelect aria-label="شاخص هدف" value={indicatorId} onChange={event => chooseIndicator(event.target.value)}>
          <option value="">انتخاب شاخص</option>
          {indicators.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </ErpSearchableSelect></ErpField>
        <GoalRangeFields value={range} onChange={setRange} earliestEnd={endLimit}/>
        <ErpSection title="فروشندگان">
          <div className="space-y-3">
            <ErpField label="جست‌وجوی فروشنده"><ErpInput value={search} onChange={event => setSearch(event.target.value)}/></ErpField>
            {!visibleSellers.length && <ErpInlineState kind="empty" title="فروشنده‌ای یافت نشد."/>}
            {selected.length >= 100 && <p className="sds-text-secondary">حداکثر ۱۰۰ فروشنده در یک ثبت گروهی.</p>}
            <div className="grid gap-1 sm:grid-cols-2">
              {visibleSellers.map(item => <ErpCheckbox key={item.id} label={sellerName(item)} checked={targets[item.id] !== undefined} disabled={selected.length >= 100 && targets[item.id] === undefined}
                onChange={event => { const checked = event.target.checked; setTargets(current => {
                  const next = {...current};
                  if (checked) next[item.id] = '';
                  else delete next[item.id];
                  return next;
                }); }}/>) }
            </div>
          </div>
        </ErpSection>
        {indicator && selected.length > 0 && <ErpSection title={`مقدار هدف · ${goalDirection(indicator.direction)}`}>
          <div className="grid gap-3 sm:grid-cols-2">{selected.map(item => <GoalTargetEntry key={item.id} label={`هدف · ${sellerName(item)}`} unit={indicator.unit}
            value={targets[item.id]} invalid={Boolean(targets[item.id] && !validGoalTarget(targets[item.id], indicator.unit, indicator.direction, indicator.templateKey))}
            onChange={target => setTargets(current => ({...current, [item.id]: target}))}/>)}</div>
        </ErpSection>}
      </>}
      {error && <ErpInlineState kind="error" title={error}/>}
    </div>
  </ErpSheet>;
}
