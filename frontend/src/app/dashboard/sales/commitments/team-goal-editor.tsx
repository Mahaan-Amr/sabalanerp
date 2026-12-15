import { useRef, useState } from 'react';
import { ErpButton, ErpCheckbox, ErpField, ErpInlineState, ErpInput, ErpSearchableSelect, ErpSection, ErpSheet } from '@/components/erp';
import api from '@/lib/api';
import { createClientRequestId } from '@/lib/requestIdentity';
import { useGoalMutation } from './configurable-indicator-editor';
import { GoalRangeFields, GoalTargetEntry } from './configurable-goals-fields';
import { goalDirection, rangeLabel, today, validGoalTarget, validRange, type GoalCatalog,
  type GoalRange, type GoalTemplate } from './configurable-goals-data';
import { sellerName, validTarget, type MonthView } from './presentation';
import { teamGoalsPath, type TeamGoal } from './team-goals-data';

export type TeamGoalPeriod = {view: MonthView; catalog?: never} | {view?: never; catalog: GoalCatalog};
type DraftMembers = Record<string, string>;
type Props = TeamGoalPeriod & {goal?: TeamGoal; close: () => void; saved: () => void};
type Metric = Pick<GoalTemplate, 'unit' | 'direction'> & {templateKey: string};

function scaledTarget(value: string) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(12, '0'));
}

export function TeamGoalEditor({view, catalog, goal, close, saved}: Props) {
  const request = useRef<{key: string; id: string} | undefined>(undefined);
  const [name, setName] = useState('');
  const [metric, setMetric] = useState('');
  const [range, setRange] = useState<GoalRange>({startsOn: '', endsOn: ''});
  const [target, setTarget] = useState(goal?.target ?? '');
  const [members, setMembers] = useState<DraftMembers>(() => Object.fromEntries(
    goal?.members.map(member => [member.sellerId, member.target ?? '']) ?? []));
  const [search, setSearch] = useState('');
  const {pending, error, stale, submit} = useGoalMutation(saved);
  const indicators = catalog?.indicators.filter(indicator => !indicator.archived) ?? [];
  const indicator = indicators.find(item => item.id === metric);
  const definition: Metric | undefined = goal ?? indicator ?? (view && metric ? {unit: 'TOMAN', direction: 'AT_LEAST', templateKey: metric} : undefined);
  const sellers = view?.sellers ?? catalog?.sellers ?? [];
  const eligible = sellers.filter(item => !indicator?.departmentId || ('departmentId' in item && item.departmentId === indicator.departmentId));
  const visible = eligible.filter(item => `${sellerName(item)} ${item.username}`.toLowerCase().includes(search.trim().toLowerCase()));
  const selected = goal?.members.map(item => ({id: item.sellerId, name: item.sellerName})) ??
    eligible.filter(item => members[item.id] !== undefined).map(item => ({id: item.id, name: sellerName(item)}));
  const validAmount = (value: string) => Boolean(definition && (view ? validTarget(value) :
    validGoalTarget(value, definition.unit, definition.direction, definition.templateKey)));
  const validPortions = selected.every(item => !members[item.id] || validAmount(members[item.id]));
  const exceeds = Boolean(definition && definition.unit !== 'PERCENT' && validAmount(target) && validPortions &&
    selected.reduce((sum, item) => members[item.id] ? sum + scaledTarget(members[item.id]) : sum, BigInt(0)) > scaledTarget(target));
  const valid = validAmount(target) && selected.length >= 2 && selected.length <= 100 && validPortions && !exceeds &&
    (goal || (Boolean(name.trim()) && (view ? Boolean(metric) : indicator && validRange(range) && range.endsOn >= today())));

  function chooseMetric(key: string) {
    setMetric(key);
    const departmentId = indicators.find(item => item.id === key)?.departmentId;
    if (departmentId) setMembers(current => Object.fromEntries((catalog?.sellers ?? []).filter(item =>
      item.departmentId === departmentId && current[item.id] !== undefined).map(item => [item.id, current[item.id]])));
  }

  function save() {
    if (!valid) return;
    const amounts = {target, members: selected.map(item => ({sellerId: item.id, target: members[item.id] || null}))};
    if (goal) {
      void submit(() => api.put(`${teamGoalsPath}/${goal.id}`, {...amounts, expectedVersion: goal.version}));
      return;
    }
    const period = view ? {month: view.month, metric} : {...range, indicatorId: indicator?.id, expectedIndicatorVersion: indicator?.version};
    const body = {...amounts, ...period, name};
    const key = JSON.stringify(body);
    if (request.current?.key !== key) request.current = {key, id: createClientRequestId()};
    const requestId = request.current.id;
    void submit(() => api.post(teamGoalsPath, {...body, requestId}));
  }

  return <ErpSheet open presentation="modal" size="wide" title={goal ? 'ویرایش هدف تیمی' : 'هدف تیمی جدید'} pending={pending} onClose={close}
    footer={<ErpButton label={stale ? 'بارگذاری دوباره' : 'ثبت هدف تیمی'} variant="solid"
      disabled={pending || (!stale && !valid)} onClick={stale ? saved : save}/>}>
    <div dir="rtl" className="space-y-4">
      {goal ? <p className="break-words font-semibold">{goal.name} · {goal.label} · {rangeLabel(goal)}</p> : <>
        <ErpField label="عنوان هدف تیمی" required><ErpInput value={name} onChange={event => setName(event.target.value)} maxLength={120} disabled={pending}/></ErpField>
        <ErpField label="شاخص هدف تیمی" required>
          <ErpSearchableSelect aria-label="شاخص هدف تیمی" value={metric} onChange={event => chooseMetric(event.target.value)} disabled={pending}>
            <option value="">انتخاب شاخص</option>
            {view ? view.metrics.map(item => <option key={item.key} value={item.key}>{item.label}</option>) :
              indicators.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </ErpSearchableSelect>
        </ErpField>
        {!view && <GoalRangeFields value={range} onChange={setRange} earliestEnd={today()} disabled={pending}/>}
        <ErpSection title="اعضای تیم">
          <div className="space-y-3">
            <ErpField label="جست‌وجوی عضو تیم"><ErpInput value={search} onChange={event => setSearch(event.target.value)} disabled={pending}/></ErpField>
            {!visible.length && <ErpInlineState kind="empty" title="فروشنده‌ای یافت نشد."/>}
            <div className="grid gap-1 sm:grid-cols-2">{visible.map(item => <ErpCheckbox key={item.id} label={sellerName(item)}
              checked={members[item.id] !== undefined} disabled={pending || (selected.length >= 100 && members[item.id] === undefined)}
              onChange={event => {
                const checked = event.target.checked;
                setMembers(current => {
                  const next = {...current};
                  if (checked) next[item.id] = '';
                  else delete next[item.id];
                  return next;
                });
              }}/>)}</div>
            <p className="sds-text-secondary">دست‌کم دو فروشنده انتخاب کنید. اعضا پس از ثبت ثابت می‌مانند.</p>
          </div>
        </ErpSection>
      </>}
      {definition && <>
        <GoalTargetEntry label={`هدف کل تیم · ${goalDirection(definition.direction)}`} unit={definition.unit} value={target}
          invalid={Boolean(target && !validAmount(target))} disabled={pending || stale} onChange={setTarget}/>
        {selected.length > 0 && <ErpSection title="هدف‌های فردی (اختیاری)">
          <div className="grid gap-3 sm:grid-cols-2">{selected.map(item => <GoalTargetEntry key={item.id} label={`هدف فردی · ${item.name}`}
            unit={definition.unit} value={members[item.id]} required={false} invalid={Boolean(members[item.id] && !validAmount(members[item.id]))}
            disabled={pending || stale} onChange={value => setMembers(current => ({...current, [item.id]: value}))}/>)}</div>
        </ErpSection>}
      </>}
      {exceeds && <ErpInlineState kind="error" title="مجموع هدف‌های فردی نباید از هدف تیم بیشتر باشد."/>}
      {error && <ErpInlineState kind="error" title={error}/>}
    </div>
  </ErpSheet>;
}
