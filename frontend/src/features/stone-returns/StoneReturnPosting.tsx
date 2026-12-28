'use client';

import React, { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ErpButton, ErpCard, ErpField, ErpFieldView, ErpInlineState, ErpPersianDateField, ErpSection,
  ErpSelect, ErpSkeleton, ErpSummaryGrid,
} from '@/components/erp';
import { userFacingError } from '@/features/dispatch/userFacingError';
import {
  displayReturnToman, displayStoneReturnQuantity, stoneReturnApi, stoneReturnUnitLabels,
  type StoneReturnFinalization, type StoneReturnReview, type StoneReturnPostingContext,
} from './stoneReturnApi';


export const rateLabel = (unit: string) => `نرخ توافقی هر ${stoneReturnUnitLabels[unit] ?? unit}`;

export function StoneReturnPosting({ receiptId, draft, posting, onPostingChange, onPosted }: {
  receiptId: string;
  draft: { id: string; version: number };
  acceptedQuantity: string;
  unit: string;
  posting: boolean;
  onPostingChange: (posting: boolean) => void;
  onPosted: (finalization: StoneReturnFinalization) => void;
}) {
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [context, setContext] = useState<StoneReturnPostingContext | null>(null);
  const [periodId, setPeriodId] = useState('');
  const [postingRuleId, setPostingRuleId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const busy = useRef(false);

  useEffect(() => {
    let active = true;
    setContext(null);
    setError('');
    if (!date) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void stoneReturnApi.postingContext(receiptId, date).then(next => {
      if (!active) return;
      if (next.draftVersion !== draft.version) {
        setError('نسخه تخصیص تغییر کرده است. پرونده را دوباره باز کنید.');
        return;
      }
      setContext(next);
      setPeriodId(next.periods.length === 1 ? next.periods[0].id : '');
      setPostingRuleId(next.rules.length === 1 ? next.rules[0].id : '');
    }).catch(error => {
      if (active) setError(userFacingError(error, 'دریافت دوره و قاعده ثبت مرجوعی ممکن نشد.'));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [date, receiptId, draft.version, reload]);

  const canPost = context && context.originalAmounts.originalNetRials !== '0'
    && periodId && postingRuleId && date;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !canPost) return;
    busy.current = true;
    onPostingChange(true);
    setError('');
    try {
      const result = await stoneReturnApi.finalize(receiptId, {
        expectedDiscountRials: context?.discountRials ?? '0', expectedVersion: draft.version, requestId: draft.id, date, periodId, postingRuleId, confirmed: true,
      });
      onPosted(result.data);
    } catch (error) {
      setError(userFacingError(error, 'ثبت قطعی مرجوعی ممکن نشد.'));
    } finally {
      busy.current = false;
      onPostingChange(false);
    }
  }

  return <ErpSection title="ثبت قطعی مرجوعی">
    <form className="space-y-4" onSubmit={submit}>
      <ErpPersianDateField label="تاریخ سند" value={date} onChange={next => { setContext(null); setDate(next); }}
        valueFormat="iso-date" disableFutureDates disabled={posting} required />
      {loading && <ErpSkeleton />}
      {error && <ErpInlineState kind="error" title={error} action={!context ? {
        label: 'تلاش دوباره', onClick: () => setReload(value => value + 1),
      } : undefined} />}
      {context && <>
        <ErpSummaryGrid columns={3} items={[
          { label: 'مبلغ خالص فروش اولیه', value: displayReturnToman(context.originalAmounts.originalNetRials) },
          { label: 'مالیات مرجع', value: displayReturnToman(context.originalAmounts.originalTaxRials) },
          ...(context.discountRials && context.discountRials !== '0' ? [
            { label: 'سهم تخفیف تسویه', value: displayReturnToman(context.discountRials) },
          ] : []),
          { label: 'بستانکاری خالص', value: displayReturnToman(String(BigInt(context.originalAmounts.originalNetRials) - BigInt(context.discountRials ?? '0'))), tone: 'info' },
        ]} />
        {(!context.periods.length || !context.rules.length) &&
          <ErpInlineState kind="stale" title="برای این تاریخ، دوره باز و قاعده مؤثر ثبت مشتری در دفتر مرجع پیدا نشد." guidance="تاریخ واقعی سند را با دورهٔ باز و تاریخ اعتبار قاعده در همان دفتر تطبیق دهید." action={{label:"بررسی قواعد ثبت مشتری",onClick:()=>{ window.open("/dashboard/accounting/ledger/customer-rules","_blank","noopener,noreferrer"); }}} />}
        {context.periods.length > 1 && <ErpField label="دوره ثبت" required>
          <ErpSelect value={periodId} onChange={event => setPeriodId(event.target.value)} disabled={posting}>
            <option value="">انتخاب دوره</option>
            {context.periods.map(period => <option key={period.id} value={period.id}>{period.fiscalYear.titlePersian} · {period.titlePersian}</option>)}
          </ErpSelect>
        </ErpField>}
        {context.rules.length > 1 && <ErpField label="قاعده ثبت مشتری" required>
          <ErpSelect value={postingRuleId} onChange={event => setPostingRuleId(event.target.value)} disabled={posting}>
            <option value="">انتخاب قاعده</option>
            {context.rules.map(rule => <option key={rule.id} value={rule.id}>{rule.code} · نسخه {rule.version.toLocaleString('fa-IR')}</option>)}
          </ErpSelect>
        </ErpField>}
        <ErpButton type="submit" label={posting ? 'در حال ثبت…' : 'ثبت قطعی بستانکاری'} tone="primary" variant="solid"
          disabled={posting || !canPost} />
      </>}
    </form>
  </ErpSection>;
}

export function StoneReturnPostingResult({ finalization, draft, unit }: {
  finalization: StoneReturnFinalization;
  draft: StoneReturnReview['draft'];
  unit: string;
}) {
  const { summary } = finalization;
  const allocations = new Map(draft?.rows.map(row => [row.id, row]));
  return <ErpSection title="اسناد قطعی مرجوعی">
    <ErpSummaryGrid columns={3} items={[
      { label: 'تاریخ سند', value: new Date(finalization.documentDate).toLocaleDateString('fa-IR', { timeZone: 'UTC' }) },
      { label: 'نسخه تخصیص', value: finalization.draftVersion.toLocaleString('fa-IR') },
      ...(summary.agreedUnitRateRials ? [{ label: rateLabel(unit), value: displayReturnToman(summary.agreedUnitRateRials) }] : []),
      { label: 'مبلغ خالص فروش اولیه', value: displayReturnToman(summary.originalNetRials) },
      { label: 'مالیات مرجع', value: displayReturnToman(summary.originalTaxRials) },
      { label: summary.agreedUnitRateRials ? 'بستانکاری توافقی' : 'بستانکاری خالص', value: displayReturnToman(summary.customerCreditRials), tone: 'success' },
    ]} />
    {draft?.attributionReason && <ErpFieldView label="دلیل انتخاب ردیف‌های فروش" value={draft.attributionReason} />}
    {summary.rateDifferenceReason && <ErpFieldView label="دلیل تفاوت نرخ با فروش اولیه" value={summary.rateDifferenceReason} />}
    {summary.credits.map(credit => <ErpCard key={credit.creditInvoiceId}>
      <h3 className="mb-3 font-semibold break-words">صورتحساب مرجع {credit.originalInvoiceNumber}</h3>
      <ErpSummaryGrid items={[
        { label: 'بستانکاری مشتری', value: displayReturnToman(credit.customerCreditRials), tone: 'success' },
        { label: 'شماره سند حسابداری', value: credit.voucherNumber?.toLocaleString('fa-IR') ?? <bdi className="break-all">{credit.voucherId}</bdi> },
      ]} />
      {credit.shares.map(share => {
        const row = allocations.get(share.draftRowId);
        const loadingReference = share.loadingNumber || share.loadingId;
        const reference = (value: string) => <bdi className="break-all">{value}</bdi>;
        return <div key={share.draftRowId} className="mt-4">
          <ErpSummaryGrid items={[
            ...(row ? [
              { label: 'قرارداد مرجع', value: reference(row.contractNumber) },
              { label: 'شناسه ردیف فروش مرجع', value: reference(row.originalLineId) },
              { label: 'شناسه ردیف سنگ', value: reference(row.productRowId) },
              { label: 'شناسه شاهد خروج بارگیری', value: reference(row.dispatchEvidenceId) },
            ] : []),
            ...(loadingReference ? [{ label: 'بارگیری مرجع', value: reference(loadingReference) }] : []),
            { label: 'مقدار ثبت‌شده', value: displayStoneReturnQuantity(share.quantity, unit) },
          ]} />
        </div>;
      })}
    </ErpCard>)}
  </ErpSection>;
}
