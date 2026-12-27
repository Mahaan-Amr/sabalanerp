'use client';
import { useCallback, useEffect, useState } from 'react';
import { ErpButton, ErpCard, ErpField, ErpInlineState, ErpInput, ErpSelect, ErpSheet, ErpTextarea } from '@/components/erp';
import PersianTimePicker from '@/components/PersianTimePicker';
import api from '@/lib/api';

type Gap = { canDeclareNoDuty?: boolean; personnelId: string; name: string; date: string; evidenceHash: string; issues: string[]; issueLabels: string[] };
const endpoint = '/hr/personnel-attendance-rest/days';
const title = (row: Gap) => row.name + ' · ' + new Date(row.date).toLocaleDateString('fa-IR', { timeZone: 'UTC' });

export default function AttendanceDayCompletions() {
  const [rows, setRows] = useState<Gap[]>([]);
  const [selected, setSelected] = useState<Gap | null>(null);
  const [work, setWork] = useState(''), [rest, setRest] = useState('');
  const [start, setStart] = useState(''), [end, setEnd] = useState('');
  const [reason, setReason] = useState(''), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [search, setSearch] = useState(''), [limit, setLimit] = useState(8);
  const [loading, setLoading] = useState(true);
  const open = useCallback((row: Gap) => {
    setSelected(row); setWork(''); setRest(''); setStart(''); setEnd(''); setReason(''); setError(''); setNotice('');
  }, []);
  const load = useCallback(async (focus = false) => {
    setLoading(true); setError('');
    try {
      const response = await api.get(endpoint);
      const days: Gap[] = response.data.data;
      setRows(days.sort((a, b) => b.date.localeCompare(a.date)));
      const params = new URLSearchParams(window.location.search);
      if (focus && params.has('personnelId') && params.has('date')) {
        const match = days.find(d => d.personnelId === params.get('personnelId') && d.date === params.get('date'));
        if (match) open(match);
        else setNotice('برای این فرد و تاریخ، تنظیم ناقصی باقی نمانده است.');
      }
    } catch { setError('دریافت روزهای ناقص ناموفق بود.'); }
    finally { setLoading(false); }
  }, [open]);
  useEffect(() => { void load(true); }, [load]);
  const needsWork = selected?.issues.includes('SCHEDULE_UNCONFIGURED');
  const needsRest = work !== 'off' && selected?.issues.includes('REST_UNASSIGNED');
  const save = async () => {
    if (!selected || busy) return;
    setBusy(true); setError('');
    try {
      await api.post(endpoint, {
        personnelId: selected.personnelId, date: selected.date, evidenceHash: selected.evidenceHash, reason: reason.trim(),
        ...((needsWork || work === 'off') && { workingDay: work === 'work' }),
        ...(work === 'work' && { startTime: start, endTime: end }),
        ...(needsRest && { hasRest: rest === 'yes' }),
      });
      setNotice('تنظیمات ' + title(selected) + ' ذخیره شد. تردد و عدم حضور را نگهبانی بررسی می‌کند.');
      setSelected(null);
      await load();
    } catch (e: any) { setError(e.response?.data?.error || 'ثبت اطلاعات روز ناموفق بود.'); }
    finally { setBusy(false); }
  };
  const filtered = rows.filter(row => title(row).includes(search.trim()));
  return <ErpCard className="space-y-3 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>تکمیل برنامه و استراحت روزهای ناقص ({rows.length.toLocaleString('fa-IR')})</strong>
      <ErpButton label="به‌روزرسانی" variant="ghost" disabled={loading} onClick={() => load()} />
    </div>
    {notice && <ErpInlineState kind="success" title={notice} />}
    {!selected && error && <ErpInlineState kind="error" title={error} />}
    {loading && <p>در حال دریافت روزهای ناقص…</p>}
    {rows.length > 0 && <ErpInput aria-label="جستجوی روزهای ناقص" placeholder="نام یا تاریخ شمسی" value={search} onChange={e => { setSearch(e.target.value); setLimit(8); }} />}
    {filtered.slice(0, limit).map(row => <div key={row.evidenceHash} className="flex flex-wrap items-center justify-between gap-2">
      <div><strong>{title(row)}</strong><p className="text-sm sds-text-secondary">{row.issueLabels.join(' · ')}</p></div>
      <ErpButton label="تکمیل این روز" disabled={loading} onClick={() => open(row)} />
    </div>)}
    {filtered.length > limit && <ErpButton label="نمایش موارد بیشتر" onClick={() => setLimit(limit + 12)} />}
    <ErpSheet presentation="modal" open={Boolean(selected)} pending={busy} onClose={() => { setSelected(null); setError(''); }}
      title={selected ? title(selected) : 'تکمیل روز'} footer={<ErpButton label="ثبت فقط برای همین روز" disabled={busy || !reason.trim() ||
        Boolean((needsWork || selected?.canDeclareNoDuty) && !work) || Boolean(needsRest && !rest) || (work === 'work' && (!start || !end || start === end))} onClick={save} />}>
      <div className="space-y-4">
        <p>این ثبت فقط برای همین روز است و قابل بازنویسی نیست. برنامه هفتگی و ساعت‌های تردد تغییر نمی‌کنند.</p>
        {selected?.canDeclareNoDuty && <ErpField label="وضعیت موظفی روز گذشته">
          <ErpSelect value={work} onChange={e => setWork(e.target.value)}>
            <option value="">انتخاب کنید</option><option value="scheduled">موظف طبق برنامه ثبت‌شده</option>
            <option value="off">بدون موظفی فقط در این روز</option>
          </ErpSelect>
        </ErpField>}
        {work === 'off' && <p>برای این روز موظفی و کسری صفر می‌شود. هیچ تردد یا غیبتی ثبت نمی‌شود.</p>}
        {needsWork && <ErpField label="برنامه این روز"><ErpSelect value={work} onChange={e => setWork(e.target.value)}>
          <option value="">انتخاب کنید</option><option value="work">روز کاری</option><option value="off">روز غیرکاری</option>
        </ErpSelect></ErpField>}
        {work === 'work' && <>
          <ErpField label="شروع کار"><PersianTimePicker value={start} onChange={setStart} ariaLabel="شروع کار" /></ErpField>
          <ErpField label="پایان کار"><PersianTimePicker value={end} onChange={setEnd} ariaLabel="پایان کار" /></ErpField>
          {start && end && end < start && <p>پایان کار در روز بعد است.</p>}
        </>}
        {needsRest && <ErpField label="استراحت این روز"><ErpSelect value={rest} onChange={e => setRest(e.target.value)}>
          <option value="">انتخاب کنید</option><option value="yes">دارای استراحت طبق بازه همان روز</option><option value="no">بدون استراحت</option>
        </ErpSelect></ErpField>}
        <ErpField label="دلیل و مبنای ثبت"><ErpTextarea value={reason} maxLength={2000} onChange={e => setReason(e.target.value)} /></ErpField>
        {error && <ErpInlineState kind="error" title={error} />}
      </div>
    </ErpSheet>
  </ErpCard>;
}
