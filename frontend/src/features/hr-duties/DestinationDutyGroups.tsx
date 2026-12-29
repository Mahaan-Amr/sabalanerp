'use client';

import { useMemo, useState } from 'react';
import { LuChevronLeft, LuClock3, LuLayers3, LuTriangleAlert, LuTruck, LuUserRound, LuUsersRound } from 'react-icons/lu';
import { ErpBadge, ErpButton, ErpDisclosure } from '@/components/erp';
import { dutyStep, groupDuties, visibleDutyCategory, type DutyCategory } from '@/features/cross-workspace-duties/dutyCategories';
import { destinationDutyHref } from '@/features/cross-workspace-duties/dutyDestination';
import type { DestinationDuty, DestinationDutyView } from './hrDutyApi';
import { DutyAssignment } from './DutyAssignment';
import { DestinationDutyClaimAction } from './DestinationDutyClaimAction';

const statusLabel = {
  OPEN: 'باز', COMPLETED: 'تکمیل‌شده', WAIVED: 'جایگزین‌شده', CANCELLED: 'لغوشده',
};

type Props = {
  userId: string;
  workspace: string;
  view: DestinationDutyView;
  duties: DestinationDuty[];
  hasMore: boolean;
  disabled: boolean;
  onClaimed: () => void;
  onRefresh: () => void;
};

function readPreference(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function savePreference(key: string, value: DutyCategory | '') {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The accordion remains usable if browser storage is unavailable.
  }
}

function responsibility(duty: DestinationDuty) {
  if (duty.access === 'SHARED') return 'تصمیم مشترک';
  if (duty.status !== 'OPEN') return duty.currentAssignee?.displayName;
  if (duty.access === 'ASSIGNEE') return 'واگذارشده به من';
  if (!duty.currentAssigneeUserId) return 'بدون مسئول';
  return duty.currentAssignee?.displayName || 'واگذارشده';
}

function DutyRow({ duty, workspace, view, disabled, onClaimed, onRefresh }: Pick<Props, 'workspace' | 'view' | 'disabled' | 'onClaimed' | 'onRefresh'> & {
  duty: DestinationDuty;
}) {
  const step = dutyStep(duty.sourceActionCode);
  const title = duty.fields.title || step?.action || 'وظیفه سازمانی';
  const sellerDispatch = duty.sourceActionCode === 'SELLER_DISPATCH_REVIEW';
  const canClaim = duty.access === 'AVAILABLE' && duty.status === 'OPEN';
  const managing = view === 'triage' && duty.detailAvailable;
  const detailHref = `/dashboard/${workspace}/duties/${duty.id}`;
  const destination = destinationDutyHref(workspace, duty);
  const showDestination = duty.detailAvailable && !canClaim && (!managing || destination !== detailHref);
  const linkOnly = showDestination && !managing;
  const expired = (duty.result as { actionCode?: string } | null)?.actionCode === 'EDIT_PERIOD_EXPIRED';
  const owner = responsibility(duty);
  const OwnerIcon = duty.access === 'SHARED' ? LuUsersRound : LuUserRound;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-t border-[var(--sds-border-subtle)] py-3 last:pb-0 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_fit-content(40%)]">
      <div className={`min-w-0 space-y-1 ${linkOnly ? '' : 'col-span-full lg:col-span-1'}`}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="sds-text-primary break-words text-sm font-semibold [overflow-wrap:anywhere] sm:text-base">{title}</h3>
          <ErpBadge tone={duty.overdue ? 'danger' : duty.status === 'OPEN' ? 'primary' : 'neutral'}>
            {expired ? 'مهلت پایان‌یافته؛ ارجاع به حسابداری' : duty.overdue ? 'معوق' : statusLabel[duty.status]}
          </ErpBadge>
        </div>
        {sellerDispatch && duty.fields.description ? (
          <p className="sds-text-secondary break-words text-sm">{duty.fields.description}</p>
        ) : step && duty.detailAvailable && !title.includes(step.action) && (
          <p className="sds-text-secondary text-sm">{step.action}</p>
        )}
      </div>
      <div className={`sds-text-secondary flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-xs sm:text-sm lg:justify-between ${linkOnly ? '' : 'col-span-full lg:col-span-1'}`}>
        {step && duty.detailAvailable && <span><span className="sr-only">مبدأ </span>{step.source}</span>}
        {owner && <span className="inline-flex min-w-0 items-center gap-1 [overflow-wrap:anywhere]">
          <OwnerIcon className="size-4 shrink-0" aria-hidden="true" />{owner}
        </span>}
        <span className={`inline-flex items-center gap-1 ${duty.overdue ? 'font-semibold text-[var(--sds-danger)]' : ''}`}>
          <LuClock3 className="size-4 shrink-0" aria-hidden="true" />
          <span className="sr-only">مهلت </span>{duty.dueAtDisplay}
        </span>
      </div>
      <div className={`flex min-w-0 flex-wrap items-center justify-end gap-2 ${linkOnly
        ? 'col-start-2 row-span-2 row-start-1 lg:col-start-3 lg:row-span-1'
        : 'col-span-full lg:col-span-1'}`}>
        {canClaim && (
          <DestinationDutyClaimAction duty={duty} disabled={disabled} onClaimed={onClaimed} />
        )}
        {managing && <DutyAssignment duty={duty} workspace={workspace} disabled={disabled} onRefresh={onRefresh} />}
        {managing && (
          <ErpButton size="compact" variant="ghost" label="جزئیات" icon={LuChevronLeft}
            href={detailHref} />
        )}
        {showDestination && (
          <ErpButton size="compact" variant="ghost" className="flex-row-reverse max-sm:[&>span]:sr-only"
            label={sellerDispatch ? 'مشاهده بارگیری' : 'مشاهده وظیفه'}
            icon={sellerDispatch ? LuTruck : LuChevronLeft} href={destination} />
        )}
        {!canClaim && !duty.detailAvailable && (
          <p className="sds-text-secondary text-sm">این سابقه بسته شده و دیگر پیوند عملیاتی ندارد.</p>
        )}
      </div>
    </li>
  );
}

export function DestinationDutyGroups({ userId, workspace, view, duties, hasMore, disabled, onClaimed, onRefresh }: Props) {
  const scope = `sabalan:duties:category:${userId}:${workspace}`;
  const storageKey = `${scope}:${view === 'available' || view === 'triage' ? 'unit' : view}`;
  const groups = useMemo(() => groupDuties(duties), [duties]);
  // The queue remounts this view for each actor, workspace and tab.
  const [preference, setPreference] = useState(() => readPreference(storageKey));
  const active = visibleDutyCategory(groups, preference);

  return (
    <section aria-label="دسته‌بندی وظایف" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="sds-text-primary flex items-center gap-2 text-base font-bold">
          <LuLayers3 className="size-5 text-[var(--sds-accent)]" aria-hidden="true" />نوع وظیفه
        </h2>
        {hasMore && <p className="sds-text-secondary text-sm">تعداد هر دسته فقط شامل سوابق بارگذاری‌شده است.</p>}
      </div>
      {groups.map(({ id, label, icon: Icon, tone, duties: rows, overdue }) => (
        <ErpDisclosure key={id} density="compact" indicator="chevron" focusOnOpen
          open={active === id}
          onOpenChange={open => {
            const next = open ? id : '';
            setPreference(next);
            savePreference(storageKey, next);
          }}
          title={(
            <span className="flex flex-wrap items-center gap-2 sm:gap-3">
              <span className={`sds-tone-${tone} sds-tone-surface inline-flex size-9 shrink-0 items-center justify-center rounded-[var(--sds-radius-control)] sm:size-10`}>
                <Icon className="size-5" aria-hidden="true" />
              </span>
              <span className="sds-text-primary text-sm font-bold sm:text-base">{label}</span>
              <ErpBadge>{rows.length.toLocaleString('fa-IR')}<span className="sr-only"> وظیفه</span></ErpBadge>
              {overdue > 0 && <span className="ms-auto">
                <ErpBadge tone="danger">
                  <LuTriangleAlert className="me-1 size-4 shrink-0" aria-hidden="true" />
                  {overdue.toLocaleString('fa-IR')} معوق
                </ErpBadge>
              </span>}
            </span>
          )}>
          <ul>
            {rows.map(duty => (
              <DutyRow key={duty.id} duty={duty} view={view} workspace={workspace} disabled={disabled} onRefresh={onRefresh}
                onClaimed={() => {
                  savePreference(`${scope}:assigned`, id);
                  onClaimed();
                }} />
            ))}
          </ul>
        </ErpDisclosure>
      ))}
    </section>
  );
}
