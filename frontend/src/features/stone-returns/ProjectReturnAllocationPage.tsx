'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ErpButton, ErpCheckbox, ErpCard, ErpField, ErpFieldView, ErpInlineState, ErpInput,
  ErpPage, ErpSection, ErpSheet, ErpSkeleton, ErpStatus,
} from '@/components/erp';
import { tomanInput, tomanRials } from '@/features/accounting/customerAllocationPlan';
import { ExchangeHistory, RedeliveryAgreement } from './ProjectReturnExchange';
import { toPersianDigits } from '@/lib/numberFormat';
import { userFacingError } from '@/features/dispatch/userFacingError';
import {
  isProjectReturnAllocationEditable, projectReturnAccountingHref, projectReturnAllocationApi, projectReturnAllocationStatuses,
  type ProjectAllocationInput, type ProjectFinancialAllocationSource, type ProjectReturnAllocationReview, type ProjectReturnRateBasis,
} from './projectReturnAllocationApi';
import { ProjectReturnPosting } from './ProjectReturnPosting';
import { displayExactDecimal, displayReturnToman, displayStoneReturnQuantity, stoneReturnUnitLabels, type StoneReturnSourceKey } from './stoneReturnApi';
import { normalizeStoneReturnQuantity, stoneReturnQuantityAtoms } from './stoneReturnQuantityInput';
import { ProjectReturnSettlementPreview } from './ProjectReturnSettlementPreview';
import { ProjectReturnFacts } from './ProjectReturnFacts';
import { projectReturnDetailsText, projectReturnQuantityFacts } from './projectReturnAreaFacts';
import { ProjectReturnLineRows } from './ProjectReturnLineRows';
import { ProjectReturnPriorPosting } from './ProjectReturnPriorPosting';


type DraftFields = { agreements: Record<string,{reference:string; rate:string}>; sellerConsultation: string; redelivery: Record<string,string>; services: Record<string, number[]>; quantities: Record<string, string> };
type FieldErrors = { quantities: Record<string, string> };
type ReviewItem = ProjectReturnAllocationReview['items'][number];

const sourceKey = (row: StoneReturnSourceKey | ProjectFinancialAllocationSource) => JSON.stringify('financialRecordId' in row
  ? [row.financialRecordId, row.financialLineId]
  : [row.originalInvoiceId, row.originalLineId, row.dispatchEvidenceId]);
const nonzero = (value: string) => !/^0(?:\.0+)?$/.test(value);
const dateText = (iso: string) => new Date(iso).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' });
const contractDateText = (value: string) => /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)
  ? new Date(value).toLocaleDateString('fa-IR', { dateStyle: 'short', timeZone: 'Asia/Tehran' })
  : value;
const blankFields: DraftFields = { agreements: {}, sellerConsultation: '', redelivery: {}, services: {}, quantities: {} };
const agreedRateBasis = (unit: string): ProjectReturnRateBasis => unit === 'meter' ? 'HEALTHY_SQUARE_METER' : 'RECEIPT_UNIT';
function fieldsFromReview(review: ProjectReturnAllocationReview) {
  return Object.fromEntries(review.items.map(item => [
    item.id, {
      agreements: Object.fromEntries(item.rows.flatMap(row => row.redeliveryAgreement
        ? [[sourceKey(row), { reference: row.redeliveryAgreement.reference, rate: tomanInput(BigInt(row.redeliveryAgreement.rateRials)) }]] : [])),
      sellerConsultation: item.sellerConsultation ?? '',
      redelivery: Object.fromEntries(item.rows.map(row => [sourceKey(row), normalizeStoneReturnQuantity(row.redeliveryQuantity ?? '0')])),
      services: Object.fromEntries(item.rows.map(row => [sourceKey(row), row.serviceIndexes ?? []])),
      quantities: Object.fromEntries(item.rows.map(row => [sourceKey(row), normalizeStoneReturnQuantity(row.quantity)])),
    },
  ]));
}

function unavailableRows(item: ReviewItem, fields: DraftFields) {
  const available = new Set(item.candidates.map(sourceKey));
  return item.rows.filter(row => !available.has(sourceKey(row)) && fields.quantities[sourceKey(row)]);
}

// A receipt groups stock by mother width. Multiple sale rows need not
// share the customer's cut width, and no length group identifies a sale.
function reviewWidths(item: ReviewItem) {
  const sources = item.rows.length
    ? item.rows.map(row => item.candidates.find(candidate => sourceKey(candidate) === sourceKey(row)))
    : item.candidates;
  const common = (key: 'motherWidthMeters' | 'requestedWidthMeters') => {
    const values = sources.map(source => source?.productDetails?.[key]);
    if (!values.some(Boolean)) return item.productDetails?.[key];
    return values.every(value => value === values[0]) ? values[0] : null;
  };
  const requested = common('requestedWidthMeters');
  return {
    mother: (item.configurationKey ? item.effectiveWidthMeters : null) ?? item.productDetails?.motherWidthMeters ?? common('motherWidthMeters'),
    requested,
    bySource: !requested && sources.some(source => source?.productDetails?.requestedWidthMeters),
  };
}

function ItemReview({ item, projects, fields, errors, editable, pending, previewBlocked, onChange }: {
  item: ReviewItem;
  projects: Map<string, string>;
  fields: DraftFields;
  errors?: FieldErrors;
  editable: boolean;
  pending: boolean;
  previewBlocked: boolean;
  onChange: (next: DraftFields) => void;
}) {
  const quantity = (value: string) => displayStoneReturnQuantity(value, item.unit);
  const healthy = nonzero(item.healthyQuantity);
  const widths = reviewWidths(item);
  const unit = stoneReturnUnitLabels[item.unit] ?? item.unit;
  const linear = agreedRateBasis(item.unit) === 'HEALTHY_SQUARE_METER';
  const fieldsChanged = item.candidates.some(candidate => {
      const key = sourceKey(candidate);
      const saved = item.rows.find(row => sourceKey(row) === key);
      return stoneReturnQuantityAtoms(normalizeStoneReturnQuantity(fields.redelivery[key] || '0'), item.unit)
        !== stoneReturnQuantityAtoms(saved?.redeliveryQuantity ?? '0', item.unit)
        || JSON.stringify(fields.services[key] ?? []) !== JSON.stringify(saved?.serviceIndexes ?? [])
        || stoneReturnQuantityAtoms(normalizeStoneReturnQuantity(fields.quantities[key] || '0'), item.unit)
        !== stoneReturnQuantityAtoms(saved?.quantity ?? '0', item.unit);
    });
  const draftAmount = previewBlocked || fieldsChanged ? null : item.draftAmountRials;
  const savedRows = new Map(item.rows.map(row => [sourceKey(row), row.quantity]));
  const changeQuantity = (key: string, value: string) => onChange({ ...fields, quantities: { ...fields.quantities, [key]: value } });

  return <div className="min-w-0 space-y-4 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <h3 className="break-words text-sm font-semibold">{item.productName}</h3>
        <p className="text-xs sds-text-secondary"><bdi dir="ltr">{item.productCode}</bdi> · {stoneReturnUnitLabels[item.unit] ?? item.unit}</p>
      </div>
      <ProjectReturnFacts className="grid-cols-2 md:grid-cols-4" items={[
        ...projectReturnQuantityFacts(item, { includeLineSummary: false }),
        ...(!item.configurationKey && item.effectiveWidthMeters ? [{ label: 'عرض مبنای رسید',
          value: displayStoneReturnQuantity(item.effectiveWidthMeters, 'متر') }] : []),
        ...(widths.mother ? [{ label: item.configurationKey && item.effectiveWidthMeters ? 'عرض مادر' : 'عرض مادر مرجع',
          value: displayStoneReturnQuantity(widths.mother, 'متر') }] : []),
        ...(widths.requested ? [{ label: 'عرض محصول سفارشی', value: displayStoneReturnQuantity(widths.requested, 'متر') }] : []),
        ...(projectReturnDetailsText(item.productDetails) ? [{ label: 'ابزار و پرداخت', value: projectReturnDetailsText(item.productDetails) }] : []),
        ...(healthy ? [
          { label: 'تخصیص ذخیره‌شده', value: quantity(item.allocatedQuantity) },
          { label: item.candidates.length ? 'تخصیص‌نیافته' : 'فاقد مرجع', value: quantity(item.unallocatedQuantity) },
        ] : []),
      ]} />
      {widths.bySource && <p className="text-xs sds-text-secondary">عرض محصول سفارشی را در مشخصات هر قرارداد ببینید.</p>}
      <ProjectReturnLineRows label="خط رأس سالم" calculation={item.healthyCalculation}
        width={item.effectiveWidthMeters} legacyWidth={!item.configurationKey} requestedWidth={widths.requested} />
      {nonzero(item.damagedQuantity) && <ProjectReturnLineRows
        label="خط رأس آسیب‌دیده" calculation={item.damagedCalculation}
        width={item.effectiveWidthMeters} legacyWidth={!item.configurationKey} requestedWidth={widths.requested} />}
      {healthy && <>
        <div className={`grid min-w-0 gap-3 ${item.agreedUnitRateRials ? 'lg:grid-cols-[2fr_1fr_1fr]' : 'sm:grid-cols-[2fr_1fr]'}`}>
          {editable ? <ErpField label="هماهنگی با فروشنده">
            <ErpInput maxLength={500} disabled={pending} value={fields.sellerConsultation} placeholder="نتیجهٔ هماهنگی را وارد کنید"
              onChange={event => onChange({ ...fields, sellerConsultation: event.target.value })} />
          </ErpField> : <ErpFieldView label="هماهنگی با فروشنده" value={fields.sellerConsultation || '—'} />}
          {item.agreedUnitRateRials && <ErpFieldView label="نرخ توافقی پیشین"
            value={displayReturnToman(item.agreedUnitRateRials)} />}
          <ErpFieldView label="مبلغ پیش‌نویس تخصیص"
            hint={linear && !item.effectiveWidthMeters ? 'عرض مؤثر در رسید ثبت نشده است.'
              : editable && fieldsChanged ? 'مبلغ کل با خدمات انتخابی پس از ذخیرهٔ پیش‌نویس نمایش داده می‌شود.' : undefined}
            value={draftAmount == null ? '—' : `${displayReturnToman(draftAmount)}`} />
        </div>
        {(item.legacyRateNeedsReview || item.agreedUnitRateRials) && editable && <ErpInlineState kind="stale"
          title="با ذخیرهٔ نسخهٔ جدید نرخ خالص هر مرجع و فقط خدمات انتخاب‌شده اعمال می‌شود." />}
        {!!item.missingServiceRates?.length && <ErpInlineState kind="stale"
          title={`نرخ یا مبنای محاسبه در مرجع فروش ثبت نشده است · ${item.missingServiceRates.join('، ')}`} />}
        {item.allocationError && <ErpInlineState kind="stale" title={item.allocationError} />}
        {item.candidates.length === 0 && <p className="text-sm sds-text-secondary">{item.blockedReason
          ?? (item.hasUnlinkedOriginals
            ? 'برای فروش شناسایی‌شده، ردیف مالی معتبر یا پیوند قابل تأیید به ارسال پیدا نشد.'
            : 'برای این مشتری، پروژه، محصول و واحد، مرجع فروش دارای پشتوانهٔ مالی معتبر پیدا نشد.')}</p>}
        {item.candidates.length > 0 && <ul aria-label="مراجع فروش" className="min-w-0 space-y-3">
          {item.candidates.map(candidate => {
            const key = sourceKey(candidate);
            const entered = fields.quantities[key] ?? '';
            const project = projects.size > 1 ? projects.get(candidate.projectId) : undefined;
            const financial = 'financialRecordId' in candidate;
            const delivery = financial ? null : candidate.loadingNumber ?? dateText(candidate.deliveredAt);
            const partner = financial && candidate.financialParty.kind === 'PARTNER';
            const reference = `${financial ? 'رکورد مالی' : 'صورتحساب'} ${candidate.originalInvoiceNumber}${delivery ? ` · ${delivery}` : ''}`;
            const details = candidate.productDetails;
            const selected = fields.services[key] ?? [];
            return <li key={key} className="min-w-0">
              <ErpCard className="min-w-0 space-y-3 p-3 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h4 className="break-words text-sm font-semibold">قرارداد <bdi dir="ltr">{candidate.contractNumber}</bdi></h4>
                    <ErpStatus label={partner ? 'فروش سبلان به همکار' : 'فروش مستقیم'} tone={partner ? 'info' : 'neutral'} />
                    {project && <span className="break-words text-sm sds-text-secondary">{project}</span>}
                  </div>
                  <span className="break-words text-xs sds-text-secondary">{financial ? 'رکورد مالی' : 'صورتحساب'} <bdi dir="ltr">{candidate.originalInvoiceNumber}</bdi></span>
                </div>
                <ProjectReturnFacts className="grid-cols-2 lg:grid-cols-4" items={[
                  { label: 'فروشنده', value: candidate.sellerName || '—' },
                  { label: candidate.contractDate || !candidate.contractCreatedAt ? 'تاریخ قرارداد' : 'تاریخ ثبت قرارداد',
                    value: candidate.contractDate ? contractDateText(candidate.contractDate)
                      : candidate.contractCreatedAt ? contractDateText(candidate.contractCreatedAt) : '—' },
                  { label: 'ماندهٔ فروش', value: quantity(candidate.draftRemainingQuantity) },
                  { label: `نرخ خالص هر ${linear ? 'مترمربع' : unit}`, value: candidate.netAreaRate == null ? 'نامشخص' : displayReturnToman(candidate.netAreaRate) },
                  ...(!financial ? [{ label: candidate.loadingNumber ? 'بارگیری' : 'تاریخ تحویل', value: delivery }] : []),
                  ...(details?.motherWidthMeters && details.motherWidthMeters !== widths.mother
                    ? [{ label: 'عرض مادر مرجع', value: displayStoneReturnQuantity(details.motherWidthMeters, 'متر') }] : []),
                  ...(details?.requestedWidthMeters && details.requestedWidthMeters !== widths.requested
                    ? [{ label: 'عرض محصول سفارشی', value: displayStoneReturnQuantity(details.requestedWidthMeters, 'متر') }] : []),
                  ...(projectReturnDetailsText(details) && projectReturnDetailsText(details) !== projectReturnDetailsText(item.productDetails)
                    ? [{ label: 'ابزار و پرداخت مرجع', value: projectReturnDetailsText(details) }] : []),
                ]} />
                {candidate.mandatory?.map((charge, index) => <ProjectReturnFacts key={index} className="grid-cols-2 sm:grid-cols-3" items={[
                  { label: 'درصد حکمی', value: `${displayExactDecimal(charge.percent)}٪` },
                  { label: 'نرخ سنگ پس از حکمی', value: charge.rateRials === null ? '—' : `${displayReturnToman(charge.rateRials)} / ${stoneReturnUnitLabels[charge.unit] ?? charge.unit}` },
                  { label: 'مبلغ افزایش حکمی', value: charge.increaseRials === null ? '—' : displayReturnToman(charge.increaseRials) },
                ]} />)}
                {!!candidate.serviceRates?.length && <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-[var(--sds-border-subtle)] pt-2">
                  {candidate.serviceRates.map((service, i) => <ErpCheckbox key={i} checked={selected.includes(i)}
                    label={service.name + ' · ' + (service.rate == null
                      ? (partner ? 'نرخ جداگانه در سند سبلان به همکار قابل تأیید نیست' : 'نرخ در مرجع فروش ثبت نشده است')
                      : displayReturnToman(service.rate) + ' / ' + (stoneReturnUnitLabels[service.unit] ?? service.unit))}
                    disabled={!editable || pending || service.rate == null}
                    onChange={event => onChange({ ...fields, services: { ...fields.services,
                      [key]: event.target.checked ? [...selected, i] : selected.filter(index => index !== i) } })} />)}
                </div>}
                {(editable || savedRows.has(key)) && <div className="grid min-w-0 gap-3 border-t border-[var(--sds-border-subtle)] pt-3 sm:grid-cols-2">
                  {editable ? <ErpField label={`مقدار تخصیص (${unit})`} error={errors?.quantities[key]}>
                    <ErpInput aria-label={`مقدار تخصیص ${reference} (${unit})`}
                      inputMode="decimal" maxLength={100} value={toPersianDigits(entered).replace('.', '٫')} disabled={pending}
                      onChange={event => changeQuantity(key, event.target.value)} />
                  </ErpField> : <ErpFieldView label="مقدار تخصیص‌یافته" value={quantity(savedRows.get(key)!)} />}
                  {editable ? <ErpField label={`از این مقدار برای ارسال مجدد (${unit})`} hint="باقی‌مانده برگشت قطعی است.">
                    <ErpInput aria-label={`ارسال مجدد ${reference} (${unit})`} inputMode="decimal" maxLength={100} disabled={pending}
                      value={toPersianDigits(fields.redelivery[key] ?? '').replace('.', '٫')}
                      onChange={event => onChange({ ...fields, redelivery: { ...fields.redelivery, [key]: event.target.value } })} />
                  </ErpField> : <ErpFieldView label="ارسال مجدد" value={quantity(fields.redelivery[key] || '0')} />}
                  {Boolean(stoneReturnQuantityAtoms(normalizeStoneReturnQuantity(fields.redelivery[key] || '0'), item.unit)) &&
                    <RedeliveryAgreement value={fields.agreements[key]} unit={unit}
                      disabled={pending} editable={editable} change={value => onChange({ ...fields,
                        agreements: { ...fields.agreements, [key]: value } })} />}
                </div>}
              </ErpCard>
            </li>;
          })}
        </ul>}
        {unavailableRows(item, fields).map(row => <ErpCard key={sourceKey(row)} className="min-w-0 space-y-2">
          <ErpInlineState kind="stale" title={`مرجع فروش ${row.originalInvoiceNumber} دیگر برای این محصول معتبر نیست.`} />
          <ErpFieldView label="مقدار تخصیص‌یافته" value={quantity(row.quantity)} />
          {editable && <ErpButton type="button" label="حذف این تخصیص" variant="soft" tone="danger" disabled={pending}
            onClick={() => changeQuantity(sourceKey(row), '')} />}
        </ErpCard>)}
      </>}
  </div>;
}

export function ProjectReturnAllocationPage({ caseId }: { caseId: string }) {
  const [review, setReview] = useState<ProjectReturnAllocationReview>();
  const [fields, setFields] = useState<Record<string, DraftFields>>({});
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, FieldErrors>>({});
  const [confirmReturn, setConfirmReturn] = useState(false);
  const [saved, setSaved] = useState(false);
  const [previewBlocked, setPreviewBlocked] = useState(false);
  const [reload, setReload] = useState(0);
  const busy = useRef(false);

  function apply(next: ProjectReturnAllocationReview) {
    setReview(next);
    setFields(fieldsFromReview(next));
    setPreviewBlocked(false);
    setFieldErrors({});
  }

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError('');
    setSaved(false);
    void projectReturnAllocationApi.review(caseId).then(next => {
      if (current) apply(next);
    }).catch(reason => {
      if (current) setError(userFacingError(reason, 'دریافت پرونده مرجوعی پروژه ناموفق بود.'));
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, [caseId, reload]);

  const editable = !review?.exchange && review?.canAllocate === true && review.postings?.[0]?.kind !== 'CANCEL' && !review.prior?.sourceChanged
    && isProjectReturnAllocationEditable(review.allocationStatus);
  const canReturn = review?.canAllocate && review.prior && !review.prior.sourceChanged && review.receipt.version.submittedAt;
  const projects = new Map(review?.receipt.version.projects.map(project => [project.projectId, project.projectName]));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!review || !editable || busy.current) return;
    setSaved(false);
    setError('');
    const items: ProjectAllocationInput[] = [];
    const invalidFields: Record<string, FieldErrors> = {};
    let unavailable = false;
    for (const item of review.items) {
      if (!nonzero(item.healthyQuantity)) continue;
      const input = fields[item.id] ?? blankFields;
      if (unavailableRows(item, input).length) unavailable = true;
      const errors: FieldErrors = { quantities: {} };
      const rows: ProjectAllocationInput['rows'] = [];
      for (const candidate of item.candidates) {
        const key = sourceKey(candidate);
        const inputQuantity = input.quantities[key] ?? '';
        const redeliveryQuantity = normalizeStoneReturnQuantity(input.redelivery[key] || '0');
        const again = stoneReturnQuantityAtoms(redeliveryQuantity, item.unit);
        if (!inputQuantity.trim() && again === BigInt(0)) continue;
        const quantity = normalizeStoneReturnQuantity(inputQuantity);
        const atoms = stoneReturnQuantityAtoms(quantity, item.unit);
        if (atoms === null || again === null || again > atoms) {
          errors.quantities[key] = 'مقدار تخصیص را با واحد محصول بررسی کنید.';
          continue;
        }
        if (atoms === BigInt(0)) continue;
        const changed = input.agreements[key];
        const rate = tomanRials(changed?.rate ?? '');
        const reference = changed?.reference.trim();
        if (again && (changed?.rate || reference) && (!rate || rate <= BigInt(0) || !reference || reference.length < 4)) {
          errors.quantities[key] = 'نرخ جدید به تومان و مرجع توافق را کامل کنید.';
          continue;
        }
        const redeliveryAgreement = again && rate && reference ? { rateRials: rate.toString(), reference } : undefined;
        if ('financialRecordId' in candidate) {
          rows.push({ financialRecordId: candidate.financialRecordId, financialLineId: candidate.financialLineId, redeliveryQuantity, redeliveryAgreement, serviceIndexes: input.services[key] ?? [], quantity });
        } else {
          const { originalInvoiceId, originalLineId, dispatchEvidenceId } = candidate;
          rows.push({ originalInvoiceId, originalLineId, dispatchEvidenceId, redeliveryQuantity, redeliveryAgreement, serviceIndexes: input.services[key] ?? [], quantity });
        }
      }
      if (Object.keys(errors.quantities).length) invalidFields[item.id] = errors;
      items.push({ itemId: item.id, sellerConsultation: input.sellerConsultation, agreedUnitRateRials: null, agreedRateBasis: agreedRateBasis(item.unit), rows });
    }
    setFieldErrors(invalidFields);
    if (unavailable) setError('تخصیص‌های فاقد مرجع معتبر را حذف کنید.');
    if (unavailable || Object.keys(invalidFields).length) return;

    busy.current = true;
    setPending(true);
    try {
      await projectReturnAllocationApi.save(caseId, {
        previousId: review.postings?.[0]?.id,
        expectedVersionId: review.receipt.version.id, expectedDraftNumber: review.draft?.number ?? 0, items,
      });
      apply(await projectReturnAllocationApi.review(caseId));
      setSaved(true);
    } catch (failure) {
      const status = (failure as { response?: { status?: number } }).response?.status;
      if (status === 400 || status === 409) setPreviewBlocked(true);
      setError(userFacingError(failure, 'ذخیره پیش‌نویس تخصیص ناموفق بود.'));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  async function returnCorrection() {
    if (!review || !canReturn || busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    setSaved(false);
    try {
      await projectReturnAllocationApi.returnCorrection(caseId, {
        expectedVersionId: review.receipt.version.id, expectedDraftNumber: review.draft?.number ?? 0,
      });
      setReload(value => value + 1);
    } catch (failure) {
      setError(userFacingError(failure, 'ارجاع نسخهٔ اصلاحی ناموفق بود.'));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  async function returnToLogistics() {
    if (!review?.operational?.canReturnToLogistics || busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      apply(await projectReturnAllocationApi.returnToLogistics(caseId, review.receipt.version.id));
      setSaved(false);
    } catch (failure) {
      setError(userFacingError(failure, 'بازگشت پرونده به لجستیک ناموفق بود.'));
    } finally {
      setConfirmReturn(false);
      setPending(false);
      busy.current = false;
    }
  }

  return <ErpPage appearance="glass" title="رسیدگی مرجوعی پروژه" eyebrow="حسابداری · مرجوعی‌ها" backHref={projectReturnAccountingHref}>
    {loading ? <ErpSkeleton label="دریافت پرونده مرجوعی پروژه" /> : review ? <form className="space-y-3" noValidate onSubmit={save}>
      {review.prior && <ProjectReturnPriorPosting prior={review.prior} />}
      <ErpSection title={review.prior ? 'نسخهٔ پیشنهادی' : undefined}>
        <div className="space-y-3">
          <ErpStatus {...projectReturnAllocationStatuses[review.allocationStatus]} />
          <ProjectReturnFacts className="grid-cols-2 md:grid-cols-3" items={[
            { label: 'مشتری', value: review.receipt.customerName },
            { label: 'پروژه‌ها', value: Array.from(projects.values()).join('، ') || '—' },
            { label: review.receipt.version.assignedAt ? 'زمان ارجاع' : 'زمان ثبت',
              value: dateText(review.receipt.version.submittedAt ?? review.receipt.version.assignedAt ?? review.receipt.createdAt) },
          ]} />
        </div>
      </ErpSection>
      {review.allocationStatus === 'REWORK_REQUESTED' && review.operational && <ErpSection title="وابستگی‌های پرونده">
        {review.operational.stockBlock && <ErpInlineState kind="stale" title={review.operational.stockBlock} />}
        {review.operational.hasAllocations && <p className="mb-2 text-sm">پرونده تخصیص ذخیره‌شده دارد.</p>}
        {review.operational.reservations.length > 0 && <ul className="mb-3 space-y-2 text-sm" aria-label="رزروهای فعال">
          {review.operational.reservations.map(reservation => {
            const item = review.items.find(row => row.inventoryIdentityId === reservation.identityId);
            return <li key={reservation.id}>
              {item?.productName} · {displayStoneReturnQuantity(reservation.quantity, reservation.unit)} · {reservation.purposeId}
            </li>;
          })}
        </ul>}
        {review.canAllocate && review.operational.canReturnToLogistics && <ErpButton type="button" tone="primary"
          label="بازگشت به لجستیک" disabled={pending} onClick={() => setConfirmReturn(true)} />}
      </ErpSection>}
      <ErpSection title="اقلام مرجوعی">
        <div className="divide-y divide-[var(--sds-border-subtle)]">
        {review.items.map(item => <ItemReview key={item.id} item={item} projects={projects} fields={fields[item.id] ?? blankFields}
        errors={fieldErrors[item.id]} editable={editable} pending={pending} previewBlocked={previewBlocked} onChange={next => {
          const previous = fields[item.id] ?? blankFields;
          setFields(current => ({ ...current, [item.id]: next }));
          setFieldErrors(current => {
            const errors = current[item.id];
            if (!errors) return current;
            const quantities = { ...errors.quantities };
            for (const key of Object.keys(quantities)) {
              if (previous.quantities[key] !== next.quantities[key] || previous.redelivery[key] !== next.redelivery[key] || previous.agreements[key] !== next.agreements[key]) delete quantities[key];
            }
            return { ...current, [item.id]: { quantities } };
          });
          setSaved(false);
          setPreviewBlocked(true);
        }} />)}
        </div>
      </ErpSection>
      {!previewBlocked && <ProjectReturnSettlementPreview preview={review.settlementPreview} />}
      {review.exchange ? <ExchangeHistory exchange={review.exchange} /> : <ProjectReturnPosting key={review.draft?.id ?? review.receipt.version.id} review={review} disabled={pending || previewBlocked} reload={() => setReload(value => value + 1)} />}
      {saved && <ErpInlineState kind="success" title="پیش‌نویس تخصیص ذخیره شد." />}
      {error && <ErpInlineState kind="error" title={error} action={{ label: 'بارگذاری دوباره', onClick: () => setReload(value => value + 1) }} />}
      {editable && <ErpButton type="submit" label={pending ? 'در حال ذخیره…' : review.postings?.length ? 'ذخیره نسخهٔ اصلاحی' : 'ذخیره پیش‌نویس'} tone="primary" variant="solid" disabled={pending} />}
      {canReturn && <ErpButton type="button" label="ارجاع دوباره به لجستیک" tone="warning" variant="soft" disabled={pending}
        onClick={() => void returnCorrection()} />}
      {review.correctionBlocks.map(block => <ErpInlineState key={block.code} kind="stale" title={block.message} />)}
      {!review.exchange && review.postingBlock && review.postingBlock.code !== 'ALLOCATION_INCOMPLETE'
        && !review.correctionBlocks.some(block => block.code === review.postingBlock?.code)
        && <ErpInlineState kind="stale" title={review.postingBlock.message} />}
      <ErpSheet open={confirmReturn} onClose={() => setConfirmReturn(false)} presentation="modal" pending={pending}
        title="بازگشت پرونده به لجستیک" footer={<>
          <ErpButton type="button" label="بازگشت" variant="ghost" disabled={pending} onClick={() => setConfirmReturn(false)} />
          <ErpButton type="button" label="تأیید و ارجاع" tone="danger" disabled={pending} onClick={() => void returnToLogistics()} />
        </>}>
        <p>تخصیص فعال کنار گذاشته می‌شود، رزروهای فعال آزاد می‌شوند و سوابق در پرونده باقی می‌مانند.</p>
      </ErpSheet>
    </form> : <ErpInlineState kind="error" title={error} action={{ label: 'تلاش دوباره', onClick: () => setReload(value => value + 1) }} />}
  </ErpPage>;
}
