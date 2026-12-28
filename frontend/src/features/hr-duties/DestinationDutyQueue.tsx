'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { FaInbox, FaSync } from 'react-icons/fa';
import { LuClock3, LuTriangleAlert } from 'react-icons/lu';
import {
  ErpButton, ErpEmptyState, ErpInlineState, ErpField, ErpInput, ErpPage, ErpSegmentedControl, ErpSkeleton,
} from '@/components/erp';
import { hrDutyApi, type DestinationDuty, type DestinationDutySummary, type DestinationDutyView } from './hrDutyApi';
import { initialDestinationDutyState, reduceDestinationDutyState } from './destinationDutyState';
import { useAuth } from '@/contexts/AuthContext';
import { announceCrossWorkspaceDutyChanged, CROSS_WORKSPACE_DUTY_CHANGED_EVENT, requestCrossWorkspaceDutySummary } from '@/features/cross-workspace-duties/crossWorkspaceDutyApi';
import { buildDutyQueueTabs, dutyQueueEmptyTitle, dutyQueueHint } from '@/features/cross-workspace-duties/dutyQueuePresentation';
import { DestinationDutyGroups } from './DestinationDutyGroups';
import { getSalesOperationalErrorMessage } from '@/features/sales/salesOperationalError';

type QueueData = { duties: DestinationDuty[]; view: DestinationDutyView; search: string; nextCursor?: string | null };
type QueueProps = { workspace: string };

export function DestinationDutyQueue(props: QueueProps) {
  const { user } = useAuth();
  return user && <WorkspaceDutyQueue key={`${user.id}:${props.workspace}`} {...props} />;
}

function WorkspaceDutyQueue({ workspace }: QueueProps) {
  const { user } = useAuth();
  const [view, setView] = useState<DestinationDutyView>('assigned');
  const [search, setSearch] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const queueSequence = useRef({ value: 0 });
  const summarySequence = useRef({ value: 0 });
  useEffect(() => {
    const timer = window.setTimeout(() => setHistorySearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const [state, dispatch] = useReducer(reduceDestinationDutyState<QueueData>, initialDestinationDutyState);
  const [summaryState, dispatchSummary] = useReducer(
    reduceDestinationDutyState<DestinationDutySummary>, initialDestinationDutyState,
  );

  const loadSummary = useCallback(async (change?: Event) => {
    if (!user) return;
    const sequence = ++summarySequence.current.value;
    dispatchSummary({ type: 'start' });
    try {
      const summary = await requestCrossWorkspaceDutySummary(user, workspace, change);
      if (sequence !== summarySequence.current.value) return;
      dispatchSummary({ type: 'success', data: summary });
      if (!summary.canManageTriage) setView(current => current === 'triage' ? 'assigned' : current);
    } catch {
      if (sequence === summarySequence.current.value) {
        dispatchSummary({ type: 'failure', message: 'شمارش وظایف در دسترس نیست.' });
      }
    }
  }, [user, workspace]);

  const query = view === 'history' ? historySearch : '';
  const load = useCallback(async (previous?: QueueData) => {
    const sequence = ++queueSequence.current.value;
    dispatch({ type: 'start' });
    try {
      const result: { data: DestinationDuty[]; nextCursor?: string | null } = view === 'history'
        ? (await hrDutyApi.historyPage(workspace, query, previous?.nextCursor ?? undefined)).data
        : (await hrDutyApi.list(workspace, view)).data;
      if (sequence !== queueSequence.current.value) return;
      const duties = result.data;
      dispatch({
        type: 'success',
        data: {
          duties: previous
            ? Array.from(new Map([...previous.duties, ...duties].map(duty => [duty.id, duty])).values())
            : duties,
          view,
          search: query,
          nextCursor: result.nextCursor ?? null,
        },
      });

      const acknowledge = view === 'available' ? hrDutyApi.markAvailableSeen
        : view === 'history' && !query ? hrDutyApi.markHistorySeen : null;
      if (!acknowledge || !duties.length) return;
      const seenThrough = duties.reduce((latest, duty) => duty.updatedAt > latest ? duty.updatedAt : latest, duties[0].updatedAt);
      try {
        await acknowledge(workspace, seenThrough);
        announceCrossWorkspaceDutyChanged();
      } catch {
        // Keep the current count until the receipt can be confirmed.
      }
    } catch (error) {
      if (sequence !== queueSequence.current.value) return;
      dispatch({ type: 'failure', message: getSalesOperationalErrorMessage(error, {
        failedAction: 'به‌روزرسانی وظایف',
        nextStep: 'صفحه را تازه‌سازی و دوباره تلاش کنید.',
      }) });
    }
  }, [view, workspace, query]);

  useEffect(() => {
    const sequence = queueSequence.current;
    void load();
    return () => { sequence.value++; };
  }, [load]);
  useEffect(() => {
    const sequence = summarySequence.current;
    const onChange = (event: Event) => void loadSummary(event);
    void loadSummary();
    window.addEventListener(CROSS_WORKSPACE_DUTY_CHANGED_EVENT, onChange);
    return () => {
      sequence.value++;
      window.removeEventListener(CROSS_WORKSPACE_DUTY_CHANGED_EVENT, onChange);
    };
  }, [loadSummary]);

  const refresh = () => {
    void load();
    void loadSummary();
  };
  const summary = summaryState.data;
  const canDisplayPrevious = state.data?.view !== 'triage' || summary?.canManageTriage;
  const displayedView = state.stale && state.data && canDisplayPrevious ? state.data.view : view;
  const queue = state.data?.view === displayedView && canDisplayPrevious ? state.data : null;
  const options = buildDutyQueueTabs(summary ?? undefined);
  // The summary's dueSoon cutoff includes already overdue work.
  const dueNext = summary ? Math.max(0, summary.dueSoon - summary.overdue) : 0;
  const glassPresentation = ['inventory', 'logistics', 'hr', 'crm', 'security', 'sales', 'purchasing', 'accounting'].includes(workspace);

  return (
    <ErpPage
      appearance={glassPresentation ? 'glass' : undefined}
      title="وظایف بین‌واحدی"
      backHref={`/dashboard/${workspace}`}
      actions={[{ label: 'به‌روزرسانی', icon: FaSync, onClick: refresh, disabled: state.loading }]}
    >
      {queue && state.stale && <ErpInlineState kind="stale" title={`${state.error} آخرین نمایش موفق حفظ شده است.`} action={{ label: 'تلاش دوباره', onClick: () => void load() }} />}
      {summaryState.error && <ErpInlineState
        kind={summaryState.stale ? 'stale' : 'error'}
        title={summaryState.error}
        action={{ label: 'تلاش دوباره', onClick: () => void loadSummary() }}
      />}
      <div className="space-y-3">
        <ErpSegmentedControl appearance="toolbar" mobileDensity="compact"
          options={options} value={displayedView}
          onChange={next => {
            if (next === view && state.error) void load();
            else setView(next);
          }} />
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="sds-text-secondary text-sm leading-6">{dutyQueueHint[displayedView]}</p>
          {summary && displayedView === 'assigned' && (
            <div role="region" aria-label="شاخص‌های کلیدی" className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <span className="sds-text-secondary inline-flex items-center gap-2">
                <LuClock3 className="size-4 text-[var(--sds-warning)]" aria-hidden="true" />
                <span>مهلت در ۲۴ ساعت آینده</span>
                <strong className="sds-text-primary">{dueNext.toLocaleString('fa-IR')}</strong>
              </span>
              <span className={`inline-flex items-center gap-2 ${summary.overdue ? 'text-[var(--sds-danger)]' : 'sds-text-secondary'}`}>
                <LuTriangleAlert className="size-4" aria-hidden="true" />
                <span>گذشته از موعد</span>
                <strong>{summary.overdue.toLocaleString('fa-IR')}</strong>
              </span>
            </div>
          )}
        </div>
        {!summary && summaryState.loading && <ErpSkeleton lines={1} label="در حال بارگذاری شمارش وظایف" />}
        {displayedView === 'history' && <ErpField label="جست‌وجوی سوابق">
          <ErpInput type="search" value={search} onChange={event => setSearch(event.target.value)}
            placeholder="شماره قرارداد، نام مشتری یا عنوان وظیفه" maxLength={200} />
        </ErpField>}
      </div>
      {state.loading && <ErpSkeleton lines={queue ? 1 : 5} label="در حال بارگذاری وظایف" />}
      {!queue && state.error && <ErpInlineState
        kind="error" title={state.error} action={{ label: 'تلاش دوباره', icon: FaSync, onClick: () => void load() }}
      />}
      {queue && (queue.duties.length === 0 ? (
        <ErpEmptyState
          title={displayedView === 'history' && queue.search ? 'سابقه‌ای با این عبارت پیدا نشد.' : dutyQueueEmptyTitle(displayedView)}
          icon={FaInbox}
        />
      ) : (
        user && <DestinationDutyGroups key={displayedView}
          userId={user.id} workspace={workspace} view={displayedView} duties={queue.duties}
          hasMore={Boolean(queue.nextCursor)} disabled={state.loading || state.stale}
          onClaimed={() => setView('assigned')} />
      ))}
      {queue?.nextCursor && displayedView === view && queue.search === query && <ErpButton
        label="نمایش سوابق بیشتر"
        disabled={state.loading}
        onClick={() => void load(queue)}
      />}
    </ErpPage>
  );
}
