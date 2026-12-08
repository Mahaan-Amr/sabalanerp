'use client';
import { useSmsSuccess } from '@/features/sales/useSmsSuccess';

import { partnerInquiryLabels } from '@sabalanerp/partner-sales-contracts';
import { decidePartnerCommercial } from './partnerCaseHttpPort';
import { readPartnerCaseChangeVersion } from './partnerCaseHttpPort';
import { usePartnerCaseRefresh } from './usePartnerCaseRefresh';
import { canReviewPartnerInquiry } from './inquiryReview';
import PersianCalendarComponent from '@/components/PersianCalendar';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ErpAdaptiveSelect, ErpBadge, ErpPagination, ErpButton, ErpCheckbox, ErpEmptyState, ErpField, ErpFieldView, ErpInlineState, ErpInput, ErpListPage, ErpLoading, ErpPage, ErpRialInput, ErpSheet, ErpTextarea,
  type ErpAction, type ErpColumn } from '@/components/erp';
import { FaEye, FaFileContract, FaPlus, FaSync } from 'react-icons/fa';
import { PartnerCaseWorkspace } from './PartnerCaseWorkspace';
import {
  cancelPartnerCase, finalizePartnerCase, openPartnerPdf, readPartnerCaseListing, readPartnerCollections,
  readPartnerCorrection, recordPartnerCollection, requestPartnerCorrection, reversePartnerCollection,
  savePartnerRetailCorrection, sendPartnerConfirmation, type PartnerCaseRuntimeRow,
} from './partnerCaseHttpPort';
import type { RetailCollectionHistory } from '../collections/RetailCollectionsPanel';
import type { PartnerCorrectionStatus } from './PartnerCorrectionPanel';
import { assertSuccessfulSalesResult, getSalesOperationalErrorKind, getSalesOperationalErrorMessage, normalizeSalesBlobError } from '@/features/sales/salesOperationalError';
import { normalizePartnerSalesOperationalError } from '../partnerSalesErrorMessage';
import { createLatestRequestTracker } from '@/features/sales/latestRequestTracker';
import { formatPartnerMoney } from '../presentation';
import { partnerUnifiedCaseListPage, partnerCaseListTags, type PartnerCaseIssue, type PartnerRecoveryListRow, type PartnerUnifiedListRow } from './partnerCaseList';

type CaseError = { key: string; message: string; kind: 'error' | 'permission' | 'stale'; caseId: string; order: number };

export function PartnerCaseRuntime({ recoverableDrafts = [] }: { recoverableDrafts?: PartnerRecoveryListRow[] }) {
  const smsSuccess = useSmsSuccess();
  const router = useRouter();
  const searchParams = useSearchParams();
  const selectedCaseId = searchParams.get('caseId') || undefined;
  const [rows, setRows] = useState<PartnerCaseRuntimeRow[]>([]);
  const [issues, setIssues] = useState<PartnerCaseIssue[]>([]);
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState('ALL');
  const [page, setPage] = useState(1);
  const [collections, setCollections] = useState<Record<string, RetailCollectionHistory>>({});
  const [corrections, setCorrections] = useState<Record<string, PartnerCorrectionStatus | null>>({});
  const [busy, setBusy] = useState(true);
  const [pendingActionCount, setPendingActionCount] = useState(0);
  const [loadError, setLoadError] = useState<{ message: string; kind: 'error' | 'permission' | 'stale' }>();
  const [caseErrors, setCaseErrors] = useState<CaseError[]>([]);
  const [cancelTarget, setCancelTarget] = useState<PartnerCaseRuntimeRow>();
  const [rejectDraftTarget, setRejectDraftTarget] = useState<PartnerCaseRuntimeRow>();
  const [rejectDraftReason, setRejectDraftReason] = useState('');
  const [rejectPricing, setRejectPricing] = useState(false);
  const [renewTarget, setRenewTarget] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [finalizeTarget, setFinalizeTarget] = useState<PartnerCaseRuntimeRow>();
  const [lossAccepted, setLossAccepted] = useState(false);
  const [collectionTarget, setCollectionTarget] = useState<PartnerCaseRuntimeRow>();
  const [collectionAmount, setCollectionAmount] = useState('');
  const [collectionMethod, setCollectionMethod] = useState<'CASH' | 'CARD' | 'BANK_TRANSFER' | 'CHEQUE' | 'OTHER'>('BANK_TRANSFER');
  const [collectionReference, setCollectionReference] = useState('');
  const [collectionNote, setCollectionNote] = useState('');
  const [collectionDate, setCollectionDate] = useState(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  const [reversalTarget, setReversalTarget] = useState<{ row: PartnerCaseRuntimeRow; receiptId: string }>();
  const [reversalReason, setReversalReason] = useState('');
  const caseErrorSequenceRef = useRef(0);
  const loadSequenceRef = useRef(0);
  const changeVersionRef = useRef<string | null>();
  const actionTrackerRef = useRef(createLatestRequestTracker());
  const actionPending = pendingActionCount > 0;

  const beginCaseAction = useCallback((key: string) => actionTrackerRef.current.begin(key), []);
  const isLatestCaseAction = useCallback((key: string, sequence: number) => actionTrackerRef.current.isLatest(key, sequence), []);
  const reportCaseError = useCallback((key: string, value: Omit<CaseError, 'key' | 'order'>) => {
    const order = ++caseErrorSequenceRef.current;
    setCaseErrors(current => [...current.filter(item => item.key !== key), { ...value, key, order }]);
  }, []);
  const clearCaseError = useCallback((key: string) => setCaseErrors(current => current.filter(item => item.key !== key)), []);
  const latestCaseError = (caseId: string) => caseErrors.filter(item => item.caseId === caseId).sort((left, right) => right.order - left.order)[0];

  const load = useCallback(async (background = false, knownVersion?: string) => {
    const requestSequence = ++loadSequenceRef.current;
    if (!background) setBusy(true);
    try {
      const version = knownVersion ?? await readPartnerCaseChangeVersion(selectedCaseId);
      // A StrictMode replay or route exit may supersede the cheap version read.
      // Do not start the full authorized projection after that reader is gone.
      if (requestSequence !== loadSequenceRef.current) return false;
      const listing = await readPartnerCaseListing(selectedCaseId);
      const cases = listing.cases;
      if (requestSequence !== loadSequenceRef.current) return false;
      setRows(cases);
      setIssues(listing.issues ?? []);
      if (background) {
        changeVersionRef.current = version;
        setLoadError(undefined);
        return true;
      }
      const supplementary = await Promise.all((selectedCaseId ? cases : []).map(async row => {
        const caseId = row.view.owner.caseId;
        const collectionsResult = ['COMMITTED', 'VOIDED'].includes(row.view.state)
          ? await readPartnerCollections(row.view.owner).then(value => ({ ok: true as const, value })).catch(reason => ({ ok: false as const, reason }))
          : undefined;
        const correctionResult = await readPartnerCorrection(caseId).then(value => ({ ok: true as const, value })).catch(reason => ({ ok: false as const, reason }));
        return { caseId, collectionsResult, correctionResult };
      }));
      if (requestSequence !== loadSequenceRef.current) return;
      setCollections(current => {
        const next = { ...current };
        supplementary.forEach(item => { if (item.collectionsResult?.ok) next[item.caseId] = item.collectionsResult.value; });
        return next;
      });
      setCorrections(current => {
        const next = { ...current };
        supplementary.forEach(item => { if (item.correctionResult.ok) next[item.caseId] = item.correctionResult.value; });
        return next;
      });
      supplementary.forEach(item => {
        const collectionKey = `${item.caseId}:load-collections`;
        if (item.collectionsResult?.ok) clearCaseError(collectionKey);
        else if (item.collectionsResult) {
          const reason = normalizePartnerSalesOperationalError(item.collectionsResult.reason);
          reportCaseError(collectionKey, { caseId: item.caseId, kind: getSalesOperationalErrorKind(reason), message: getSalesOperationalErrorMessage(reason, {
            failedAction: 'دریافت سابقهٔ وصول این پرونده', nextStep: 'اطلاعات قبلی حفظ شده است؛ صفحه را تازه‌سازی کنید.',
          }) });
        }
        const correctionKey = `${item.caseId}:load-correction`;
        if (item.correctionResult.ok) clearCaseError(correctionKey);
        else {
          const reason = normalizePartnerSalesOperationalError(item.correctionResult.reason);
          reportCaseError(correctionKey, { caseId: item.caseId, kind: getSalesOperationalErrorKind(reason), message: getSalesOperationalErrorMessage(reason, {
            failedAction: 'دریافت وضعیت اصلاح این پرونده', nextStep: 'اطلاعات قبلی حفظ شده است؛ صفحه را تازه‌سازی کنید.',
          }) });
        }
      });
      setLoadError(undefined);
      changeVersionRef.current = version;
      return true;
    } catch (reason) {
      if (requestSequence !== loadSequenceRef.current) return;
      const normalizedReason = normalizePartnerSalesOperationalError(reason);
      setLoadError({ kind: getSalesOperationalErrorKind(normalizedReason), message: getSalesOperationalErrorMessage(normalizedReason, {
        failedAction: 'دریافت پرونده‌های فروش همکار', nextStep: 'اتصال را بررسی کنید و دوباره تلاش کنید.',
      }) });
      return false;
    } finally {
      if (requestSequence === loadSequenceRef.current) setBusy(false);
    }
  }, [clearCaseError, reportCaseError, selectedCaseId]);
  const automaticRefresh = usePartnerCaseRefresh(selectedCaseId, changeVersionRef,
    version => load(true, version).then(Boolean), actionPending || busy);

  const runAction = useCallback(async (caseId: string, operation: string, name: string, action: () => Promise<unknown>): Promise<boolean> => {
    const errorKey = `${caseId}:${operation}`;
    const actionSequence = beginCaseAction(errorKey);
    setPendingActionCount(current => current + 1);
    try {
      const result = await action();
      if (!isLatestCaseAction(errorKey, actionSequence)) return false;
      assertSuccessfulSalesResult(result as { success?: unknown });
      await load();
      if (!isLatestCaseAction(errorKey, actionSequence)) return false;
      clearCaseError(errorKey);
      return true;
    } catch (reason) {
      if (!isLatestCaseAction(errorKey, actionSequence)) return false;
      const normalizedReason = normalizePartnerSalesOperationalError(await normalizeSalesBlobError(reason));
      if (!isLatestCaseAction(errorKey, actionSequence)) return false;
      reportCaseError(errorKey, { caseId, kind: getSalesOperationalErrorKind(normalizedReason), message: getSalesOperationalErrorMessage(normalizedReason, {
        failedAction: name, nextStep: 'وضعیت پرونده را تازه‌سازی و سپس دوباره بررسی کنید.', uncertainMutation: true,
      }) });
      return false;
    } finally {
      setPendingActionCount(current => Math.max(0, current - 1));
    }
  }, [beginCaseAction, clearCaseError, isLatestCaseAction, load, reportCaseError]);

  const previewPdf = useCallback(async (caseId: string, snapshotId: string | undefined, mode: 'PREVIEW' | 'FINAL' = 'PREVIEW', expected?: PartnerCaseRuntimeRow['view']['owner']) => {
    const operation = mode === 'FINAL' ? 'issue' : 'preview';
    const errorKey = `${caseId}:${operation}`;
    const actionSequence = beginCaseAction(errorKey);
    try {
      await openPartnerPdf(caseId, snapshotId, mode, expected);
      if (!isLatestCaseAction(errorKey, actionSequence)) return;
      if (mode === 'FINAL') await load();
      if (!isLatestCaseAction(errorKey, actionSequence)) return;
      clearCaseError(errorKey);
    } catch (reason) {
      if (!isLatestCaseAction(errorKey, actionSequence)) return;
      const normalizedReason = normalizePartnerSalesOperationalError(await normalizeSalesBlobError(reason));
      if (!isLatestCaseAction(errorKey, actionSequence)) return;
      reportCaseError(errorKey, { caseId, kind: getSalesOperationalErrorKind(normalizedReason), message: getSalesOperationalErrorMessage(normalizedReason, {
        failedAction: mode === 'FINAL' ? 'صدور سند فروش همکار' : 'پیش‌نمایش سند فروش همکار',
        nextStep: mode === 'FINAL' ? 'دوباره روی «صدور سند» بزنید.' : 'دوباره روی «پیش‌نمایش» بزنید.',
      }) });
    }
  }, [beginCaseAction, clearCaseError, isLatestCaseAction, load, reportCaseError]);

  useEffect(() => { changeVersionRef.current = undefined; void load(); return () => { loadSequenceRef.current++; }; }, [load]);
  if (busy) return <>{smsSuccess.feedback}<ErpLoading /></>;
  if (!selectedCaseId) {
    const listing = partnerUnifiedCaseListPage(rows, issues, recoverableDrafts, search, tag, page);
    const columns: ErpColumn<PartnerUnifiedListRow>[] = [
      { id: 'number', header: 'قرارداد', priority: 'primary', mobilePlacement: 'header', cell: row => <div>
        <strong>{row.number}</strong>
        {row.issue && <p className="sds-text-secondary mt-1 text-xs">نیازمند بررسی</p>}
        {row.draft && <p className="sds-text-secondary mt-1 text-xs">{row.title}</p>}
      </div> },
      { id: 'customer', header: 'نام مشتری', priority: 'secondary', cell: row => row.customerName || '—' },
      { id: 'status', header: 'وضعیت', priority: 'secondary', mobilePlacement: 'header', cell: row => <ErpBadge tone={row.tone}>
        {row.status === 'REVIEW' ? 'نیازمند بررسی' : row.status === 'RECOVERY' ? 'پیش‌نویس ایجاد قرارداد' : partnerCaseListTags[row.status as keyof typeof partnerCaseListTags].label}
      </ErpBadge> },
      { id: 'products', header: 'اقلام', priority: 'meta', cell: row => row.case ? row.case.view.products.length.toLocaleString('fa-IR') : '—' },
      { id: 'retail', header: 'مبلغ فروش مشتری', priority: 'secondary', align: 'end',
        cell: row => row.case ? formatPartnerMoney(row.case.view.retailTotals.payable, row.case.view.retailTotals.currency, 'IRT') : '—' },
    ];
    const rowActions = (entry: PartnerUnifiedListRow): ErpAction[] => {
      if (entry.issue) return [];
      if (entry.draft) return [{ label: 'ادامه تکمیل', href: `/dashboard/sales/contracts/create?${entry.draft.caseId ? 'caseId' : 'draftId'}=${encodeURIComponent(entry.draft.caseId ?? entry.draft.recoveryId)}` }];
      const row = entry.case!;
      return [{ label: 'بررسی قرارداد', icon: FaEye,
        href: `/dashboard/sales/contracts?caseId=${encodeURIComponent(row.view.owner.caseId)}` },
        ...(row.actions.canContinue && row.commercial?.inquiry !== 'ACCEPTED' && row.editRecovery ? [{ label: 'ادامه تکمیل',
          href: `/dashboard/sales/contracts/create?caseId=${encodeURIComponent(row.view.owner.caseId)}&draftId=${encodeURIComponent(row.editRecovery.recoveryId)}&baseRevision=${row.editRecovery.baseRevision}` }] : [])];
    };
    return <ErpListPage appearance="glass" density="compact" filterLayout="compact" showFilterLabels title="قراردادهای فروش"
      actions={[{ label: 'ایجاد قرارداد', icon: FaPlus, href: '/dashboard/sales/contracts/create', variant: 'glass' },
        { label: 'به‌روزرسانی', icon: FaSync, onClick: () => void load(), tone: 'neutral', variant: 'outline' }]}
      filters={[{ id: 'search', label: 'جستجو', type: 'search', value: search,
        onChange: value => { setSearch(value); setPage(1); }, placeholder: 'نام مشتری، شماره قرارداد یا محصول...' },
        { id: 'tag', label: 'وضعیت پرونده', type: 'select', value: tag, clearable: false,
          options: [{ label: 'همه وضعیت‌ها', value: 'ALL' }, { label: 'نیازمند بررسی', value: 'REVIEW' }, { label: 'پیش‌نویس ایجاد قرارداد', value: 'RECOVERY' }, ...Object.entries(partnerCaseListTags).map(([value, status]) => ({ value, label: status.label }))],
          onChange: value => { setTag(value); setPage(1); } }]}
      rows={listing.rows} rowKey={row => row.id} columns={columns} rowActions={rowActions} rowActionMode="menu"
      footer={<ErpPagination currentPage={listing.currentPage} totalPages={listing.totalPages}
        totalItems={listing.totalItems} itemsPerPage={listing.pageSize} onPageChange={setPage} itemLabel="پرونده" />}
      emptyState={<ErpEmptyState icon={FaFileContract} title="پرونده‌ای یافت نشد" />}
      isLoading={false}>{smsSuccess.feedback}{loadError && <ErpInlineState kind={loadError.kind} title={loadError.message}
        action={{ label: 'تلاش دوباره', onClick: () => void load() }} />}
      {automaticRefresh.failed && <ErpInlineState kind="stale" title="دریافت وضعیت تازه انجام نشد."
        action={{ label: 'تلاش دوباره', onClick: automaticRefresh.retry }} />}</ErpListPage>;
  }
  return <ErpPage appearance="glass" title="پرونده‌های فروش همکار" backHref="/dashboard/sales/contracts">
    {smsSuccess.feedback}
    {loadError && <ErpInlineState kind={loadError.kind} title={loadError.message} action={{ label: 'تلاش دوباره', onClick: () => void load() }} />}
    {automaticRefresh.failed && <ErpInlineState kind="stale" title="دریافت وضعیت تازه انجام نشد."
      action={{ label: 'تلاش دوباره', onClick: automaticRefresh.retry }} />}

    {!loadError && !rows.length && <ErpEmptyState icon={FaFileContract} title="پرونده‌ای ثبت نشده است" />}
    <div className="space-y-8">{rows.map(row => {
      const caseId = row.view.owner.caseId;
      const error = latestCaseError(caseId);
      return <div key={caseId} className="space-y-2">
        {error && <ErpInlineState kind={error.kind} title={error.message} />}
        <PartnerCaseWorkspace view={row.view} customerOutput={row.customerOutput} history={row.history}
          commercial={row.commercial} accountingCorrectionRequests={row.accountingCorrectionRequests}
          collections={collections[caseId]} correction={corrections[caseId]}
          canRecordCollection={row.view.state === 'COMMITTED'} onRecordCollection={() => { setCollectionTarget(row); setCollectionAmount(''); setCollectionMethod('BANK_TRANSFER'); setCollectionReference(''); setCollectionNote(''); }}
          onReverseCollection={receiptId => { setReversalTarget({ row, receiptId }); setReversalReason(''); }}
          onRequestCorrection={scope => void runAction(caseId, `request-correction:${scope}`, 'ثبت درخواست اصلاح فروش همکار', () => requestPartnerCorrection(row.view, scope))}
          onSaveCorrection={input => void runAction(caseId, 'save-correction', 'ذخیره اصلاح فروش همکار', () => savePartnerRetailCorrection(row.view, input))}
          actions={{ ...row.actions,
            canReviewPricing: canReviewPartnerInquiry(row),
            decisionActions: row.commercial ? [
              ...(row.actions.canCancel ? [{ label: 'رد', tone: 'danger' as const, onClick: () => { setCancelTarget(row); setCancelReason(''); } }] : []),
              ...(row.actions.canRenew ? [{ label: 'تمدید مهلت', tone: 'warning' as const, onClick: () => { setRenewTarget(true); setRejectPricing(false); setRejectDraftTarget(row); setRejectDraftReason(''); } }] : []),
              ...(row.actions.canApproveSales && row.commercial ? [{ label: 'تایید', tone: 'success' as const,
                onClick: () => void runAction(caseId, 'approve-sales', 'تأیید فروش', () => decidePartnerCommercial(caseId, row.commercial!.revision, 'APPROVE_SALES')) }] : []),
            ] : undefined,
            canEditDraft: Boolean(row.commercial && row.actions.canRejectDraft),
            onEditDraft: () => { setRenewTarget(false); setRejectPricing(false); setRejectDraftTarget(row); setRejectDraftReason(''); },
            onContinue: row.editRecovery ? () => router.push(`/dashboard/sales/contracts/create?caseId=${encodeURIComponent(caseId)}&draftId=${encodeURIComponent(row.editRecovery!.recoveryId)}&baseRevision=${row.editRecovery!.baseRevision}${canReviewPartnerInquiry(row) ? '&returnTo=contract&step=5' : ''}`) : undefined,
            onPreview: () => void previewPdf(caseId, row.view.state === 'COMMITTED' ? undefined : row.snapshotId ?? undefined, 'PREVIEW', row.view.owner),
            onIssue: () => void previewPdf(caseId, undefined, 'FINAL', row.view.owner),
            onFinalize: () => { setFinalizeTarget(row); setLossAccepted(false); },
            onSendConfirmation: () => void runAction(caseId, 'send-confirmation', 'ارسال تأییدیه فروش همکار', async () => {
              const result = await sendPartnerConfirmation(caseId);
              assertSuccessfulSalesResult(result);
              smsSuccess.show();
              return result;
            }),
            onRequestCorrection: () => void runAction(caseId, 'request-correction:retail', 'ثبت درخواست اصلاح فروش همکار', () => requestPartnerCorrection(row.view, 'RETAIL_ONLY')),
            onCancel: () => { setCancelTarget(row); setCancelReason(''); },
            onRequestVoid: () => void runAction(caseId, 'request-void', 'ثبت درخواست ابطال فروش همکار', () => requestPartnerCorrection(row.view, 'VOID')),
          }} />
      </div>;
    })}</div>
    <ErpSheet open={Boolean(rejectDraftTarget)} onClose={() => { if (!actionPending) setRejectDraftTarget(undefined); }}
      title={renewTarget ? "تمدید مهلت" : rejectPricing ? "رد استعلام" : "بازگشت به یادداشت"} presentation="modal" pending={actionPending}
      footer={<ErpButton label={renewTarget ? "تمدید مهلت" : rejectPricing ? "رد استعلام" : "بازگشت برای اصلاح"} tone="warning" disabled={actionPending || !rejectDraftReason.trim()}
        onClick={() => { if (!rejectDraftTarget?.commercial) return;
          void runAction(rejectDraftTarget.view.owner.caseId, 'reject-draft', 'بازگشت به یادداشت', () => decidePartnerCommercial(
            rejectDraftTarget.view.owner.caseId, rejectDraftTarget.commercial!.revision, renewTarget ? 'RENEW' : rejectPricing ? 'REJECT_PRICE' : 'REJECT_DRAFT', rejectDraftReason))
            .then(saved => { if (saved) setRejectDraftTarget(undefined); }); }} />}>
      <ErpField label="دلیل"><ErpTextarea value={rejectDraftReason} disabled={actionPending} onChange={event => setRejectDraftReason(event.target.value)} /></ErpField>
    </ErpSheet>
    <ErpSheet open={Boolean(finalizeTarget)} onClose={() => { if (!actionPending) setFinalizeTarget(undefined); }}
      title="تأیید و نهایی‌سازی قرارداد" presentation="modal" pending={actionPending}
      footer={<ErpButton label="تأیید و نهایی‌سازی قرارداد" tone="success"
        disabled={actionPending || Boolean(finalizeTarget?.view.resaleDifference?.startsWith('-') && !lossAccepted)}
        onClick={() => {
          if (!finalizeTarget) return;
          void runAction(finalizeTarget.view.owner.caseId, 'finalize', 'نهایی‌سازی قرارداد فروش همکار',
            () => finalizePartnerCase(finalizeTarget.view, lossAccepted)).then(saved => { if (saved) setFinalizeTarget(undefined); });
        }} />}>
      <ErpInlineState kind={finalizeTarget?.view.customerConfirmationState === 'APPROVED' ? 'success' : 'stale'}
        title={finalizeTarget?.view.customerConfirmationState === 'APPROVED'
        ? 'مشتری این نسخه را تأیید کرده است.'
        : 'مشتری هنوز این نسخه را تأیید نکرده است. با نهایی‌سازی، تعهد شما به سبلان مستقل از پاسخ مشتری ایجاد می‌شود.'} />
      {finalizeTarget?.view.sabalanTotals && <div className="grid gap-3 sm:grid-cols-3">
        <ErpFieldView label="مبلغ قرارداد مشتری" value={formatPartnerMoney(finalizeTarget.view.retailTotals.payable,
          finalizeTarget.view.retailTotals.currency)} tone="primary" />
        <ErpFieldView label="مبلغ خرید از سبلان" value={formatPartnerMoney(finalizeTarget.view.sabalanTotals.payable,
          finalizeTarget.view.sabalanTotals.currency)} tone="info" />
        <ErpFieldView label="بدهی ایجادشونده به سبلان" value={formatPartnerMoney(finalizeTarget.view.sabalanTotals.payable,
          finalizeTarget.view.sabalanTotals.currency)} tone="warning" />
      </div>}
      {finalizeTarget?.view.resaleDifference?.startsWith('-') && <ErpCheckbox
        label="زیان این قرارداد را بررسی کرده‌ام و صریحاً می‌پذیرم"
        checked={lossAccepted} onChange={event => setLossAccepted(event.target.checked)} />}
    </ErpSheet>
    <ErpSheet open={Boolean(cancelTarget)} onClose={() => { if (!actionPending) setCancelTarget(undefined); }} title="لغو پیش از قطعیت" presentation="modal" pending={actionPending}
      footer={<ErpButton label="ثبت لغو" tone="danger" disabled={actionPending || !/[\u0600-\u06ff]/.test(cancelReason) || !cancelReason.trim()} onClick={() => {
        if (!cancelTarget) return; const caseId = cancelTarget.view.owner.caseId;
        void runAction(caseId, 'cancel', 'لغو پرونده فروش همکار', () => cancelPartnerCase(cancelTarget.view, cancelReason.trim())).then(saved => { if (saved) setCancelTarget(undefined); });
      }} />}>
      <ErpInlineState kind="stale" title="لغو، هر دو سمت پرونده را با حفظ سابقه متوقف می‌کند و قابل برگشت مستقیم نیست." />
      <ErpField label="دلیل لغو" required><ErpTextarea value={cancelReason} maxLength={4000} onChange={event => setCancelReason(event.target.value)} /></ErpField>
    </ErpSheet>
    <ErpSheet open={Boolean(collectionTarget)} onClose={() => { if (!actionPending) setCollectionTarget(undefined); }} title="ثبت وصول مشتری" presentation="modal" pending={actionPending}
      footer={<ErpButton label="ثبت وصول" disabled={actionPending || !collectionAmount || !collectionDate} onClick={() => {
        if (!collectionTarget) return; const caseId = collectionTarget.view.owner.caseId; const history = collections[caseId]; if (!history) return;
        void runAction(caseId, 'record-collection', 'ثبت وصول مشتری', () => recordPartnerCollection(collectionTarget.view, history,
          collectionAmount, collectionDate, { method: collectionMethod, ...(collectionReference.trim() ? { reference: collectionReference.trim() } : {}),
            ...(collectionNote.trim() ? { note: collectionNote.trim() } : {}) })).then(saved => { if (saved) setCollectionTarget(undefined); });
      }} />}>
      <ErpInlineState kind="permission" title="این وصول فقط در حساب خصوصی فروش شما ثبت می‌شود و بدهی شما به سبلان را تغییر نمی‌دهد." />
      <div className="grid gap-4 sm:grid-cols-2"><ErpField label="مبلغ وصول" required><ErpRialInput value={collectionAmount} onValueChange={setCollectionAmount} /></ErpField>
        <ErpField label="تاریخ مؤثر" required><PersianCalendarComponent valueFormat="gregorian" value={collectionDate} onChange={setCollectionDate} className="w-full" /></ErpField>
        <ErpField label="روش دریافت" required><ErpAdaptiveSelect label="روش دریافت" value={collectionMethod} onValueChange={value => setCollectionMethod(value as typeof collectionMethod)}>
          <option value="BANK_TRANSFER">واریز بانکی</option><option value="CARD">کارت</option><option value="CASH">نقدی</option><option value="CHEQUE">چک</option><option value="OTHER">سایر</option>
        </ErpAdaptiveSelect></ErpField>
        <ErpField label="شماره پیگیری (اختیاری)"><ErpInput value={collectionReference} maxLength={200} onChange={event => setCollectionReference(event.target.value)} /></ErpField></div>
      <ErpField label="یادداشت (اختیاری)"><ErpTextarea value={collectionNote} maxLength={1000} onChange={event => setCollectionNote(event.target.value)} /></ErpField>
    </ErpSheet>
    <ErpSheet open={Boolean(reversalTarget)} onClose={() => { if (!actionPending) setReversalTarget(undefined); }} title="برگشت وصول مشتری" presentation="modal" pending={actionPending}
      footer={<ErpButton label="ثبت برگشت" tone="danger" disabled={actionPending || !/[\u0600-\u06ff]/.test(reversalReason)} onClick={() => {
        if (!reversalTarget) return; const caseId = reversalTarget.row.view.owner.caseId;
        void runAction(caseId, 'reverse-collection', 'برگشت وصول مشتری', () => reversePartnerCollection(reversalTarget.row.view, reversalTarget.receiptId, collectionDate, reversalReason.trim())).then(saved => { if (saved) setReversalTarget(undefined); });
      }} />}>
      <ErpInlineState kind="stale" title="برگشت به همان receipt و نسخه برنامه پرداخت متصل می‌ماند و سابقه حذف نمی‌شود." />
      <div className="grid gap-4 sm:grid-cols-2"><ErpField label="دلیل برگشت" required><ErpTextarea value={reversalReason} maxLength={4000} onChange={event => setReversalReason(event.target.value)} /></ErpField>
        <ErpField label="تاریخ مؤثر" required><PersianCalendarComponent valueFormat="gregorian" value={collectionDate} onChange={setCollectionDate} className="w-full" /></ErpField></div>
    </ErpSheet>
  </ErpPage>;
}
