import { useState } from 'react';
import { ErpBadge, ErpButton, ErpCard, ErpCheckbox, ErpDisclosure, ErpField, ErpInlineState, ErpLoading,
  ErpSearchableSelect, ErpSection } from '@/components/erp';
import { configurableGoalsChanged, goalDirection, goalUnits, rangeLabel, saleKinds, today, useGoalResource, validRange,
  type Goal, type GoalCatalog, type GoalIndicator, type GoalList, type GoalRange } from './configurable-goals-data';
import { GoalRangeFields } from './configurable-goals-fields';
import { ArchiveGoalRecord, GoalAmounts, GoalAssignment, GoalEvidence, GoalTargetEditor } from './configurable-goal-sheets';
import { IndicatorEditor } from './configurable-indicator-editor';
import { TeamGoals } from './team-goals';

type Comparison = GoalRange & { indicatorId: string; indicatorVersion?: number };
const emptyComparison: Comparison = {indicatorId: '', startsOn: '', endsOn: ''};
type Sheet = {kind: 'assign'} | {kind: 'indicator-editor'; indicator?: GoalIndicator} |
  {kind: 'archive-indicator'; indicator: GoalIndicator} | {kind: 'evidence' | 'adjust' | 'archive-goal'; goal: Goal};

export function ConfigurableGoals() {
  const catalogResource = useGoalResource<GoalCatalog>('/catalog');
  const [page, setPage] = useState(1);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [draft, setDraft] = useState<Comparison>(emptyComparison);
  const [comparison, setComparison] = useState<Comparison>();
  const [sheet, setSheet] = useState<Sheet>();
  const catalog = catalogResource.data;
  const canManage = Boolean(catalog?.canManage);
  const listing = useGoalResource<GoalList>('/goals', {...comparison, page, includeArchived: canManage && includeArchived || undefined});
  const close = () => setSheet(undefined);
  const goalsSaved = () => { close(); setPage(1); listing.refresh(); window.dispatchEvent(new Event(configurableGoalsChanged)); };
  const indicatorsSaved = () => { goalsSaved(); catalogResource.refresh(); };
  const apply = (next?: Comparison) => { setComparison(next); setPage(1); };
  const compareGoal = (goal: Goal) => {
    const next = {indicatorId: goal.indicatorId, indicatorVersion: goal.indicatorVersion, startsOn: goal.startsOn, endsOn: goal.endsOn};
    setDraft(next);
    apply(next);
  };
  const clearComparison = () => { setDraft(emptyComparison); apply(); };
  const now = today();
  const visiblePage = listing.data?.page ?? page;
  const canAssign = Boolean(catalog?.sellers.length && catalog.indicators.some(item => !item.archived));

  if (catalogResource.error) return <ErpInlineState kind="error" title={catalogResource.error} action={{label: 'تلاش دوباره', onClick: catalogResource.refresh}}/>;
  if (!catalog) return <ErpLoading/>;
  return <div dir="rtl" className="space-y-4">
    {canManage && <ErpDisclosure title="شاخص‌ها">
      <div className="space-y-3">
        {!catalog.indicators.length && <ErpInlineState kind="empty" title="شاخصی تعریف نشده است."/>}
        <div className="grid gap-3 md:grid-cols-2">
          {catalog.indicators.map(indicator => {
            const template = catalog.templates.find(item => item.key === indicator.templateKey);
            return <ErpCard key={indicator.id} className="min-w-0 space-y-2 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="min-w-0 break-words font-bold">{indicator.label}</h3>
                {indicator.archived && <ErpBadge>بایگانی</ErpBadge>}
              </div>
              <p className="sds-text-secondary">{template?.label} · {goalDirection(indicator.direction)} · {goalUnits[indicator.unit]} · نسخه {indicator.version.toLocaleString('fa-IR')}</p>
              {indicator.filters.saleKind && <p className="sds-text-secondary">نوع فروش · {saleKinds[indicator.filters.saleKind as keyof typeof saleKinds]}</p>}
              {indicator.editable && !indicator.archived && <div className="flex flex-wrap gap-2">
                <ErpButton label="ویرایش شاخص" onClick={() => setSheet({kind: 'indicator-editor', indicator})}/>
                <ErpButton label="بایگانی شاخص" tone="danger" onClick={() => setSheet({kind: 'archive-indicator', indicator})}/>
              </div>}
            </ErpCard>;
          })}
        </div>
      </div>
    </ErpDisclosure>}
    <TeamGoals catalog={catalog}/>
    <ErpSection title={canManage ? 'هدف‌های فردی فروشندگان' : 'هدف‌های فردی من'}>
      <div className="space-y-4">
        {canManage && <>
          <div className="flex flex-wrap items-center gap-3">
            <ErpButton label="شاخص جدید" variant={canAssign ? "outline" : "solid"} onClick={() => setSheet({kind: 'indicator-editor'})}/>
            {canAssign && <ErpButton label="هدف جدید" variant="solid" onClick={() => setSheet({kind: 'assign'})}/>}
            <ErpCheckbox label="نمایش هدف‌های بایگانی‌شده" checked={includeArchived} onChange={event => {setIncludeArchived(event.target.checked); setPage(1);}}/>
          </div>
          <ErpDisclosure title="مقایسه فروشندگان در یک بازه">
            <div className="space-y-3">
              <ErpField label="شاخص مقایسه بازه‌ای" required><ErpSearchableSelect aria-label="شاخص مقایسه بازه‌ای" value={draft.indicatorId}
                onChange={event => {
                  const indicator = catalog.indicators.find(item => item.id === event.target.value);
                  setDraft(current => ({...current, indicatorId: event.target.value, indicatorVersion: indicator?.version}));
                }}>
                <option value="">انتخاب شاخص</option>
                {catalog.indicators.map(item => <option key={item.id} value={item.id}>{item.label}{item.archived ? ' (بایگانی)' : ''}</option>)}
              </ErpSearchableSelect></ErpField>
              <GoalRangeFields value={draft} onChange={range => setDraft(current => ({...current, ...range}))} clearable/>
              <ErpButton label="نمایش مقایسه" disabled={!draft.indicatorId || !validRange(draft)} onClick={() => apply(draft)}/>
            </div>
          </ErpDisclosure>
          {comparison && <ErpCard className="flex flex-wrap items-center justify-between gap-2 p-3">
            <p className="break-words font-semibold">{rangeLabel(comparison)}{comparison.indicatorVersion ? ` · نسخه ${comparison.indicatorVersion.toLocaleString('fa-IR')}` : ''}</p>
            <ErpButton label="حذف فیلتر مقایسه" onClick={clearComparison}/>
          </ErpCard>}
        </>}
        {listing.error ? <ErpInlineState kind="error" title={listing.error} action={{label: 'تلاش دوباره', onClick: listing.refresh}}/>
          : !listing.data ? <ErpLoading/>
          : !listing.data.goals.length ? <ErpInlineState kind="empty" title="هدفی یافت نشد."/>
          : <div className="grid gap-3 lg:grid-cols-2">{listing.data.goals.map(goal => {
            const editable = canManage && goal.editable && !goal.archived && goal.endsOn >= now;
            return <ErpCard key={goal.id} className="min-w-0 p-4">
              <div role="group" aria-label={`${goal.label} · ${goal.sellerName}`} className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="min-w-0 break-words font-bold">{goal.label}</h3>
                  {goal.archived ? <ErpBadge>بایگانی</ErpBadge> : goal.endsOn < now ? <ErpBadge>پایان‌یافته</ErpBadge> : goal.startsOn > now ? <ErpBadge>آینده</ErpBadge> : <ErpBadge tone="success">فعال</ErpBadge>}
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1 sds-text-secondary">
                  {canManage && <span className="break-words">{goal.sellerName}</span>}
                  <span>{rangeLabel(goal)}</span><span>نسخه شاخص {goal.indicatorVersion.toLocaleString('fa-IR')}</span>
                </div>
                <GoalAmounts goal={goal}/>
                <div className="flex flex-wrap gap-2">
                  <ErpButton label="ریز عملکرد و سابقه" onClick={() => setSheet({kind: 'evidence', goal})}/>
                  {canManage && <ErpButton label="مقایسه همین بازه" onClick={() => compareGoal(goal)}/>}
                  {editable && <ErpButton label="ویرایش مقدار هدف" onClick={() => setSheet({kind: 'adjust', goal})}/>}
                  {editable && <ErpButton label="بایگانی هدف" tone="danger" onClick={() => setSheet({kind: 'archive-goal', goal})}/>}
                </div>
              </div>
            </ErpCard>;
          })}</div>}
        {listing.data?.pages && listing.data.pages > 1 ? <div className="flex flex-wrap items-center gap-2">
          <ErpButton label="قبلی" disabled={visiblePage <= 1} onClick={() => setPage(visiblePage - 1)}/>
          <span>{visiblePage.toLocaleString('fa-IR')} از {listing.data.pages.toLocaleString('fa-IR')}</span>
          <ErpButton label="بعدی" disabled={visiblePage >= listing.data.pages} onClick={() => setPage(visiblePage + 1)}/>
        </div> : null}
      </div>
    </ErpSection>
    {sheet?.kind === 'assign' && <GoalAssignment catalog={catalog} close={close} saved={() => { clearComparison(); goalsSaved(); }}/>}
    {sheet?.kind === 'indicator-editor' && <IndicatorEditor indicator={sheet.indicator} templates={catalog.templates} close={close} saved={indicatorsSaved}/>}
    {sheet?.kind === 'archive-indicator' && <ArchiveGoalRecord kind="indicator" record={sheet.indicator} close={close} saved={indicatorsSaved}/>}
    {sheet?.kind === 'evidence' && <GoalEvidence goal={sheet.goal} close={close}/>}
    {sheet?.kind === 'adjust' && <GoalTargetEditor goal={sheet.goal} close={close} saved={goalsSaved}/>}
    {sheet?.kind === 'archive-goal' && <ArchiveGoalRecord kind="goal" record={sheet.goal} close={close} saved={goalsSaved}/>}
  </div>;
}
