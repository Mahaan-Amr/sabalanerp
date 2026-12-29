'use client';
import { useCallback, useEffect, useState } from 'react';
import PersianCalendar from '@/lib/persian-calendar';
import api from '@/lib/api';
import { ErpButton, ErpCard, ErpCheckbox, ErpField, ErpInlineState, ErpSearchableSelect, ErpSheet, ErpTextarea } from '@/components/erp';
type Case = { personnelId: string; name: string; date: string; evidenceHash: string; issues: string[]; issueLabels: string[]; requiredMinutes: number | null; canConfirm: boolean; handoverRequired?: boolean };
type Assignee = { userId: string; user: { firstName: string; lastName: string } };
export default function AttendanceAbsenceCases({ assignees, onChange, onDay }: { onDay?: (id: string, date: string) => void; assignees: Assignee[]; onChange?: () => void | Promise<void> }) {
  const [rows, setRows] = useState<Case[]>([]), [selected, setSelected] = useState<Case | null>(null), [reason, setReason] = useState(''), [absent, setAbsent] = useState(false), [noAuthorization, setNoAuthorization] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [canManageDays, setCanManageDays] = useState(false);
  const [handoverRequired, setHandoverRequired] = useState(false);
  const [handoverOpen, setHandoverOpen] = useState(false);
  const [assigneeId, setAssigneeId] = useState('');
  const [handoverReason, setHandoverReason] = useState('');
  const [handoverBusy, setHandoverBusy] = useState(false);
  const [handoverError, setHandoverError] = useState('');
  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/attendance-device/absence-cases');
      setRows((data.data as Case[]).filter(row => row.handoverRequired !== false ||
        row.issues.some(issue => issue !== 'UNKNOWN_TIME')));
      setCanManageDays(data.canManageDays === true);
      setHandoverRequired(data.handoverRequired === true);
    } catch (error) {
      setHandoverRequired(false);
      throw error;
    }
  }, []);
  useEffect(() => {
    void load().catch(() => setError('دریافت روزهای نیازمند رسیدگی ناموفق بود.'));
    const timer = setInterval(() => { void load().catch(() => undefined); }, 15000);
    return () => clearInterval(timer);
  }, [load]);
  const submitHandover = async () => {
    if (!handoverRequired || !assigneeId || !handoverReason.trim() || handoverBusy) return;
    setHandoverBusy(true);
    setHandoverError('');
    try {
      await api.post('/attendance-device/handover', { assigneeId, reason: handoverReason });
      setHandoverRequired(false);
      setHandoverOpen(false);
      await load();
      await onChange?.();
    } catch (error: any) {
      setHandoverError(error.response?.data?.error || 'ثبت تحویل ناموفق بود.');
    } finally {
      setHandoverBusy(false);
    }
  };
  const confirm = async () => {
    if (!selected) return;
    setBusy(true); setError('');
    try { await api.post('/attendance-device/absence-decisions', { personnelId: selected.personnelId, date: selected.date, evidenceHash: selected.evidenceHash, reason, confirmedAbsent: absent, confirmedNoAuthorization: noAuthorization }); setSelected(null); await load(); onChange?.(); }
    catch (e: any) { setError(e.response?.data?.error || 'ثبت تصمیم ناموفق بود.'); }
    finally { setBusy(false); }
  };
  return <div className="space-y-2">
    {error && !selected && <ErpInlineState kind="error" title={error} />}
    {rows.length > 0 && <ErpInlineState kind="stale" title={`${rows.length.toLocaleString('fa-IR')} روز حضور نیازمند تعیین تکلیف است.`} guidance="تاریخ و شواهد هر نفر را بررسی کنید." destination={{id:"attendance-absence-list",label:"بررسی روزها"}} />}
    <div id="attendance-absence-list" className="space-y-2">
      {([true, false] as const).map(guard => {
        const group = rows.filter(row => (row.handoverRequired !== false) === guard);
        if (!group.length) return null;
        return <div key={String(guard)} className="space-y-2">
          <strong>{guard ? 'رسیدگی نگهبانی' : 'پیگیری بدون الزام تحویل شیفت'} · {group.length.toLocaleString('fa-IR')} روز</strong>
          {group.some(row => row.issues.includes('MISSING_PRESENCE')) && <p>نبود اسکن به‌تنهایی غیبت را ثابت نمی‌کند.</p>}
          {group.map(row => {
            const hr = row.issues.some(issue => ['SCHEDULE_UNCONFIGURED', 'REST_UNASSIGNED'].includes(issue));
            const movement = row.issues.some(issue => ['UNKNOWN_TIME', 'MISSING_PRESENCE', 'OVERLAPPING_ATTENDANCE', 'AMBIGUOUS_DEVICE', 'LEAVE_PRESENCE_CONFLICT'].includes(issue));
            const date = PersianCalendar.toPersian(row.date);
            return <ErpCard className="space-y-2 p-3" key={row.evidenceHash}>
              <strong>{row.name} · {date}</strong>
              <p className="text-sm sds-text-secondary">{row.issueLabels.join(' · ')}</p>
              {row.issues.some(issue => ['PENDING_AUTHORITY', 'OVERLAPPING_LEAVE', 'LEAVE_PRESENCE_CONFLICT'].includes(issue)) &&
                <ErpButton label="بررسی مجوزها و مأموریت‌ها" href="/dashboard/security/exceptions" variant="ghost" />}
              {hr && <p className="text-sm">تکمیل برنامه یا استراحت بر عهده منابع انسانی است.</p>}
              <div className="flex flex-wrap gap-2">
                {hr && canManageDays && <ErpButton label="تکمیل تنظیمات این روز" href={`/dashboard/hr/personnel/attendance-rest?${new URLSearchParams({ personnelId: row.personnelId, date: row.date })}`} />}
                {movement && (onDay ? <ErpButton label="بررسی تردد این روز" onClick={() => onDay(row.personnelId, date)} />
                  : <ErpButton label="بررسی تردد این روز" href={`/dashboard/security/attendance?${new URLSearchParams({ date, person: row.personnelId })}`} />)}
                {row.canConfirm && <ErpButton label="ثبت واقعیت عدم حضور" tone="warning" onClick={() => { setSelected(row); setReason(''); setAbsent(false); setNoAuthorization(false); setError(''); }} />}
              </div>
            </ErpCard>;
          })}
        </div>;
      })}
    </div>
    {handoverRequired && <ErpButton label="تحویل موارد به شیفت بعد" onClick={() => {
      setAssigneeId('');
      setHandoverReason('');
      setHandoverError('');
      setHandoverOpen(true);
    }} />}
    {handoverError && !handoverOpen && <ErpInlineState kind="error" title={handoverError} />}
    <ErpSheet presentation="modal" open={handoverOpen} pending={handoverBusy} onClose={() => setHandoverOpen(false)}
      title="تحویل موارد به شیفت بعد" footer={<ErpButton label="ثبت تحویل"
        disabled={handoverBusy || !handoverRequired || !assigneeId || !handoverReason.trim()} onClick={submitHandover} />}>
      <div className="space-y-4">
        <ErpField label="مسئول پیگیری"><ErpSearchableSelect aria-label="مسئول پیگیری" value={assigneeId} onChange={e => setAssigneeId(e.target.value)}>
          <option value="">انتخاب کنید</option>
          {assignees.map(a => <option key={a.userId} value={a.userId}>{a.user.firstName} {a.user.lastName}</option>)}
        </ErpSearchableSelect></ErpField>
        <ErpField label="دلیل"><ErpTextarea value={handoverReason} onChange={e => setHandoverReason(e.target.value)} /></ErpField>
        {handoverError && <ErpInlineState kind="error" title={handoverError} />}
      </div>
    </ErpSheet>
    <ErpSheet presentation="modal" open={Boolean(selected)} pending={busy} onClose={() => !busy && setSelected(null)} title={`تعیین تکلیف عدم حضور ${selected?.name || ''}`} footer={<ErpButton label="ثبت تصمیم حسابرسی‌شده" disabled={busy || !absent || !noAuthorization || !reason.trim()} onClick={confirm} />}>
      <div className="space-y-4"><ErpInlineState kind="stale" title="این تصمیم کسری روز را قطعی می‌کند؛ ورود یا خروج فرضی نمی‌سازد و تصمیم کسر حقوق نیست." />
        <ErpCheckbox label="عدم حضور واقعی در ساعات موظفی پوشش‌داده‌نشده این روز را تأیید می‌کنم" checked={absent} onChange={e => setAbsent(e.target.checked)} />
        <ErpCheckbox label="برای ساعات پوشش‌داده‌نشده، مجوز مرخصی یا مأموریت دیگری وجود ندارد" checked={noAuthorization} onChange={e => setNoAuthorization(e.target.checked)} />
        <ErpField label="دلیل و مبنای بررسی"><ErpTextarea value={reason} onChange={e => setReason(e.target.value)} /></ErpField>{error && <ErpInlineState kind="error" title={error} />}
      </div>
    </ErpSheet>
  </div>;
}
