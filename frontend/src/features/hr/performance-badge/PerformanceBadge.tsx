"use client";

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FaInfoCircle } from 'react-icons/fa';
import { ErpBadge, ErpButton, ErpCard, ErpField, ErpInlineState, ErpPressable, ErpSheet, ErpTextarea } from '@/components/erp';
import { personnelPerformanceAPI } from '@/lib/api';
import { dateFa } from '@/features/hr/hrUi';
import { PERFORMANCE_BADGE_ROADMAP, performanceBadgePresentation, type PerformanceBadgeSummary } from './performanceBadgeModel';
import { FloatingPerformanceStone, performanceStoneIndex } from './FloatingPerformanceStone';
import styles from './FloatingPerformanceStone.module.css';
import { PerformanceBadgeRoadmap } from './PerformanceBadgeRoadmap';

interface BadgeTriggerPlacement {
  menuTarget?: HTMLDivElement | null;
  onOpen?: () => void;
  returnFocusElement?: HTMLElement | null;
}

export function PerformanceBadge({ badge, onAppeal, compact = true, menuTarget, onOpen, returnFocusElement }: BadgeTriggerPlacement & { badge: PerformanceBadgeSummary; compact?: boolean; onAppeal?: (text: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [appealText, setAppealText] = useState('');
  const [appealPending, setAppealPending] = useState(false);
  const [appealError, setAppealError] = useState('');
  const presentation = performanceBadgePresentation(badge);
  const trigger = (
    <ErpPressable
      type="button"
      onClick={(event) => { event.stopPropagation(); onOpen?.(); setOpen(true); }}
      role={menuTarget ? 'menuitem' : undefined}
      aria-label={`نشان رشد: ${presentation.labelFa}${badge.officialResult === false ? '، بدون نتیجه رسمی' : ''}`}
      title={menuTarget ? undefined : presentation.labelFa}
      className={menuTarget ? 'sds-account-menu-badge' : 'inline-flex min-h-11 shrink-0 items-center justify-center gap-2 px-2 py-1 text-right'}
    >
      <FloatingPerformanceStone index={performanceStoneIndex(badge)} current size={compact ? 'header' : 'list'} />
      {!menuTarget && !compact && <span className="text-sm font-bold">{presentation.labelFa} <bdi dir="ltr" className={`${styles.roman} font-serif text-xs`}>{performanceStoneIndex(badge) >= 0 ? PERFORMANCE_BADGE_ROADMAP[performanceStoneIndex(badge)].romanNumeral : undefined}</bdi></span>}
      <span className="sr-only">{presentation.meaningFa}</span>
    </ErpPressable>
  );
  return <>
    {menuTarget === undefined ? trigger : menuTarget && createPortal(trigger, menuTarget)}
    <ErpSheet open={open} onClose={() => !appealPending && setOpen(false)} title="خلاصه نشان رشد" presentation="modal" size="wide" scope="workspace" appearance="preview" pending={appealPending} returnFocusElement={returnFocusElement}>
      <div className="space-y-4" dir="rtl">
        <PerformanceBadgeRoadmap badge={badge} />
        {badge.details && <>
          {badge.details.status === 'PENDING_APPEAL' && <ErpInlineState kind="stale" title="این نتیجه پیشنهادی است و هنوز Badge رسمی را تغییر نداده است." />}
          {badge.details.periodLabelFa && <ErpCard className="p-3"><p className="text-xs text-[var(--sds-text-muted)]">دوره ارزیابی</p><p className="mt-1 text-sm font-bold">{badge.details.periodLabelFa}</p></ErpCard>}
          <dl className="grid gap-3 sm:grid-cols-3">
            {[['امتیاز کل', badge.details.score], ['رفتاری', badge.details.behavioralScore], ['عملکردی', badge.details.performanceScore]].map(([label, value]) => <ErpCard key={label} className="p-3"><dt className="text-xs text-[var(--sds-text-muted)]">{label}</dt><dd className="mt-1 text-lg font-black">{value ?? '—'}</dd></ErpCard>)}
          </dl>
          <div className="space-y-2"><p className="font-bold">جزئیات عوامل</p>{badge.details.factors.map((factor) => <ErpCard key={factor.code} className="p-3"><div className="flex flex-wrap items-start justify-between gap-2"><div><p className="text-sm font-bold">{factor.titleFa}</p><p className="mt-1 text-xs text-[var(--sds-text-muted)]">مقدار: {factor.actual} {factor.unitFa} · هدف: {factor.target} · نمونه: {(factor.sampleCount ?? 1).toLocaleString('fa-IR')}</p>{factor.sourceReference && <p className="mt-1 text-xs text-[var(--sds-text-muted)]">مرجع: {factor.sourceReference}</p>}</div><ErpBadge tone="neutral">{factor.score ?? '—'}</ErpBadge></div></ErpCard>)}</div>
          <div className="grid gap-3 sm:grid-cols-3">
            <ErpCard className="p-3"><p className="text-xs text-[var(--sds-text-muted)]">خلاصه ناشناس نظرسنجی</p><p className="mt-1 font-bold">{badge.details.surveyAggregateScore ?? '—'}</p></ErpCard>
            <ErpCard className="p-3"><p className="text-xs text-[var(--sds-text-muted)]">نقطه قوت</p><p className="mt-1 text-sm font-bold">{badge.details.strength?.titleFa ?? '—'}</p></ErpCard>
            <ErpCard className="p-3"><p className="text-xs text-[var(--sds-text-muted)]">زمینه بهبود</p><p className="mt-1 text-sm font-bold">{badge.details.improvement?.titleFa ?? '—'}</p></ErpCard>
          </div>
          {badge.details.appeal && <ErpCard className="space-y-3 p-4">
            <p className="font-bold">اعتراض به نتیجه پیشنهادی</p>
            {badge.details.appeal.deadline && <p className="text-sm text-[var(--sds-text-secondary)]">مهلت ثبت: {dateFa(badge.details.appeal.deadline)}</p>}
            {badge.details.appeal.submittedAt ? <ErpInlineState kind="success" title="اعتراض شما ثبت شده و در انتظار رسیدگی است." /> : badge.details.appeal.canSubmit && onAppeal ? <>
              {appealError && <ErpInlineState kind="error" title={appealError} />}
              <ErpField label="شرح اعتراض" required><ErpTextarea rows={3} value={appealText} onChange={(event) => setAppealText(event.target.value)} /></ErpField>
              <ErpButton label="ثبت اعتراض" disabled={appealPending || appealText.trim().length < 8} onClick={() => void (async () => {
                setAppealPending(true); setAppealError('');
                try { await onAppeal(appealText); setAppealText(''); }
                catch (error: any) { setAppealError(error.response?.data?.message || 'ثبت اعتراض انجام نشد.'); }
                finally { setAppealPending(false); }
              })()} />
            </> : null}
            {badge.details.appeal.resolution && <p className="text-sm leading-7 text-[var(--sds-text-secondary)]">نتیجه رسیدگی: {badge.details.appeal.resolution}</p>}
          </ErpCard>}
        </>}
        {(badge.newestMeasurementTo || badge.nextReviewAt) && <dl className="grid gap-3 sm:grid-cols-2">
          {badge.newestMeasurementTo && <ErpCard className="p-3"><dt className="text-xs text-[var(--sds-text-muted)]">پایان تازه‌ترین بازه سنجش</dt><dd className="mt-1 text-sm font-bold">{dateFa(badge.newestMeasurementTo)}</dd></ErpCard>}
          {badge.nextReviewAt && <ErpCard className="p-3"><dt className="text-xs text-[var(--sds-text-muted)]">بازبینی بعدی محاسبه</dt><dd className="mt-1 text-sm font-bold">{dateFa(badge.nextReviewAt)}</dd></ErpCard>}
        </dl>}
        {badge.nextReviewAt && <p className="flex items-start gap-2 text-xs leading-6 text-[var(--sds-text-muted)]"><FaInfoCircle className="mt-1 shrink-0" aria-hidden="true" />نتیجه مصوب تازه می‌تواند پیش از این تاریخ سطح را تغییر دهد.</p>}
      </div>
    </ErpSheet>
  </>;
}

export function PersonalPerformanceBadge(placement: BadgeTriggerPlacement) {
  const [badge, setBadge] = useState<PerformanceBadgeSummary | null>(null);
  const load = () => {
    let active = true;
    personnelPerformanceAPI.personalBadge()
      .then((response) => { if (active) setBadge(response.data.badge ?? null); })
      .catch(() => { if (active) setBadge(null); });
    return () => { active = false; };
  };
  useEffect(() => {
    return load();
  }, []);
  return badge ? <PerformanceBadge {...placement} badge={badge} onAppeal={async (text) => {
    const evaluationId = badge.details?.evaluationId;
    if (!evaluationId) return;
    await personnelPerformanceAPI.appealSimpleEvaluation(evaluationId, text);
    personnelPerformanceAPI.personalBadge().then((response) => setBadge(response.data.badge ?? null));
  }} /> : null;
}
