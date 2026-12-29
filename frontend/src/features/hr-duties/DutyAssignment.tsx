'use client';

import { useEffect, useRef, useState } from 'react';
import { LuUserRoundCog, LuUserRoundMinus } from 'react-icons/lu';
import {
  ErpButton, ErpField, ErpFieldView, ErpGlassDropdowns, ErpInlineState,
  ErpSearchableSelect, ErpSheet, ErpSkeleton, ErpSummaryGrid, ErpTextarea,
} from '@/components/erp';
import { announceCrossWorkspaceDutyChanged } from '@/features/cross-workspace-duties/crossWorkspaceDutyApi';
import { hrDutyApi, type DestinationDuty } from './hrDutyApi';

type Props = {
  duty: DestinationDuty;
  workspace: string;
  disabled: boolean;
  onRefresh: () => void;
  scope?: 'default' | 'workspace';
};

type Assignee = { id: string; displayName: string; username: string };
const name = (user: Assignee) => `${user.displayName} · @${user.username}`;

export function DutyAssignment(props: Props) {
  const [mode, setMode] = useState<'assign' | 'remove' | null>(null);
  const { duty } = props;
  if (!duty.canReassign || duty.status !== 'OPEN' || duty.access === 'SHARED') return null;
  const label = duty.currentAssigneeUserId ? 'تغییر مسئول' : 'تعیین مسئول';
  return (
    <>
      <ErpButton size="compact" variant="soft" tone="primary" icon={LuUserRoundCog}
        label={label} disabled={props.disabled} onClick={() => setMode('assign')} />
      {duty.currentAssigneeUserId && (
        <ErpButton size="compact" variant="ghost" tone="danger" icon={LuUserRoundMinus}
          label="حذف مسئول" disabled={props.disabled} onClick={() => setMode('remove')} />
      )}
      {mode && <DutyAssignmentForm {...props} key={JSON.stringify([duty.id, duty.currentAssigneeUserId])}
        removing={mode === 'remove'} label={mode === 'remove' ? 'حذف مسئول' : label} close={() => setMode(null)} />}
    </>
  );
}

function DutyAssignmentForm({ duty, workspace, onRefresh, disabled, scope, label, close, removing }: Props & {
  removing: boolean;
  label: string;
  close: () => void;
}) {
  const [people, setPeople] = useState<Assignee[]>();
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [review, setReview] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const saving = useRef(false);
  const selected = people?.find(person => person.id === target);
  const changingOwner = duty.currentAssigneeUserId !== null;
  const reasonLabel = removing ? 'دلیل حذف مسئول' : 'دلیل تغییر مسئول';
  const valid = (removing ? changingOwner : !!selected) && (!changingOwner || reason.trim().length >= 3) && !disabled && !pending;

  useEffect(() => {
    if (removing) return;
    let current = true;
    hrDutyApi.eligibleAssignees(workspace, duty.id).then(response => {
      if (current) setPeople(response.data.data.filter(person => person.id !== duty.currentAssigneeUserId));
    }).catch(() => {
      if (current) setError('دریافت فهرست افراد مجاز انجام نشد.');
    });
    return () => { current = false; };
  }, [workspace, duty.id, duty.currentAssigneeUserId, attempt, removing]);

  const save = async () => {
    if (!valid || !review || saving.current) return;
    const submit = removing
      ? () => hrDutyApi.unassign(duty, reason.trim())
      : selected ? () => hrDutyApi.reassign(duty, selected.id, changingOwner ? reason.trim() : undefined) : null;
    if (!submit) return;
    saving.current = true;
    setPending(true);
    try {
      await submit();
      announceCrossWorkspaceDutyChanged();
      close();
      onRefresh();
    } catch (failure) {
      const status = (failure as { response?: { status?: number } }).response?.status;
      setError(status === 409 ? 'وضعیت وظیفه تغییر کرده است. فهرست را تازه کنید.'
        : status === 403 ? 'دسترسی یا مسئول فعلی تغییر کرده است. فهرست را تازه کنید.'
          : 'تغییر ثبت نشد. پیش از تلاش دوباره، مسئول فعلی را بررسی کنید.');
      setPending(false);
      saving.current = false;
    }
  };

  return (
    <ErpSheet open presentation="modal" scope={scope} pending={pending}
      onClose={() => { if (!saving.current) close(); }}
      title={review ? removing ? 'تأیید حذف مسئول' : 'تأیید واگذاری' : label}
      footer={<div className="flex flex-wrap justify-end gap-2">
        <ErpButton variant="ghost" label={review && !error ? 'بازگشت' : 'انصراف'} disabled={pending}
          onClick={() => review && !error ? setReview(false) : close()} />
        {error && review
          ? <ErpButton label="به‌روزرسانی فهرست" onClick={() => { close(); onRefresh(); }} />
          : removing || people?.length ? <ErpButton disabled={!valid} tone={removing ? 'danger' : review ? 'warning' : 'primary'}
            label={pending ? 'در حال ثبت…' : removing
              ? review ? 'تأیید و حذف مسئول' : 'بررسی حذف مسئول'
              : review ? 'تأیید و واگذاری' : 'بررسی واگذاری'}
            onClick={() => review ? void save() : setReview(true)} /> : null}
      </div>}>
      <div className="space-y-4">
        <ErpFieldView label="وظیفه" value={duty.fields.title || 'وظیفه بین‌واحدی'} />
        <ErpFieldView label="مسئول فعلی" value={duty.currentAssignee ? name(duty.currentAssignee) : 'بدون مسئول'} />
        {removing && <p className="sds-text-secondary text-sm leading-6">
          وظیفه باز می‌ماند و افراد مجاز واحد می‌توانند آن را بپذیرند. مهلت تغییر نمی‌کند.
        </p>}
        {error ? <ErpInlineState kind="error" title={error} action={review ? undefined : {
          label: 'تلاش دوباره', onClick: () => { setError(''); setAttempt(value => value + 1); },
        }} /> : !removing && !people ? <ErpSkeleton lines={3} label="دریافت افراد مجاز" />
          : !removing && !people?.length ? <ErpInlineState kind="empty" title="فرد دیگری مجوز انجام این کار را ندارد." />
          : review ? <ErpSummaryGrid columns={2} items={[
            { label: 'مسئول جدید', value: selected ? name(selected) : 'بدون مسئول' },
            ...(changingOwner ? [{ label: reasonLabel, value: reason.trim() }] : []),
          ]} /> : (
            <ErpGlassDropdowns>
              {!removing && <ErpField label="مسئول جدید">
                <ErpSearchableSelect value={target} onChange={event => setTarget(event.target.value)}
                  aria-label="مسئول جدید" placeholder="جست‌وجوی نام یا نام کاربری" required>
                  {people?.map(person => <option value={person.id} key={person.id}>{name(person)}</option>)}
                </ErpSearchableSelect>
              </ErpField>}
              {changingOwner && <ErpField label={reasonLabel} hint="حداقل ۳ نویسه" required>
                <ErpTextarea value={reason} onChange={event => setReason(event.target.value)} required rows={3} />
              </ErpField>}
            </ErpGlassDropdowns>
          )}
      </div>
    </ErpSheet>
  );
}
