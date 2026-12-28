'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { FaRedo } from 'react-icons/fa';
import { ErpBadge, ErpFieldView, ErpInlineState, ErpSection, ErpSkeleton, ErpWorkspacePage } from '@/components/erp';
import { securityAPI } from '@/lib/api';
import PersianCalendar from '@/lib/persian-calendar';

const dateTime = (value?: string | null) => value ? PersianCalendar.formatForDisplay(value, true) : '—';
const personName = (personnel: any) => personnel?.user ? `${personnel.user.firstName} ${personnel.user.lastName}`.trim() : '—';

export default function SecurityPlannedShiftDetailPage() {
  const { slotId } = useParams<{ slotId: string }>();
  const [slot, setSlot] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await securityAPI.getShiftPlanSlot(slotId);
      setSlot(response.data.data);
    } catch (requestError: any) {
      setError(requestError.response?.data?.error || 'دریافت جزئیات برنامه شیفت ناموفق بود.');
    } finally {
      setLoading(false);
    }
  }, [slotId]);

  useEffect(() => { void load(); }, [load]);

  const status = slot?.operationalState === 'MANAGER_REVIEW'
    ? 'نیازمند بررسی مدیر'
    : slot?.operationalState === 'NO_SHIFT_CONFIRMED'
      ? 'عدم انجام شیفت تأیید شد'
      : 'در انتظار';

  return (
    <ErpWorkspacePage
      className="guard-workspace"
      title="جزئیات برنامه شیفت"
      context={slot ? `${dateTime(slot.startsAt)} تا ${dateTime(slot.endsAt)}` : slotId}
      backHref="/dashboard/security/shifts"
      secondaryActions={[{ label: 'به‌روزرسانی', icon: FaRedo, onClick: load }]}
    >
      {loading && !slot ? <ErpSkeleton lines={6} /> : error && !slot ? (
        <ErpInlineState kind="error" title={error} action={{ label: 'تلاش مجدد', onClick: load }} />
      ) : slot ? (
        <>
          {error && <ErpInlineState kind="stale" title="به‌روزرسانی ناموفق بود؛ آخرین اطلاعات موفق نمایش داده می‌شود." action={{ label: 'تلاش مجدد', onClick: load }} />}
          <ErpSection>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-black">{personName(slot.replacementPersonnel || slot.plannedPersonnel)}</h2>
                <p className="mt-1 text-sm sds-text-muted">{slot.plan?.title || 'برنامه شیفت گارد'}</p>
              </div>
              <ErpBadge tone={slot.operationalState === 'MANAGER_REVIEW' ? 'warning' : 'neutral'}>{status}</ErpBadge>
            </div>
            <div className="mt-4 grid min-w-0 gap-2 sm:grid-cols-3">
              <ErpFieldView label="بازه برنامه" value={`${dateTime(slot.startsAt)} تا ${dateTime(slot.endsAt)}`} />
              <ErpFieldView label="نیروی برنامه‌ریزی‌شده" value={personName(slot.plannedPersonnel)} />
              <ErpFieldView label="جایگزین" value={personName(slot.replacementPersonnel)} />
            </div>
          </ErpSection>

          {slot.managerReviewRequired && <ErpInlineState kind="stale" title="بازه برنامه پایان یافته اما جلسه شیفت ثبت نشده است." guidance="مدیر شیفت باید تاریخ و بازه را بررسی کند و نتیجه را در فهرست شیفت‌ها مشخص کند." action={{label:"بررسی شیفت‌ها",href:"/dashboard/security/shifts"}} />}
          {slot.noShiftConfirmedAt && (
            <ErpSection title="تصمیم مدیر">
              <p className="text-sm font-semibold">عدم انجام شیفت در {dateTime(slot.noShiftConfirmedAt)} توسط {slot.noShiftConfirmedByName || 'مدیر گارد'} تأیید شد.</p>
              <p className="mt-2 text-sm sds-text-secondary ">{slot.noShiftConfirmReason}</p>
            </ErpSection>
          )}

          <ErpSection title="حضور ثبت‌شده">
            {slot.attendance?.length ? slot.attendance.map((attendance: any) => (
              <p key={attendance.id} className="border-b border-[var(--sds-border-subtle)] py-3 text-sm last:border-0 dark:border-[var(--sds-border-subtle)]">
                {dateTime(attendance.arrivedAt)} · {attendance.delayMinutes.toLocaleString('fa-IR')} دقیقه تأخیر
              </p>
            )) : <ErpInlineState kind="empty" title="حضور برای این بازه ثبت نشده است." />}
          </ErpSection>
        </>
      ) : null}
    </ErpWorkspacePage>
  );
}
