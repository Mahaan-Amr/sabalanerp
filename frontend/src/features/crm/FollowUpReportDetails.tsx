'use client';

import { useEffect, useState } from 'react';
import {
  ErpAdaptiveSelect, ErpBadge, ErpButton, ErpCheckbox, ErpField, ErpFieldView, ErpGlassDropdowns,
  ErpInlineState, ErpLoading, ErpSection, ErpSheet, ErpTextarea,
} from '@/components/erp';
import { crmAPI } from '@/lib/api';
import { ReviewFollowUpEvidence, type FollowUpAttachment } from '@/features/crm/FollowUpEvidence';
import {
  CRM_PRE_SALE_RELATIONSHIP_STAGES, crmPersonName, crmRelationshipStageLabel, crmUserName,
  type CrmPreSaleRelationshipStage, type CrmRelationshipStage,
} from '@/lib/crmPipeline';
import PersianCalendar from '@/lib/persian-calendar';

type Actor = { id: string; firstName: string; lastName: string; username: string };
type Contact = { id: string | null; firstName: string; lastName: string; companyName?: string | null };

export type FollowUpReportRow = {
  id: string;
  customer: Contact | null;
  potentialProject?: { id: string; title: string } | null;
  seller: Actor;
  communicationType: string;
  workType?: string | null;
  happenedAt: string;
  summary: string;
  reviewStatus: 'UNREVIEWED' | 'PENDING' | 'REVIEWED';
};

type Report = Omit<FollowUpReportRow, 'customer'> & {
  customer: (Contact & { relationshipStage?: CrmRelationshipStage | null; relationshipStageVersion?: number }) | null;
  customerTransferred?: boolean;
  outcome: string;
  nextAction?: { title: string; dueAt: string; instructions: string };
  revision: number;
  canReview: boolean;
  canCorrect: boolean;
  canApplyAssessment: boolean;
  canWithdraw?: boolean;
  attachments?: FollowUpAttachment[];
  corrections: { id: string; revision: number; author: Actor; text: string; createdAt: string }[];
  reviews: { id: string; revision: number; reviewer: Actor; createdAt: string; assessedStage: CrmPreSaleRelationshipStage | null;
    appliedToRelationship: boolean }[];
};

const reviewStatus = {
  UNREVIEWED: 'بررسی‌نشده',
  PENDING: 'در انتظار بررسی',
  REVIEWED: 'بررسی‌شده',
} as const;

export function FollowUpReviewBadge({ status }: { status: FollowUpReportRow['reviewStatus'] }) {
  return <ErpBadge tone={status === 'PENDING' ? 'warning' : 'neutral'}>{reviewStatus[status]}</ErpBadge>;
}

const formatNumber = new Intl.NumberFormat('fa-IR');

export function FollowUpReportDetails({ reportId, canCorrect, onClose, onSaved }: {
  reportId: string;
  canCorrect: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [detail, setDetail] = useState<Report>();
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [stage, setStage] = useState<CrmPreSaleRelationshipStage | ''>('');
  const [apply, setApply] = useState(false);
  const [correction, setCorrection] = useState('');
  const [correcting, setCorrecting] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    setLoading(true);
    setLoadError(false);
    crmAPI.getFollowUp(reportId, request.signal).then(({ data }) => {
      if (request.signal.aborted) return;
      if (data.success) {
        setDetail(data.data);
        setStale(false);
      } else {
        setLoadError(true);
      }
    }).catch(() => {
      if (!request.signal.aborted) setLoadError(true);
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
    return () => request.abort();
  }, [reportId, attempt]);

  const reload = () => {
    setSaveError('');
    setStage('');
    setApply(false);
    setAttempt(value => value + 1);
  };

  const save = async (send: () => Promise<{ data: { success: boolean } }>) => {
    if (saving || stale) return;
    setSaving(true);
    setSaveError('');
    try {
      const { data } = await send();
      if (!data.success) {
        setSaveError('ثبت تغییرات انجام نشد. دوباره تلاش کنید.');
        return;
      }
      onSaved();
    } catch (error) {
      const response = (error as { response?: { status?: number; data?: { error?: string } } }).response;
      setStale(response?.status === 409);
      setSaveError(response?.data?.error || 'ثبت تغییرات انجام نشد. دوباره تلاش کنید.');
    } finally {
      setSaving(false);
    }
  };

  const title = detail?.canReview ? 'بررسی گزارش' : 'گزارش پیگیری';
  return <ErpSheet open title={title} onClose={onClose} pending={saving} size="wide">
    {loading ? <ErpLoading /> : loadError || !detail ? (
      <ErpInlineState kind="error" title="دریافت گزارش ناموفق بود" action={{ label: 'تلاش دوباره', onClick: reload }} />
    ) : <div className="space-y-4">
      <ErpSection title={detail.potentialProject?.title || crmPersonName(detail.customer)}>
        <div className="space-y-3">
          <FollowUpReviewBadge status={detail.reviewStatus} />
          <div className="grid gap-3 sm:grid-cols-2">
            {detail.potentialProject && <ErpFieldView label="مخاطب" value={crmPersonName(detail.customer)} />}
            <ErpFieldView label="فروشنده" value={crmUserName(detail.seller)} />
            <ErpFieldView label="زمان پیگیری" value={PersianCalendar.formatForDisplay(detail.happenedAt, true)} />
            <ErpFieldView label="نوع ارتباط" value={detail.communicationType} />
            {detail.workType && <ErpFieldView label="نوع کار" value={detail.workType} />}
            {!detail.customerTransferred && <ErpFieldView label="سطح فعلی مخاطب"
              value={crmRelationshipStageLabel(detail.customer?.relationshipStage)} />}
          </div>
          {detail.summary && <p className="whitespace-pre-wrap break-words">{detail.summary}</p>}
          {detail.outcome && <ErpFieldView label="نتیجه" value={detail.outcome} />}
          {detail.attachments && <ReviewFollowUpEvidence reportId={detail.id} attachments={detail.attachments}
            canWithdraw={detail.canWithdraw} />}
          {detail.nextAction && <ErpFieldView label="اقدام بعدی"
            value={`${detail.nextAction.title}، ${PersianCalendar.formatForDisplay(detail.nextAction.dueAt, true)}`} />}
        </div>
      </ErpSection>

      {detail.corrections.length > 0 && <ErpSection title="اصلاحیه‌ها">
        <ol className="space-y-3">
          {detail.corrections.map((item, index) => <li key={item.id}>
            <p className="font-semibold">اصلاحیه {formatNumber.format(index + 1)}</p>
            <p className="whitespace-pre-wrap break-words">{item.text}</p>
            <p className="text-sm sds-text-secondary">{crmUserName(item.author)}، {PersianCalendar.formatForDisplay(item.createdAt, true)}</p>
          </li>)}
        </ol>
      </ErpSection>}

      {detail.reviews.length > 0 && <ErpSection title="سابقه بررسی">
        <ol className="space-y-3">
          {detail.reviews.map(item => {
            const correctionNumber = detail.corrections.findIndex(correction => correction.revision === item.revision) + 1;
            return <li key={item.id}>
              <p className="font-semibold">{correctionNumber ? `اصلاحیه ${formatNumber.format(correctionNumber)}` : 'گزارش اصلی'}</p>
              <p>{item.assessedStage ? crmRelationshipStageLabel(item.assessedStage) : 'بررسی بدون ارزیابی'}</p>
              {item.appliedToRelationship && <ErpBadge tone="info">اعمال‌شده به سطح مخاطب</ErpBadge>}
              <p className="text-sm sds-text-secondary">{crmUserName(item.reviewer)}، {PersianCalendar.formatForDisplay(item.createdAt, true)}</p>
            </li>;
          })}
        </ol>
      </ErpSection>}

      {saveError && <ErpInlineState kind={stale ? 'stale' : 'error'} title={saveError}
        action={stale ? { label: 'به‌روزرسانی گزارش', onClick: reload } : undefined} />}
      {detail.canReview && <ErpSection title="ارزیابی سطح رابطه">
        <ErpGlassDropdowns>
          <div className="space-y-3">
            <ErpField label="سطح ارزیابی‌شده">
              <ErpAdaptiveSelect label="سطح ارزیابی‌شده" value={stage} disabled={saving || stale}
                onValueChange={value => {
                  setStage(value as typeof stage);
                  if (!value) setApply(false);
                }}>
                <option value="">انتخاب سطح</option>
                {CRM_PRE_SALE_RELATIONSHIP_STAGES.map(value =>
                  <option value={value} key={value}>{crmRelationshipStageLabel(value)}</option>)}
              </ErpAdaptiveSelect>
            </ErpField>
            {detail.canApplyAssessment && <ErpCheckbox label="اعمال به سطح فعلی مخاطب" checked={apply}
              disabled={!stage || saving || stale} onChange={event => setApply(event.target.checked)} />}
            <div className="flex flex-wrap gap-2">
              <ErpButton label="ثبت ارزیابی" tone="primary" disabled={!stage || saving || stale}
                onClick={() => {
                  if (stage) void save(() => crmAPI.reviewFollowUp(reportId, {
                    revision: detail.revision, assessedStage: stage, applyToRelationship: apply,
                    relationshipStageVersion: detail.customer?.relationshipStageVersion,
                  }));
                }} />
              <ErpButton label="ثبت بررسی بدون ارزیابی" variant="outline" disabled={saving || stale}
                onClick={() => void save(() => crmAPI.reviewFollowUp(reportId, { revision: detail.revision }))} />
            </div>
          </div>
        </ErpGlassDropdowns>
      </ErpSection>}

      {detail.canCorrect && canCorrect && <ErpSection title="اصلاح گزارش">
        {correcting ? <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          if (correction.trim()) void save(() => crmAPI.correctFollowUp(reportId, {
            revision: detail.revision, text: correction,
          }));
        }}>
          <ErpField label="متن اصلاحیه" hint="اصلاحیه به گزارش افزوده می‌شود و برای بررسی فرستاده می‌شود." required>
            <ErpTextarea value={correction} required maxLength={4000} disabled={saving || stale}
              onChange={event => setCorrection(event.target.value)} />
          </ErpField>
          <ErpButton label="ثبت اصلاحیه" tone="primary" type="submit"
            disabled={!correction.trim() || saving || stale} />
        </form> : <ErpButton label="افزودن اصلاحیه" variant="outline" onClick={() => setCorrecting(true)} />}
      </ErpSection>}
    </div>}
  </ErpSheet>;
}
