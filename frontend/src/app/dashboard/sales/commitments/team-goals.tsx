import { useState } from 'react';
import { ErpBadge, ErpButton, ErpCard, ErpCheckbox, ErpInlineState, ErpLoading, ErpSection, ErpSheet, ErpSummaryGrid } from '@/components/erp';
import api from '@/lib/api';
import { useGoalMutation } from './configurable-indicator-editor';
import { configurableGoalsChanged, formatGoalValue, rangeLabel, today, unavailable, useSalesGoalResource } from './configurable-goals-data';
import { date } from './presentation';
import { TeamGoalEditor, type TeamGoalPeriod } from './team-goal-editor';
import { teamGoalsPath, type TeamGoal, type TeamGoalList, type TeamGoalRevision } from './team-goals-data';

type Sheet = {kind: 'create'} | {kind: 'edit' | 'archive' | 'history'; goal: TeamGoal};
const percentage = (value: number | null) => value === null ? unavailable : `${value.toLocaleString('fa-IR')}٪`;

function TeamGoalSummary({goal, open}: {goal: TeamGoal; open: (sheet: Sheet) => void}) {
  const now = today();
  return <ErpCard className="min-w-0 space-y-3 p-4">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="break-words font-bold">{goal.name}</h3>
      {goal.archived ? <ErpBadge>بایگانی</ErpBadge> : goal.endsOn < now ? <ErpBadge>پایان‌یافته</ErpBadge> :
        goal.startsOn > now ? <ErpBadge>آینده</ErpBadge> : <ErpBadge tone="success">فعال</ErpBadge>}
    </div>
    <p className="break-words sds-text-secondary">{goal.label}{!goal.month && ` · ${rangeLabel(goal)}`}</p>
    <ErpSummaryGrid columns={2} items={[
      {label: 'هدف کل تیم', value: formatGoalValue(goal.target, goal.unit)},
      {label: 'عملکرد کل تیم', value: formatGoalValue(goal.actual, goal.unit)},
      {label: 'درصد تحقق تیم', value: percentage(goal.percentage)},
      {label: 'باقی‌مانده', value: formatGoalValue(goal.remaining, goal.unit)},
    ]}/>
    <ul className="space-y-2">{goal.members.map(member => <li key={member.sellerId} className="space-y-2 py-2">
      <h4 className="break-words font-semibold">{member.sellerName}</h4>
      <ErpSummaryGrid columns={2} items={[
        {label: goal.unit === 'PERCENT' ? 'عملکرد فروشنده' : 'سهم فروشنده',
          value: formatGoalValue(member.actual, goal.unit),
          hint: member.share === null ? undefined : `${percentage(member.share)} از عملکرد تیم`},
        {label: 'هدف فردی', value: member.target === null ? 'تعیین نشده' : formatGoalValue(member.target, goal.unit),
          hint: member.percentage === null ? undefined : `تحقق فردی · ${percentage(member.percentage)}`},
      ]}/>
    </li>)}</ul>
    <div className="flex flex-wrap gap-2">
      <ErpButton label="سابقه هدف تیمی" onClick={() => open({kind: 'history', goal})}/>
      {goal.editable && <>
        <ErpButton label="ویرایش هدف تیمی" onClick={() => open({kind: 'edit', goal})}/>
        <ErpButton label="بایگانی هدف تیمی" tone="danger" onClick={() => open({kind: 'archive', goal})}/>
      </>}
    </div>
  </ErpCard>;
}

function TeamGoalHistory({goal, close}: {goal: TeamGoal; close: () => void}) {
  const history = useSalesGoalResource<TeamGoalRevision[]>(`${teamGoalsPath}/${goal.id}/history`);
  return <ErpSheet open title="سابقه هدف تیمی" onClose={close}>
    <div dir="rtl" className="space-y-3">
      <p className="break-words font-semibold">{goal.name}</p>
      {history.error ? <ErpInlineState kind="error" title={history.error} action={{label: 'تلاش دوباره', onClick: history.refresh}}/> :
        !history.data ? <ErpLoading/> : <ul className="space-y-3">{history.data.map(revision => <li key={revision.version}>
          <ErpCard className="space-y-2 p-4">
            <p>{date.format(new Date(revision.createdAt))}{revision.actorName && ` · ${revision.actorName}`}</p>
            <p>{revision.archived ? 'بایگانی · ' : ''}هدف کل تیم · {formatGoalValue(revision.target, goal.unit)}</p>
            {revision.members.map(member => <p key={member.sellerId} className="break-words sds-text-secondary">
              {member.sellerName} · {member.target === null ? 'تعیین نشده' : formatGoalValue(member.target, goal.unit)}
            </p>)}
          </ErpCard>
        </li>)}</ul>}
    </div>
  </ErpSheet>;
}

function ArchiveTeamGoal({goal, close, saved}: {goal: TeamGoal; close: () => void; saved: () => void}) {
  const {pending, error, stale, submit} = useGoalMutation(saved);
  return <ErpSheet open presentation="modal" title="بایگانی هدف تیمی" pending={pending} onClose={close}
    footer={<ErpButton label={stale ? 'بارگذاری دوباره' : 'بایگانی هدف تیمی'} tone="danger" variant="solid" disabled={pending}
      onClick={stale ? saved : () => submit(() => api.delete(`${teamGoalsPath}/${goal.id}`, {data: {expectedVersion: goal.version}}))}/>}>
    <div className="space-y-3" dir="rtl">
      <p className="break-words font-semibold">{goal.name}</p>
      <p>هدف از فهرست فعال خارج می‌شود و سابقه آن حفظ می‌شود.</p>
      {error && <ErpInlineState kind="error" title={error}/>}
    </div>
  </ErpSheet>;
}

export function TeamGoals(period: TeamGoalPeriod) {
  const {view, catalog} = period;
  const [page, setPage] = useState(1);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [sheet, setSheet] = useState<Sheet>();
  const resource = useSalesGoalResource<TeamGoalList>(teamGoalsPath,
    {kind: view ? 'monthly' : 'ranged', month: view?.month, includeArchived, page});
  const canManage = view?.canManage ?? catalog?.canManage;
  const canCreate = canManage && (view ? !view.locked && view.sellers.length >= 2 :
    catalog && catalog.sellers.length >= 2 && catalog.indicators.some(item => !item.archived));
  const close = () => setSheet(undefined);
  const saved = () => {
    close();
    setPage(1);
    resource.refresh();
    window.dispatchEvent(new Event(configurableGoalsChanged));
  };
  return <ErpSection title="هدف‌های تیمی">
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        {canCreate && <ErpButton label="هدف تیمی جدید" variant="solid" onClick={() => setSheet({kind: 'create'})}/>}
        <ErpCheckbox label="نمایش هدف‌های تیمی بایگانی‌شده" checked={includeArchived}
          onChange={event => {setIncludeArchived(event.target.checked); setPage(1);}}/>
      </div>
      {resource.error ? <ErpInlineState kind="error" title={resource.error} action={{label: 'تلاش دوباره', onClick: resource.refresh}}/> :
        !resource.data ? <ErpLoading/> : resource.data.goals.length ? <div className="grid gap-3 lg:grid-cols-2">
          {resource.data.goals.map(goal => <TeamGoalSummary key={goal.id} goal={goal} open={setSheet}/>)}
        </div> : <ErpInlineState kind="empty" title="هدف تیمی یافت نشد."/>}
      {resource.data && resource.data.pages > 1 && <div className="flex flex-wrap items-center gap-2">
        <ErpButton label="قبلی" disabled={resource.data.page <= 1} onClick={() => setPage(resource.data!.page - 1)}/>
        <span>{resource.data.page.toLocaleString('fa-IR')} از {resource.data.pages.toLocaleString('fa-IR')}</span>
        <ErpButton label="بعدی" disabled={resource.data.page >= resource.data.pages} onClick={() => setPage(resource.data!.page + 1)}/>
      </div>}
    </div>
    {(sheet?.kind === 'create' || sheet?.kind === 'edit') &&
      <TeamGoalEditor {...period} goal={sheet.kind === 'edit' ? sheet.goal : undefined} close={close} saved={saved}/>}
    {sheet?.kind === 'history' && <TeamGoalHistory goal={sheet.goal} close={close}/>}
    {sheet?.kind === 'archive' && <ArchiveTeamGoal goal={sheet.goal} close={close} saved={saved}/>}
  </ErpSection>;
}
