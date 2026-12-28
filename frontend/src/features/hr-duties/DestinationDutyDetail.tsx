'use client';

import { useCallback, useEffect, useReducer, useState } from 'react';
import { FaCheck, FaForward, FaQuestionCircle, FaReply, FaSync, FaTimes } from 'react-icons/fa';
import {
  ErpBadge,
  ErpButton,
  ErpFieldView,
  ErpField,
  ErpInput,
  ErpInlineState,
  ErpPage,
  ErpSection,
  ErpAdaptiveSelect,
  ErpSheet,
  ErpSkeleton,
  ErpSummaryGrid,
  ErpTextarea,
  ErpRialInput,
  ErpPersianDateField,
} from '@/components/erp';
import { hrDutyApi, type DestinationDuty } from './hrDutyApi';
import {
  destinationDutySourceVersionLabel,
  initialDestinationDutyState,
  reduceDestinationDutyState,
  uniqueAccessProvenance,
} from './destinationDutyState';
import { announceCrossWorkspaceDutyChanged } from '@/features/cross-workspace-duties/crossWorkspaceDutyApi';
import { DestinationDutyClaimAction } from './DestinationDutyClaimAction';
import { getSalesOperationalErrorMessage } from '@/features/sales/salesOperationalError';
import { downloadBlobResponse } from '@/lib/downloadFile';
import { formatNumericInputText } from '@/lib/numberFormat';
import { collateralReceiptDatePayload } from './collateralReceiptDate';

const actionPresentation: Record<string, { label: string; icon: typeof FaCheck; tone: 'success' | 'danger' | 'warning' | 'info' }> = {
  APPROVE: { label: 'تأیید', icon: FaCheck, tone: 'success' },
  REJECT: { label: 'رد', icon: FaTimes, tone: 'danger' },
  RETURN: { label: 'بازگرداندن', icon: FaReply, tone: 'warning' },
  REQUEST_CLARIFICATION: { label: 'درخواست توضیح', icon: FaQuestionCircle, tone: 'info' },
  FORWARD_TO_MANAGER: { label: 'ارسال برای تصمیم مدیر', icon: FaForward, tone: 'info' },
  RETURN_TO_SELLER: { label: 'بازگرداندن', icon: FaReply, tone: 'warning' },
  DECLINE: { label: 'رد درخواست', icon: FaTimes, tone: 'danger' },
  VERIFY: { label: 'تأیید اصلاح', icon: FaCheck, tone: 'success' },
  EDIT_PERIOD_EXPIRED: { label: 'مهلت پایان‌یافته؛ ارجاع به حسابداری', icon: FaReply, tone: 'warning' },
};
const fieldLabel: Record<string, string> = { title: 'عنوان', description: 'خلاصه لازم', dueAt: 'مهلت' };
const evidenceLabel: Record<string, string> = {
  DOCUMENT: 'سند مجاز', NOTE: 'یادداشت مجاز', CHECKLIST: 'چک‌لیست مجاز',
  COLLATERAL_SCAN: 'اسکن وثیقه', COLLATERAL_RETURN_PROOF: 'مدرک بازگرداندن اصل وثیقه',
  SIGNED_EMPLOYMENT_CONTRACT: 'اسکن قرارداد امضاشده',
};
const eventLabel: Record<string, string> = {
  ASSIGNED: 'واگذاری وظیفه', UNASSIGNED_TRIAGE: 'ارسال به صف تعیین مسئول',
  REASSIGNED: 'واگذاری مجدد', WAIVED: 'جایگزینی وظیفه', COMPLETED: 'تکمیل وظیفه',
  CANCELLED: 'لغو وظیفه', OVERDUE: 'عبور از مهلت', MANAGER_ESCALATION: 'ارجاع به مدیر',
  QUEUED: 'ارسال به صف مشترک', MIGRATED_TO_SHARED_DECISION: 'تبدیل به تصمیم مشترک',
  WORKSPACE_ADMIN_SELF_DECISION: 'تصمیم مدیر فضای کاری روی درخواست خود',
  SYSTEM_ADMIN_SELF_DECISION: 'تصمیم مدیر سیستم روی درخواست خود',
  EDIT_PERIOD_EXPIRED: 'مهلت پایان‌یافته؛ ارجاع به حسابداری',
};
const systemReasonLabel: Record<string, string> = {
  SOURCE_CHANGED: 'تغییر وضعیت منبع', RESPONSIBILITY_CHANGED: 'تغییر مسئولیت سازمانی',
  ASSIGNEE_CHANGED: 'تغییر مسئول وظیفه', ENVELOPE_CHANGED: 'تغییر نسخه پاکت وظیفه',
  SOURCE_COMPLETED: 'تکمیل فرایند مبدأ', SOURCE_CANCELLED: 'لغو فرایند مبدأ',
};
const displayHistoryReason = (reason: string | null) => {
  if (!reason) return undefined;
  if (systemReasonLabel[reason]) return systemReasonLabel[reason];
  return /^[A-Z][A-Z0-9_]+$/.test(reason) ? 'تغییر سیستمی وظیفه' : reason;
};
const failureMessage = (error: any) => {
  const code = String(error?.response?.data?.error || '');
  if (code === 'این درخواست لحظاتی پیش توسط کاربر دیگری تعیین تکلیف شد.') return code;
  if (code.includes('ASSIGNEE') || code.includes('ASSIGNMENT')) return 'این وظیفه دیگر به شما محول نیست.';
  if (code.includes('SOURCE')) return 'وضعیت منبع تغییر کرده است. فهرست را به‌روزرسانی کنید.';
  if (code.includes('ENVELOPE')) return 'نسخه وظیفه تغییر کرده است. فهرست را به‌روزرسانی کنید.';
  if (error?.response?.status === 403) return 'دسترسی شما به این وظیفه معتبر نیست.';
  if (error?.response?.status === 404) return 'این وظیفه در این فضای کاری در دسترس نیست.';
  return getSalesOperationalErrorMessage(error, {
    failedAction: 'به‌روزرسانی وضعیت وظیفه',
    nextStep: 'آخرین نمایش موفق حفظ شده است؛ وضعیت وظیفه را تازه‌سازی کنید.',
  });
};

export function DestinationDutyDetail({ workspace, dutyId, overlayScope = 'default' }: { workspace: string; dutyId: string; overlayScope?: 'default' | 'workspace' }) {
  const [state, dispatch] = useReducer(
    reduceDestinationDutyState<DestinationDuty>,
    initialDestinationDutyState as typeof initialDestinationDutyState & { data: DestinationDuty | null },
  );
  const [reason, setReason] = useState('');
  const [correctionAction, setCorrectionAction] = useState<string | null>(null);
  const [loadingCancellationConfirmationOpen, setLoadingCancellationConfirmationOpen] = useState(false);
  const [collateralDecisionAction, setCollateralDecisionAction] = useState('');
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [eligibleAssignees, setEligibleAssignees] = useState<Array<{ id: string; displayName: string; username: string }>>([]);
  const [reassignmentTarget, setReassignmentTarget] = useState('');
  const [reassignmentReason, setReassignmentReason] = useState('');
  const [reassignmentConfirmationOpen, setReassignmentConfirmationOpen] = useState(false);
  const [financeContext, setFinanceContext] = useState<any>(null);
  const [receipt, setReceipt] = useState({ amountRials: '', identifier: '', issuerOrGuarantor: '', custodyLocation: '', receivedAt: '', file: null as File | null });
  const [originalReturn, setOriginalReturn] = useState({ returnedTo: '', evidenceNote: '', file: null as File | null });
  const load = useCallback(async () => {
    dispatch({ type: 'start' });
    try {
      const response = await hrDutyApi.detail(workspace, dutyId);
      dispatch({ type: 'success', data: response.data.data });
      if (response.data.data.sourceActionCode.startsWith('HIRING_COLLATERAL_') || response.data.data.sourceActionCode === 'HIRING_CONTRACT_REVIEW') {
        const context = await hrDutyApi.hiringFinanceContext(dutyId);
        setFinanceContext(context.data.data);
        setReceipt((current) => ({ ...current, amountRials: context.data.data.amountRials || '' }));
      } else setFinanceContext(null);
      if (response.data.data.canReassign) {
        const eligible = await hrDutyApi.eligibleAssignees(workspace, dutyId);
        setEligibleAssignees(eligible.data.data);
      } else {
        setEligibleAssignees([]);
      }
    } catch (error) {
      dispatch({ type: 'failure', message: failureMessage(error) });
    }
  }, [dutyId, workspace]);
  useEffect(() => { void load(); }, [load]);

  const submitResponse = async (actionCode: string) => {
    if (!state.data || pendingAction) return;
    setPendingAction(actionCode);
    setActionError(null);
    setReasonError(null);
    try {
      await hrDutyApi.respond(state.data, actionCode, reason.trim() || null);
      announceCrossWorkspaceDutyChanged();
      setReason('');
      setCorrectionAction(null);
      setLoadingCancellationConfirmationOpen(false);
      await load();
    } catch (error) {
      setActionError(failureMessage(error));
      await load();
    } finally {
      setPendingAction(null);
    }
  };

  const respond = (actionCode: string) => {
    if (!state.data || pendingAction) return;
    if ((state.data.responseRequiresReason || !['APPROVE', 'FORWARD_TO_MANAGER', 'VERIFY'].includes(actionCode)) && reason.trim().length < 3) {
      setReasonError('برای این اقدام، دلیل کوتاه و روشن وارد کنید.');
      return;
    }
    setReasonError(null);
    void submitResponse(actionCode);
  };

  const reassign = async () => {
    if (!state.data || pendingAction) return;
    if (!reassignmentTarget || reassignmentReason.trim().length < 3) {
      setActionError('کاربر مقصد و دلیل واگذاری مجدد را مشخص کنید.');
      return;
    }
    setPendingAction('REASSIGN');
    setActionError(null);
    try {
      await hrDutyApi.reassign(state.data, reassignmentTarget, reassignmentReason.trim());
      announceCrossWorkspaceDutyChanged();
      setReassignmentTarget('');
      setReassignmentReason('');
      setReassignmentConfirmationOpen(false);
      await load();
    } catch (error) {
      setActionError(failureMessage(error));
      await load();
    } finally {
      setPendingAction(null);
    }
  };
  const requestReassignment = () => {
    if (!reassignmentTarget || reassignmentReason.trim().length < 3) {
      setActionError('کاربر مقصد و دلیل واگذاری مجدد را مشخص کنید.');
      return;
    }
    setActionError(null);
    setReassignmentConfirmationOpen(true);
  };
  const recordReceipt = async () => {
    if (!state.data || !receipt.file || !receipt.receivedAt || !receipt.custodyLocation.trim()) return;
    setPendingAction('RECORD_RECEIPT');
    setActionError(null);
    const body = new FormData();
    Object.entries(receipt).forEach(([key, value]) => {
      if (!value) return;
      body.append(key, key === 'receivedAt' ? collateralReceiptDatePayload(String(value)) : value);
    });
    try {
      await hrDutyApi.recordHiringCollateralReceipt(state.data.id, body);
      announceCrossWorkspaceDutyChanged();
      await load();
    } catch (error) { setActionError(failureMessage(error)); }
    finally { setPendingAction(null); }
  };
  const recordOriginalReturn = async () => {
    if (!state.data || !originalReturn.file || !originalReturn.returnedTo.trim() || !originalReturn.evidenceNote.trim()) return;
    setPendingAction('RECORD_RETURN'); setActionError(null);
    const body = new FormData();
    body.append('returnedTo', originalReturn.returnedTo); body.append('evidenceNote', originalReturn.evidenceNote); body.append('file', originalReturn.file);
    try { await hrDutyApi.recordHiringCollateralReturn(state.data.id, body); announceCrossWorkspaceDutyChanged(); await load(); }
    catch (error) { setActionError(failureMessage(error)); }
    finally { setPendingAction(null); }
  };
  const downloadFinanceEvidence = async () => {
    if (!state.data || pendingAction) return;
    setPendingAction('DOWNLOAD_EVIDENCE'); setActionError(null);
    try {
      const response = await hrDutyApi.downloadHiringFinanceEvidence(state.data.id);
      downloadBlobResponse(response, financeContext?.evidenceOriginalName || financeContext?.originalName || 'finance-evidence');
    } catch (error) { setActionError(failureMessage(error)); }
    finally { setPendingAction(null); }
  };

  const glassPresentation = workspace === 'inventory' || workspace === 'logistics' || workspace === 'hr' || workspace === 'crm' || workspace === 'security' || workspace === 'sales' || workspace === 'purchasing' || workspace === 'accounting';
  const appearance = glassPresentation ? 'glass' as const : undefined;

  if (!state.data && state.loading) {
    return <ErpPage appearance={appearance} title="وظیفه بین‌واحدی" backHref={`/dashboard/${workspace}/duties`}><ErpSkeleton lines={6} /></ErpPage>;
  }
  if (!state.data) {
    return (
      <ErpPage appearance={appearance} title="وظیفه بین‌واحدی" backHref={`/dashboard/${workspace}/duties`}>
        <ErpInlineState kind={state.error?.includes('دسترسی') || state.error?.includes('محول') ? 'permission' : 'error'} title={state.error || 'وظیفه در دسترس نیست.'} actions={[
          { label: 'بازگشت به فهرست', href: `/dashboard/${workspace}/duties` },
          { label: 'تلاش دوباره', icon: FaSync, onClick: load },
        ]} />
      </ErpPage>
    );
  }

  const duty = state.data;
  const loadingCancellationDecision = duty.sourceActionCode === 'LOADING_CANCELLATION_REVIEW';
  const contractDispatchDecision = duty.sourceActionCode === 'CONTRACT_DISPATCH_DECISION' && !!duty.destinationHref;
  const isCollateralVerificationDecision = ['HIRING_COLLATERAL_VERIFY_RECEIPT', 'HIRING_COLLATERAL_VERIFY_ORIGINAL_RETURN'].includes(duty.sourceActionCode);
  const structuredResult = duty.result && typeof duty.result === 'object' && !Array.isArray(duty.result)
    ? duty.result as { actionCode?: string; reason?: string | null }
    : null;
  const dutyStatus = <ErpSummaryGrid columns={3} items={[
          { label: 'وضعیت', value: <ErpBadge tone={duty.status === 'OPEN' ? 'info' : 'neutral'}>{duty.status === 'OPEN' ? 'باز' : 'بسته'}</ErpBadge> },
          { label: 'مهلت', value: duty.dueAtDisplay, tone: duty.overdue ? 'danger' : 'neutral' },
          { label: 'نسخه', value: destinationDutySourceVersionLabel(duty.sourceVersion) },
        ]} />;
  return (
    <ErpPage
      appearance={appearance}
      headerDetails={glassPresentation ? dutyStatus : undefined}
      eyebrow={glassPresentation ? undefined : "دسترسی محدود به همین وظیفه"}
      title={duty.fields.title || 'وظیفه بین‌واحدی'}
      description="این صفحه فقط اطلاعات مجاز و لازم برای همین اقدام را نمایش می‌دهد."
      backHref={`/dashboard/${workspace}/duties`}
      actions={[{ label: 'به‌روزرسانی', icon: FaSync, onClick: load, disabled: state.loading || Boolean(pendingAction) }]}
    >
      {state.stale && <ErpInlineState kind="stale" title={state.error || 'آخرین نمایش موفق نشان داده می‌شود.'} action={{ label: 'تلاش دوباره', onClick: load }} />}
      {actionError && <ErpInlineState kind="error" title={actionError} />}
      {!glassPresentation && <ErpSection title="وضعیت وظیفه">{dutyStatus}</ErpSection>}
      {duty.status !== 'OPEN' && structuredResult && (
        <ErpSection title="نتیجه ثبت‌شده">
          <ErpSummaryGrid columns={2} items={[
            { label: 'نتیجه', value: structuredResult.actionCode ? (actionPresentation[structuredResult.actionCode]?.label || structuredResult.actionCode) : '—' },
            { label: 'تعیین تکلیف توسط', value: duty.resultActor ? `${duty.resultActor.displayName} · @${duty.resultActor.username}` : 'سامانه' },
            ...(structuredResult.reason ? [{ label: 'دلیل', value: structuredResult.reason }] : []),
          ]} />
        </ErpSection>
      )}
      {duty.access === 'AVAILABLE' && (
        <ErpSection title="پذیرش مسئولیت" description="با پذیرش این وظیفه، مسئول انجام آن می‌شوید و نتیجه به نام شما ثبت می‌شود.">
          <DestinationDutyClaimAction duty={duty} disabled={state.loading || state.stale} onClaimed={load} />
        </ErpSection>
      )}
      <ErpSection title="اطلاعات لازم">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {Object.entries(duty.fields).map(([key, value]) => (
            <ErpFieldView key={key} label={fieldLabel[key] || key} value={key === 'dueAt' ? duty.dueAtDisplay : value || '—'} />
          ))}
        </div>
      </ErpSection>
      {duty.evidence.length > 0 && (
        <ErpSection title="شواهد مجاز" description="فقط نوع شواهدی که پاکت جاری اجازه داده است نمایش داده می‌شود.">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {duty.evidence.map((evidence) => (
              <ErpFieldView key={evidence.kind} label="نوع شاهد" value={evidenceLabel[evidence.kind] || 'شاهد مجاز وظیفه'} />
            ))}
          </div>
        </ErpSection>
      )}
      {['HIRING_COLLATERAL_VERIFY_RECEIPT', 'HIRING_COLLATERAL_VERIFY_ORIGINAL_RETURN'].includes(duty.sourceActionCode) && ['ASSIGNEE', 'SHARED'].includes(duty.access) && duty.status === 'OPEN' && financeContext && (
        <ErpSection title="جزئیات لازم برای تأیید" description="این اطلاعات فقط در محدوده همین وظیفه حسابداری نمایش داده می‌شود.">
          <ErpSummaryGrid columns={2} items={[
            { label: 'نوع وثیقه', value: financeContext.type || '—' },
            { label: 'مبلغ', value: financeContext.amountRials ? `${formatNumericInputText(String(financeContext.amountRials)).displayText} ریال` : '—' },
            ...(duty.sourceActionCode === 'HIRING_COLLATERAL_VERIFY_RECEIPT' ? [
              { label: 'شناسه یا سریال', value: financeContext.identifier || '—' },
              { label: 'صادرکننده یا ضامن', value: financeContext.issuerOrGuarantor || '—' },
              { label: 'محل نگهداری اصل', value: financeContext.custodyLocation || '—' },
              { label: 'تاریخ دریافت', value: financeContext.receivedAt ? new Date(financeContext.receivedAt).toLocaleDateString('fa-IR') : '—' },
            ] : [
              { label: 'تحویل‌گیرنده اصل', value: financeContext.returnedTo || '—' },
              { label: 'شرح بازگرداندن', value: financeContext.evidenceNote || '—' },
            ]),
          ]} />
          <ErpButton className="mt-4" label="دریافت فایل مدرک" variant="soft" disabled={Boolean(pendingAction)} onClick={() => void downloadFinanceEvidence()} />
        </ErpSection>
      )}
      {duty.sourceActionCode === 'HIRING_CONTRACT_REVIEW' && ['ASSIGNEE', 'SHARED'].includes(duty.access) && duty.status === 'OPEN' && financeContext && (
        <ErpSection title="جزئیات لازم برای بررسی قرارداد" description="این پاکت فقط اطلاعات همین قرارداد را نمایش می‌دهد و دسترسی به پرونده منابع انسانی ایجاد نمی‌کند.">
          <ErpSummaryGrid columns={2} items={[
            { label: 'نام شخص', value: financeContext.candidateName || '—' },
            { label: 'مرجع امن پرونده', value: financeContext.caseReference || '—' },
            { label: 'شماره قرارداد', value: financeContext.contractNumber || '—' },
            { label: 'نسخه', value: Number(financeContext.version || 0).toLocaleString('fa-IR') },
            { label: 'شروع اعتبار', value: financeContext.effectiveFrom ? new Date(financeContext.effectiveFrom).toLocaleDateString('fa-IR') : '—' },
            { label: 'پایان اعتبار', value: financeContext.effectiveTo ? new Date(financeContext.effectiveTo).toLocaleDateString('fa-IR') : '—' },
            { label: 'ثبت‌کننده', value: financeContext.recorderName || '—' },
            { label: 'زمان ارسال', value: financeContext.submittedAt ? new Date(financeContext.submittedAt).toLocaleString('fa-IR') : '—' },
          ]} />
          <ErpButton className="mt-4" label="دریافت اسکن قرارداد" variant="soft" disabled={Boolean(pendingAction)} onClick={() => void downloadFinanceEvidence()} />
        </ErpSection>
      )}
      {duty.sourceActionCode === 'HIRING_COLLATERAL_RECORD_RECEIPT' && duty.access === 'ASSIGNEE' && duty.status === 'OPEN' && financeContext && (
        <ErpSection title="ثبت دریافت وثیقه" description="فقط اطلاعات لازم برای تحویل و نگهداری اصل ثبت می‌شود؛ پرونده منابع انسانی در دسترس شما قرار نمی‌گیرد.">
          <div className="grid gap-3 md:grid-cols-2">
            <ErpField label="نوع وثیقه"><ErpFieldView label="نوع" value={financeContext.type} /></ErpField>
            <ErpField label="مبلغ به ریال"><ErpRialInput value={receipt.amountRials} onValueChange={(amountRials) => setReceipt({ ...receipt, amountRials })} /></ErpField>
            <ErpField label="شناسه یا سریال"><ErpInput value={receipt.identifier} onChange={(event) => setReceipt({ ...receipt, identifier: event.target.value })} /></ErpField>
            <ErpField label="صادرکننده یا ضامن"><ErpInput value={receipt.issuerOrGuarantor} onChange={(event) => setReceipt({ ...receipt, issuerOrGuarantor: event.target.value })} /></ErpField>
            <ErpField label="محل نگهداری اصل" required><ErpInput value={receipt.custodyLocation} onChange={(event) => setReceipt({ ...receipt, custodyLocation: event.target.value })} /></ErpField>
            <ErpPersianDateField label="تاریخ دریافت" required disableFutureDates value={receipt.receivedAt} onChange={(receivedAt) => setReceipt({ ...receipt, receivedAt })} />
            <ErpField label="اسکن مدرک دریافت" required><ErpInput type="file" onChange={(event) => setReceipt({ ...receipt, file: event.target.files?.[0] || null })} /></ErpField>
          </div>
          <ErpButton className="mt-4" label="ثبت دریافت و ارسال برای تأیید" disabled={Boolean(pendingAction) || !receipt.file || !receipt.receivedAt || !receipt.custodyLocation.trim()} onClick={() => void recordReceipt()} />
        </ErpSection>
      )}
      {duty.sourceActionCode === 'HIRING_COLLATERAL_RECORD_ORIGINAL_RETURN' && duty.access === 'ASSIGNEE' && duty.status === 'OPEN' && financeContext && (
        <ErpSection title="ثبت بازگرداندن اصل وثیقه" description="تحویل اصل و فایل مدرک در سابقه نسخه‌شده ثبت می‌شود.">
          <div className="grid gap-3 md:grid-cols-2">
            <ErpField label="اصل وثیقه به چه کسی تحویل شد؟" required><ErpInput value={originalReturn.returnedTo} onChange={(event) => setOriginalReturn({ ...originalReturn, returnedTo: event.target.value })} /></ErpField>
            <ErpField label="شرح بازگرداندن اصل وثیقه" required><ErpTextarea value={originalReturn.evidenceNote} onChange={(event) => setOriginalReturn({ ...originalReturn, evidenceNote: event.target.value })} /></ErpField>
            <ErpField label="فایل مدرک بازگرداندن" required><ErpInput type="file" onChange={(event) => setOriginalReturn({ ...originalReturn, file: event.target.files?.[0] || null })} /></ErpField>
          </div>
          <ErpButton className="mt-4" label="ثبت بازگرداندن و ارسال برای تأیید" disabled={Boolean(pendingAction) || !originalReturn.file || !originalReturn.returnedTo.trim() || !originalReturn.evidenceNote.trim()} onClick={() => void recordOriginalReturn()} />
        </ErpSection>
      )}
      {isCollateralVerificationDecision && duty.allowedActionCodes.length > 0 && ['ASSIGNEE', 'SHARED'].includes(duty.access) && duty.status === 'OPEN' && (
        <ErpSection title="ثبت نتیجه" description="ابتدا تصمیم را انتخاب کنید؛ نتیجه فقط با ارسال صریح ثبت می‌شود.">
          <div className="space-y-3">
            <ErpField label="تصمیم" required>
              <ErpAdaptiveSelect label="تصمیم" value={collateralDecisionAction} onValueChange={(value) => { setCollateralDecisionAction(value); setReason(''); setReasonError(null); }} disabled={Boolean(pendingAction) || state.loading || state.stale}>
                <option value="">انتخاب کنید</option>
                {duty.allowedActionCodes.includes('APPROVE') && <option value="APPROVE">تأیید</option>}
                {duty.allowedActionCodes.includes('RETURN') && <option value="RETURN">بازگرداندن برای اصلاح</option>}
              </ErpAdaptiveSelect>
            </ErpField>
            {collateralDecisionAction === 'RETURN' && (
              <ErpField label="دلیل بازگرداندن برای اصلاح" required error={reasonError}>
                <ErpTextarea value={reason} onChange={(event) => { setReason(event.target.value); setReasonError(null); }} disabled={Boolean(pendingAction) || state.loading || state.stale} />
              </ErpField>
            )}
            <ErpButton
              label={pendingAction ? 'در حال ارسال…' : 'ارسال تصمیم'}
              tone={collateralDecisionAction === 'RETURN' ? 'warning' : 'success'}
              disabled={Boolean(pendingAction) || state.loading || state.stale || !collateralDecisionAction}
              onClick={() => {
                if (collateralDecisionAction === 'RETURN' && reason.trim().length < 3) {
                  setReasonError('دلیل کوتاه و روشن بازگرداندن را وارد کنید.');
                  return;
                }
                respond(collateralDecisionAction);
              }}
            />
          </div>
        </ErpSection>
      )}
      {contractDispatchDecision && duty.status === 'OPEN' && <ErpSection title="بررسی قرارداد">
        <ErpButton label="مشاهده قرارداد و ثبت تصمیم" href={duty.destinationHref!} tone="primary" />
      </ErpSection>}
      {!contractDispatchDecision && !isCollateralVerificationDecision && duty.allowedActionCodes.length > 0 && ['ASSIGNEE', 'SHARED'].includes(duty.access) && duty.status === 'OPEN' && (
        <ErpSection title="ثبت نتیجه" description={loadingCancellationDecision ? undefined : "نتیجه مستقیماً و یک‌بار به فرایند مبدأ بازگردانده می‌شود."}>
          {correctionAction && (
            <div className="mb-4">
              <label className="sds-text-secondary mb-3 block text-sm font-semibold" htmlFor="duty-reason">دلیل اقدام</label>
              <ErpTextarea
                id="duty-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                disabled={Boolean(pendingAction) || state.loading || state.stale}
                aria-invalid={Boolean(reasonError)}
                aria-describedby={reasonError ? 'duty-reason-hint duty-reason-error' : 'duty-reason-hint'}
              />
              <p id="duty-reason-hint" className="sds-text-muted mt-2 text-xs">{loadingCancellationDecision
                ? 'دلیل رد به کاربر لجستیک نمایش داده می‌شود.' : 'مشکل و اقدام اصلاحی لازم را کوتاه و روشن بنویسید.'}</p>
              {reasonError && <p id="duty-reason-error" role="alert" className="mt-2 text-sm font-semibold text-[var(--sds-danger)]">{reasonError}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                <ErpButton label="ثبت تصمیم" tone="warning" disabled={Boolean(pendingAction) || state.loading || state.stale} onClick={() => respond(correctionAction)} />
                <ErpButton label="انصراف" variant="soft" disabled={Boolean(pendingAction)} onClick={() => { setCorrectionAction(null); setReason(''); setReasonError(null); }} />
              </div>
            </div>
          )}
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {duty.allowedActionCodes.map((actionCode) => {
              const presentation = actionPresentation[actionCode];
              if (!presentation) return null;
              return (
                <ErpButton
                  key={actionCode}
                  label={pendingAction === actionCode ? 'در حال ثبت…'
                    : duty.sourceActionCode === 'ACCOUNTING_VERIFY_CONTRACT_CORRECTION' && actionCode === 'VERIFY' && duty.responseRequiresReason ? 'بستن درخواست'
                    : duty.sourceActionCode === 'ACCOUNTING_VERIFY_CONTRACT_CORRECTION' && actionCode === 'RETURN_TO_SELLER' ? 'درخواست فرصت مجدد از مدیر'
                    : loadingCancellationDecision && actionCode === 'APPROVE' ? 'تأیید درخواست لغو' : presentation.label}
                  icon={presentation.icon}
                  tone={presentation.tone}
                  variant={actionCode === 'APPROVE' ? 'solid' : 'soft'}
                  disabled={Boolean(pendingAction) || state.loading || state.stale || Boolean(correctionAction && correctionAction === actionCode)}
                  onClick={() => loadingCancellationDecision && actionCode === 'APPROVE'
                    ? setLoadingCancellationConfirmationOpen(true) : !duty.responseRequiresReason && ['APPROVE', 'FORWARD_TO_MANAGER', 'VERIFY'].includes(actionCode)
                    ? respond(actionCode) : setCorrectionAction(actionCode)}
                />
              );
            })}
          </div>
        </ErpSection>
      )}
      {duty.canReassign && (
        <ErpSection title="واگذاری مجدد" description="مهلت و نسخه پرونده تغییر نمی‌کند و این اقدام در تاریخچه ثبت می‌شود.">
          <ErpFieldView
            label="مسئول فعلی"
            value={duty.currentAssignee ? `${duty.currentAssignee.displayName} · @${duty.currentAssignee.username}` : 'بدون مسئول'}
          />
          {eligibleAssignees.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div>
                <label className="sds-text-secondary mb-2 block text-sm font-semibold" htmlFor="duty-reassignment-target">مسئول جدید</label>
                <ErpAdaptiveSelect
                  id="duty-reassignment-target"
                  label="مسئول جدید"
                  value={reassignmentTarget}
                  onValueChange={setReassignmentTarget}
                  disabled={Boolean(pendingAction)}
                >
                  <option value="">انتخاب کنید</option>
                  {eligibleAssignees.map((user) => <option key={user.id} value={user.id}>{user.displayName} · @{user.username}</option>)}
                </ErpAdaptiveSelect>
              </div>
              <div>
                <label className="sds-text-secondary mb-2 block text-sm font-semibold" htmlFor="duty-reassignment-reason">دلیل واگذاری</label>
                <ErpTextarea
                  id="duty-reassignment-reason"
                  value={reassignmentReason}
                  onChange={(event) => setReassignmentReason(event.target.value)}
                  disabled={Boolean(pendingAction)}
                />
              </div>
              <ErpButton
                label={pendingAction === 'REASSIGN' ? 'در حال واگذاری…' : 'واگذاری مجدد'}
                tone="warning"
                variant="solid"
                disabled={Boolean(pendingAction)}
                onClick={requestReassignment}
              />
            </div>
          ) : <ErpInlineState kind="empty" title="کاربر واجد شرایط دیگری وجود ندارد" />}
        </ErpSection>
      )}
      {duty.accessProvenance.length > 0 && (
        <ErpSection title="منشأ دسترسی مؤثر" description="این تصمیم با نتیجه متمرکز دسترسی و منشأ مجوزهای فعلی کنترل می‌شود.">
          <div className="space-y-2">
            {uniqueAccessProvenance(duty.accessProvenance).map((item) => <ErpFieldView key={item} label="مجوز مؤثر" value={item} />)}
          </div>
        </ErpSection>
      )}
      {loadingCancellationDecision && (
        <ErpSheet
          open={loadingCancellationConfirmationOpen}
          onClose={() => setLoadingCancellationConfirmationOpen(false)}
          title="تأیید ابطال اسناد و لغو بارگیری"
          appearance={workspace === 'logistics' ? 'form' : undefined} presentation="modal"
          scope={overlayScope}
          pending={pendingAction === 'APPROVE'}
          footer={
            <div className="flex gap-2">
              <ErpButton label="انصراف" variant="soft" onClick={() => setLoadingCancellationConfirmationOpen(false)} disabled={Boolean(pendingAction)} />
              <ErpButton label="ابطال اسناد و لغو بارگیری" tone="danger" variant="solid" onClick={() => {
                setLoadingCancellationConfirmationOpen(false);
                respond('APPROVE');
              }} disabled={Boolean(pendingAction) || duty.status !== 'OPEN' || state.loading || state.stale} />
            </div>
          }
        >
          <p className="sds-text-secondary">اسناد این درخواست باطل و بار آزاد می‌شود. پذیرش راننده و خودرو در گارد باز می‌ماند.</p>
        </ErpSheet>
      )}
      <ErpSheet
        open={reassignmentConfirmationOpen}
        onClose={() => setReassignmentConfirmationOpen(false)}
        title="تأیید انتقال مسئولیت"
        appearance={workspace === 'logistics' ? 'form' : undefined} presentation="modal"
        scope={overlayScope}
        pending={pendingAction === 'REASSIGN'}
        footer={(
          <div className="flex gap-2">
            <ErpButton label="انصراف" variant="soft" onClick={() => setReassignmentConfirmationOpen(false)} disabled={Boolean(pendingAction)} />
            <ErpButton label="تأیید و انتقال مسئولیت" tone="warning" variant="solid" onClick={() => void reassign()} disabled={Boolean(pendingAction)} />
          </div>
        )}
      >
        <ErpSummaryGrid columns={2} items={[
          { label: 'مسئول فعلی', value: duty.currentAssignee?.displayName || 'بدون مسئول' },
          { label: 'مسئول جدید', value: eligibleAssignees.find((user) => user.id === reassignmentTarget)?.displayName || '—' },
          { label: 'دلیل واگذاری', value: reassignmentReason },
        ]} />
      </ErpSheet>
      {duty.history.length > 0 && (
        <ErpSection title="تاریخچه وظیفه">
          <div className="space-y-3">
            {duty.history.map((event) => (
              <ErpFieldView key={event.version} label={eventLabel[event.eventCode] || 'رویداد وظیفه'} value={new Date(event.createdAt).toLocaleString('fa-IR')} hint={displayHistoryReason(event.reason)} />
            ))}
          </div>
        </ErpSection>
      )}
    </ErpPage>
  );
}
