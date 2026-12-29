import React, { useState } from 'react';
import { ErpButton, ErpField, ErpInlineState, ErpSection, ErpSelect, ErpSheet, ErpTextarea } from '@/components/erp';
import { userFacingError } from '@/features/dispatch/userFacingError';
import { toPersianDigits } from '@/lib/numberFormat';
import { displayReturnToman, displayStoneReturnQuantity } from './stoneReturnApi';
import { projectReturnAllocationApi, type ProjectReturnAllocationReview } from './projectReturnAllocationApi';

const labels = { POST: 'ثبت قطعی', CORRECT: 'اصلاح ثبت قطعی', CANCEL: 'لغو کامل ثبت مشتری اشتباه' };

export function ProjectReturnPosting({ review, disabled, reload }: {
  review: ProjectReturnAllocationReview; disabled: boolean; reload: () => void;
}) {
  const [periodId, period] = useState('');
  const [postingRuleId, rule] = useState('');
  const [reason, explain] = useState('');
  const [confirm, ask] = useState<keyof typeof labels | null>(null);
  const [pending, busy] = useState(false);
  const [error, fail] = useState('');
  const latest = review.postings?.[0];
  const previousId = latest?.id ?? review.prior?.finalizationId ?? null;
  const previous = latest?.amountRials ?? review.prior?.creditRials;
  const discount = review.settlementPreview?.groups.reduce((sum, group) =>
    sum + BigInt(group.discountRials ?? '0'), BigInt(0)) ?? BigInt(0);
  const gross = review.items.reduce((sum, item) => sum + BigInt(item.draftAmountRials ?? '0'), BigInt(0));
  const next = String(gross - discount);
  const options = review.options ?? [];
  const selected = options.find(option => option.periods.some(p => p.id === periodId));
  const ready = !review.financialBlock && !disabled && postingRuleId && periodId && (!previousId || reason.trim().length >= 8);
  const canPost = !review.settlementPreview?.message && !review.postingBlock && review.draft?.id && latest?.draftId !== review.draft.id;
  async function submit() {
    if (!confirm || !ready || pending) return;
    busy(true);
    fail('');
    try {
      await projectReturnAllocationApi.finalize(review.receipt.id, { confirmed: true, requestId: crypto.randomUUID(),
        cancel: confirm === 'CANCEL', periodId, postingRuleId, previousId, reason,
        expectedDiscountRials: String(discount), expectedVersionId: review.receipt.version.id, expectedDraftId: review.draft?.id });
      reload();
    } catch (failure) {
      fail(userFacingError(failure, 'نتیجهٔ ثبت روشن نیست. پرونده را بازخوانی کنید.'));
    } finally {
      ask(null);
      busy(false);
    }
  }
  if (!latest && !review.prior && (!canPost || !review.canFinalize)) return null;
  return <ErpSection title="اسناد مالی مرجوعی">
    {review.financialBlock && <ErpInlineState kind="stale" title={review.financialBlock} />}
    {review.postings?.map(entry => <div key={entry.id} className="space-y-1 text-sm">
      <strong>{labels[entry.kind]} · {displayReturnToman(entry.amountRials)} · {new Date(entry.createdAt).toLocaleDateString('fa-IR')}</strong>
      {entry.discountRials && entry.discountRials !== '0' && <p>سهم تخفیف تسویه {displayReturnToman(entry.discountRials)}</p>}
      {entry.reason && <p>{entry.reason}</p>}
      {entry.redeliveries?.map(row => <p key={row.revisionLineId + row.evidenceId}>
        ارسال مجدد · {displayStoneReturnQuantity(row.quantity, row.unit)} · {new Date(row.occurredAt).toLocaleDateString('fa-IR')}
        {' · '}بارگیری {toPersianDigits(row.loadingNumber)} · {row.released ? 'آزادشده' :
          row.invoiceNumber ? 'فاکتور ' + toPersianDigits(row.invoiceNumber) : 'در انتظار صدور فاکتور'}
        {' · '}{row.agreement ? displayReturnToman(row.agreement.rateRials) + ' · ' + row.agreement.reference : 'نرخ اصلی قرارداد'}
      </p>)}
      {entry.documents.map(doc => <div key={doc.voucherId}>
        <p>سند {doc.number?.toLocaleString('fa-IR')} · {doc.voucherId} · {doc.status === 'POSTED' ? 'قطعی' : doc.status}</p>
        {doc.tax && <p>مالیات {doc.tax.serial} · مرجع {doc.tax.reference} · {doc.tax.externalId} · {doc.tax.status}</p>}
        {doc.pending && <p>مرجع مالیاتی و بهای تمام‌شده نیازمند بررسی است.</p>}
      </div>)}
    </div>)}
    {review.canFinalize && !review.financialBlock && latest?.kind !== 'CANCEL' && <div className="space-y-3">
      {!options.some(option => option.periods.length && option.rules.length) &&
        <ErpInlineState kind="stale" title="دورهٔ باز و قاعدهٔ ثبت مشتری در یک دفتر پیدا نشد." guidance="تاریخ واقعی سند را با دورهٔ باز و تاریخ اعتبار قاعده در همان دفتر تطبیق دهید." action={{label:"بررسی قواعد ثبت مشتری",onClick:()=>{ window.open("/dashboard/accounting/ledger/customer-rules","_blank","noopener,noreferrer"); }}} />}
      {previousId && <ErpField label="دلیل اصلاح یا لغو با تأیید مدیر حسابداری (حداقل ۸ نویسه)">
        <ErpTextarea value={reason} onChange={event => explain(event.target.value)} maxLength={2000} />
      </ErpField>}
      <ErpField label="دفتر و دورهٔ باز">
        <ErpSelect value={periodId} onChange={event => { period(event.target.value); rule(''); }}>
          <option value="">انتخاب دوره</option>
          {options.flatMap(option => option.periods.map(p => <option key={p.id} value={p.id}>{option.book.namePersian} · {p.titlePersian}</option>))}
        </ErpSelect>
      </ErpField>
      <ErpField label="قاعدهٔ ثبت مشتری">
        <ErpSelect value={postingRuleId} onChange={event => rule(event.target.value)}>
          <option value="">انتخاب قاعده</option>
          {selected?.rules.map(r => <option key={r.id} value={r.id}>{r.code} · نسخه {r.version.toLocaleString('fa-IR')}</option>)}
        </ErpSelect>
      </ErpField>
      {canPost && <ErpButton type="button" disabled={!ready} tone="primary" label={previousId ? labels.CORRECT : labels.POST}
        onClick={() => ask(previousId ? 'CORRECT' : 'POST')} />}
      {previousId && <ErpButton type="button" disabled={!ready} tone="danger" label={labels.CANCEL} onClick={() => ask('CANCEL')} />}
      {error && <ErpInlineState kind="error" title={error} action={{ label: 'بازخوانی پرونده', onClick: reload }} />}
      <ErpSheet open={!!confirm} onClose={() => ask(null)} presentation="modal" pending={pending}
        title={confirm ? labels[confirm] : ''} footer={<ErpButton type="button" disabled={pending || !ready}
          tone={previousId ? 'danger' : 'primary'} label="تأیید نهایی" onClick={() => void submit()} />}>
        <p>{review.receipt.customerName}</p>
        {previous && <p>مبلغ قبلی {displayReturnToman(previous)}</p>}
        {confirm !== 'CANCEL' && discount > BigInt(0) && <p>سهم تخفیف تسویه {displayReturnToman(String(discount))}</p>}
        <p>مبلغ نهایی {displayReturnToman(confirm === 'CANCEL' ? '0' : next)}</p>
        {reason && <p>{reason}</p>}
      </ErpSheet>
    </div>}
  </ErpSection>;
}
