"use client";
import { accountingCorrectionFields } from "@/features/accounting/accountingCorrectionFields";
import ContractDispatchCreditPanel from '@/features/sales/ContractDispatchCreditPanel';
import ContractCustomerPostedAccount from '@/features/accounting/ContractCustomerPostedAccount';
import AccountingCustomerCategoryBadge from '@/features/accounting/AccountingCustomerCategoryBadge';
import { contractLifecycleLabel, contractLifecycleFilterOptions } from '@/features/sales/contractLifecyclePresentation';
import { ErpInput, ErpSearchableSelect } from "@/components/erp";
import { useCallback, useEffect, useState, useRef, use } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { isAxiosError } from "axios";
import {
  FaBalanceScale,
  FaCheckCircle,
  FaDownload,
  FaEdit,
  FaExclamationTriangle,
  FaFileInvoice,
  FaFlag,
  FaMoneyCheckAlt,
  FaPrint,
  FaReceipt,
  FaSync,
  FaTimes,
  FaTrashAlt,
} from "react-icons/fa";
import {
  ErpButton,
  ErpInlineState,
  ErpLoading,
  ErpPage,
  ErpSection,
  ErpSheet,
  ErpSkeleton,
  ErpSegmentedControl,
  ErpSummaryGrid,
  ErpTwoColumn,
} from "@/components/erp";
import { accountingAPI, dashboardAPI } from "@/lib/api";
import { downloadBlobResponse } from "@/lib/downloadFile";
import { operationalStatusLabel } from "@/features/dispatch/operationalStatusPresentation";
import { userFacingError } from "@/features/dispatch/userFacingError";
import AccountingCustomPrintSettings, { defaultCustomPrintSettings, salesPdfVariantLabels, type SalesPdfVariant, type CustomPrintPreset, type CustomProductRowsMode, type CustomPrintSettings } from '@/features/accounting/AccountingCustomPrintSettings';
import AccountingContractPrintActions, { accountingContractTabs } from "@/features/accounting/AccountingContractPrintActions";
import { accountingReviewReturn, financialRecordReviewHref } from "@/features/accounting/financialRecordReviewHref";
import AccountingActionModal from "@/features/accounting/AccountingActionModal";
import {
  announceCrossWorkspaceDutyChanged,
  crossWorkspaceDutyApi,
} from "@/features/cross-workspace-duties/crossWorkspaceDutyApi";
import { InvoiceDraftEditor } from "@/features/accounting/InvoiceDraftEditor";
import { invoiceDraftApprovalCommand, type InvoiceDraftApprovalIdentity } from "@/features/accounting/invoiceDraftApproval";
import { workspaceHistoryPosition } from "@/lib/workspaceBackNavigation";
import AccountingVoidWorkflowPanel, {
  type AccountingVoidWorkflowView,
} from "@/features/accounting/AccountingVoidWorkflowPanel";
import PersianCalendar from "@/lib/persian-calendar";
import {
  financialEvidenceCaseHref,
  financialEvidenceReviewFromConflict,
  isFinancialEvidenceReviewCase,
} from "@/features/accounting/financialEvidenceReview";
import {
  CompactQueueItem,
  accountingActionAvailability,
  StatusBadge,
  contractStatusLabels,
  dateFa,
  invoiceStatusLabels,
  money,
  receivableStatusLabels,
  sourceStatusLabels,
  taxStatusLabels,
} from "@/features/accounting/accountingUi";

const toPdfViewerUrl = (url: string) => `${url}#page=1&zoom=page-fit`;





const financialRecordKindLabels: Record<string, string> = {
  INVOICE_CANDIDATE: "صورتحساب قرارداد",
  RECEIVABLE: "دریافتنی قرارداد",
  PAYMENT: "دریافت ثبت‌شده",
  TAX_RECORD: "پرونده مالیاتی",
};
const correctionPriorityLabels: Record<string, string> = {
  LOW: "کم",
  MEDIUM: "متوسط",
  HIGH: "زیاد",
  CRITICAL: "فوری",
};

const formatLifecycleBlockers = (blockers: any[]) =>
  blockers
    .map((item) => {
      const dependencies = (item.details || []).map((detail: any) =>
        [detail.kind, detail.reference || detail.id, detail.status]
          .filter(Boolean)
          .join(" / "),
      );
      return `${item.label} (${item.count})${dependencies.length ? `: ${dependencies.join("، ")}` : ""}`;
    })
    .join("؛ ");

type ReadState<T, Failure extends string = "error"> =
  | { status: "loading" }
  | { status: "ready"; data: T }
  | { status: Failure };

type ContractReadFailure = "missing" | "denied" | "error";
const lifecycleRoles = new Set(["ADMIN", "MANAGER", "USER", "MODERATOR", "SALES"]);
type LifecycleBlocker = { code: string; label: string; count: number };
type LifecyclePreview = {
  deactivationEligibility: { blockers: LifecycleBlocker[] };
  deleteEligibility: { blockers: LifecycleBlocker[] };
};

const contractReadFailure = (error: unknown): ContractReadFailure => {
  const status = isAxiosError(error) ? error.response?.status : undefined;
  if (status === 404) return "missing";
  if (status === 401 || status === 403) return "denied";
  return "error";
};

const contractFailureMessages = {
  missing: { kind: "empty", title: "قرارداد یافت نشد", detail: "این قرارداد در رجیستر حسابداری پیدا نشد." },
  denied: { kind: "permission", title: "دسترسی به قرارداد مجاز نیست", detail: "مجوز مشاهده این پرونده حسابداری را ندارید." },
  error: { kind: "error", title: "پرونده حسابداری قرارداد", detail: "دریافت پرونده حسابداری قرارداد انجام نشد." },
} as const;

export default function AccountingContractDetailPage(props: {
  params: Promise<{ contractId: string }>;
}) {
  const params = use(props.params);
  return <AccountingContractDossier key={params.contractId} params={params} />;
}

function AccountingContractDossier({ params }: { params: { contractId: string } }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const focusKind =
    searchParams.get("focus") === "receivable" ||
    searchParams.get("focus") === "check"
      ? (searchParams.get("focus") as "receivable" | "check")
      : null;
  const focusedRecordId = (searchParams.get("recordId") || "").trim();
  const requestedReturn = searchParams.get("returnTo") || "";
  const backHref = accountingReviewReturn(requestedReturn, "/dashboard/accounting/contracts");
  const [detail, setDetail] = useState<ReadState<any, ContractReadFailure>>({ status: "loading" });
  const data = detail.status === "ready" ? detail.data : null;
  const [detailSection, setDetailSection] = useState<
    "summary" | "items" | "financial" | "collections" | "compliance"
  >(searchParams.get("section") === "financial" ? "financial" : "summary");
  const [lifecycleRead, setLifecycleRead] = useState<ReadState<LifecyclePreview>>({ status: "loading" });
  const [roleRead, setRoleRead] = useState<ReadState<string>>({ status: "loading" });
  const detailReadVersion = useRef(0);
  const lifecycle = lifecycleRead.status === "ready" ? lifecycleRead.data : null;
  const userRole = roleRead.status === "ready" ? roleRead.data : null;
  const canManageLifecycle = detail.status === "ready" && Boolean(lifecycle && userRole);
  const [lifecycleTarget, setLifecycleTarget] = useState<{
    action: "DELETE" | "DEACTIVATE" | "REACTIVATE";
    mode: "REQUEST" | "DIRECT";
  } | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);
  const [pendingDraftAction, setPendingDraftAction] = useState<(() => void) | null>(null);
  const draftDirtyRef = useRef(false);
  const approvalIdentityRef = useRef<InvoiceDraftApprovalIdentity | null>(null);
  const draftHistoryPosition = useRef<number | undefined>(undefined);
  const replayingDraftAction = useRef(false);
  const onDraftDirtyChange = useCallback((dirty: boolean) => {
    if (dirty && !draftDirtyRef.current) {
      draftHistoryPosition.current = workspaceHistoryPosition(history.state);
    }
    draftDirtyRef.current = dirty;
    setDraftDirty(dirty);
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!draftDirtyRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const guard = (event: MouseEvent) => {
      if (!draftDirtyRef.current || replayingDraftAction.current || !(event.target instanceof Element)) return;
      const action = event.target.closest('a[href], button');
      if (!(action instanceof HTMLElement) || action.closest('[data-invoice-draft-editor]')) return;
      if (action.closest('[role=dialog]')?.querySelector('[data-draft-exit-dialog]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setPendingDraftAction(() => () => { if (action.isConnected) action.click(); });
    };
    // Navigation API can cancel same-document Back/Forward without modifying the history stack.
    const navigation = (window as Window & { navigation?: EventTarget & { traverseTo: (key: string) => unknown } }).navigation;
    let pendingHistoryDistance: number | undefined;
    const guardTraversal = (raw: Event) => {
      const event = raw as Event & { navigationType?: string; destination?: { key?: string } };
      const key = event.destination?.key;
      if (pendingHistoryDistance !== undefined || !draftDirtyRef.current || event.navigationType !== 'traverse' || !event.cancelable || !key) return;
      event.preventDefault();
      setPendingDraftAction(() => () => { void navigation?.traverseTo(key); });
    };
    navigation?.addEventListener('navigate', guardTraversal);
    const guardCommittedTraversal = (event: PopStateEvent) => {
      const origin = draftHistoryPosition.current;
      const destination = workspaceHistoryPosition(event.state);
      if (pendingHistoryDistance !== undefined && destination === origin) {
        const distance = pendingHistoryDistance;
        pendingHistoryDistance = undefined;
        event.stopImmediatePropagation();
        setPendingDraftAction(() => () => history.go(distance));
        return;
      }
      if (!draftDirtyRef.current || origin === undefined || destination === undefined || destination === origin) return;
      const distance = destination - origin;
      // Return to the existing entry before Next processes the traversal.
      // Adding an entry here would erase the user's forward history.
      event.stopImmediatePropagation();
      pendingHistoryDistance = distance;
      history.go(-distance);
    };
    window.addEventListener('popstate', guardCommittedTraversal, true);
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', guard, true);
    return () => {
      navigation?.removeEventListener('navigate', guardTraversal);
      window.removeEventListener('popstate', guardCommittedTraversal, true);
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', guard, true);
    };
  }, []);

  const discardDraftAndContinue = () => {
    const action = pendingDraftAction;
    setPendingDraftAction(null);
    draftDirtyRef.current = false;
    setDraftDirty(false);
    setEditingDraftId(null);
    if (action) {
      replayingDraftAction.current = true;
      action();
      replayingDraftAction.current = false;
    }
  };
  const [pdfActionLoading, setPdfActionLoading] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reviewActionUrl, setReviewActionUrl] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [voidTarget, setVoidTarget] = useState<any | null>(null);
  const [startVoidTarget, setStartVoidTarget] = useState<any | null>(null);
  const [voidReceivableTarget, setVoidReceivableTarget] = useState<{
    workflow: AccountingVoidWorkflowView;
    receivableId: string;
  } | null>(null);
  const [resolveTaxTarget, setResolveTaxTarget] = useState<{
    workflow: AccountingVoidWorkflowView;
    taxRecordId: string;
  } | null>(null);
  const [cancelVoidTarget, setCancelVoidTarget] =
    useState<AccountingVoidWorkflowView | null>(null);
  const [replacementTarget, setReplacementTarget] = useState<any | null>(null);
  const [resolveTarget, setResolveTarget] = useState<any | null>(null);
  const [flagModalOpen, setFlagModalOpen] = useState(false);
  const [flagCloseTarget, setFlagCloseTarget] = useState<{
    item: any;
    mode: "resolve" | "cancel";
  } | null>(null);
  const [correctionModalOpen, setCorrectionModalOpen] = useState(false);
  const [salesPdfVariant, setSalesPdfVariant] =
    useState<SalesPdfVariant>("accounting");
  const [customPrintSettings, setCustomPrintSettings] =
    useState<CustomPrintSettings>(defaultCustomPrintSettings);
  const [collectionFocusState, setCollectionFocusState] = useState<
    "focused" | "missing" | null
  >(null);
  const [highlightedCollectionId, setHighlightedCollectionId] = useState<
    string | null
  >(null);

  const recordPaperSignature = async () => {
    if (actionLoading || !data?.contract?.capabilities?.canRecordPaperSignature) return;
    setActionLoading(true); setActionError(null);
    try {
      const response = await accountingAPI.recordCustomerPaperSignature(params.contractId, data.contract.commercialRevision);
      if (!response.data.success) throw new Error(response.data.error || 'ثبت امضای کاغذی انجام نشد');
      await loadDetail();
    } catch (error) { setActionError(userFacingError(error, 'ثبت امضای کاغذی مشتری انجام نشد؛ اطلاعات قرارداد را تازه‌سازی کنید.')); }
    finally { setActionLoading(false); }
  };

  const loadLifecycle = useCallback(async () => {
    const version = detailReadVersion.current;
    setLifecycleRead({ status: "loading" });
    try {
      const { data: response } = await accountingAPI.getContractLifecycle(params.contractId);
      if (version !== detailReadVersion.current) return;
      const preview = response.data;
      setLifecycleRead(
        response.success &&
          Array.isArray(preview?.deactivationEligibility?.blockers) &&
          Array.isArray(preview?.deleteEligibility?.blockers)
          ? { status: "ready", data: preview }
          : { status: "error" },
      );
    } catch {
      if (version === detailReadVersion.current) setLifecycleRead({ status: "error" });
    }
  }, [params.contractId]);

  const loadLifecycleRole = useCallback(async () => {
    const version = detailReadVersion.current;
    setRoleRead({ status: "loading" });
    try {
      const { data: response } = await dashboardAPI.getProfile();
      if (version !== detailReadVersion.current) return;
      const role = response.data?.role;
      setRoleRead(
        response.success && lifecycleRoles.has(role)
          ? { status: "ready", data: role }
          : { status: "error" },
      );
    } catch {
      if (version === detailReadVersion.current) setRoleRead({ status: "error" });
    }
  }, []);

  const loadDetail = useCallback(async () => {
    const version = ++detailReadVersion.current;
    setDetail({ status: "loading" });
    setLifecycleTarget(null);
    setLifecycleRead({ status: "loading" });
    setRoleRead({ status: "loading" });
    try {
      const { data: response } = await accountingAPI.getContract(params.contractId);
      if (version !== detailReadVersion.current) return;
      if (!response.success || response.data?.contract?.contractId !== params.contractId) {
        setDetail({ status: "error" });
        return;
      }
      setDetail({ status: "ready", data: response.data });
      void loadLifecycle();
      void loadLifecycleRole();
    } catch (error) {
      if (version === detailReadVersion.current) {
        setDetail({ status: contractReadFailure(error) });
      }
    }
  }, [loadLifecycle, loadLifecycleRole, params.contractId]);

  useEffect(() => {
    void loadDetail();
    return () => { detailReadVersion.current += 1; };
  }, [loadDetail]);

  useEffect(() => {
    if (!data || !focusKind || !focusedRecordId) {
      setCollectionFocusState(null);
      setHighlightedCollectionId(null);
      return;
    }
    const rows =
      focusKind === "receivable"
        ? data.receivables || []
        : data.paymentEvents || [];
    const target = rows.find((row: any) => row.id === focusedRecordId);
    if (!target) {
      setCollectionFocusState("missing");
      setHighlightedCollectionId(null);
      const behavior = window.matchMedia("(prefers-reduced-motion: reduce)")
        .matches
        ? "auto"
        : "smooth";
      document
        .getElementById("collections")
        ?.scrollIntoView({ behavior, block: "start" });
      return;
    }
    const domId = `collection-${focusKind}-${focusedRecordId}`;
    setCollectionFocusState("focused");
    setHighlightedCollectionId(domId);
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)")
      .matches
      ? "auto"
      : "smooth";
    window.requestAnimationFrame(() =>
      document
        .getElementById(domId)
        ?.scrollIntoView({ behavior, block: "center" }),
    );
    const timeout = window.setTimeout(
      () => setHighlightedCollectionId(null),
      4000,
    );
    return () => window.clearTimeout(timeout);
  }, [data, focusKind, focusedRecordId]);

  const runAccountingAction = async (submit: () => Promise<unknown>) => {
    try {
      setActionError(null);
      setReviewActionUrl(null);
      setActionLoading(true);
      await submit();
      await loadDetail();
      return true;
    } catch (error) {
      console.error("Accounting action failed:", error);
      const response = (error as any)?.response?.data;
      setActionError(userFacingError(error, "اقدام حسابداری انجام نشد"));
      const exactReviewUrl = financialEvidenceReviewFromConflict(response);
      if (exactReviewUrl && !draftDirtyRef.current) await loadDetail();
      setReviewActionUrl(exactReviewUrl);
      return false;
    } finally {
      setActionLoading(false);
    }
  };

  const execute = (action: any) => runAccountingAction(() => accountingAPI.executeAction(action));

  const approveInvoiceDraft = (invoiceId: string, details: { systemInvoiceNumber: string; systemInvoiceDate: string; sepidarAmount: string }) => {
    const { identity, command } = invoiceDraftApprovalCommand(approvalIdentityRef.current, invoiceId, details);
    approvalIdentityRef.current = identity;
    return execute(command);
  };

  const submitLifecycle = async (values: Record<string, string | number>) => {
    if (!canManageLifecycle || !lifecycleTarget || actionLoading) return;
    const reason = String(values.reason || "").trim();
    try {
      setActionError(null);
      setActionLoading(true);
      if (lifecycleTarget.mode === "DIRECT") {
        await accountingAPI.executeContractLifecycle(params.contractId, {
          action: lifecycleTarget.action,
          reason,
        });
      } else {
        await accountingAPI.requestContractLifecycle(params.contractId, {
          kind: lifecycleTarget.action,
          reason,
        });
      }
      setLifecycleTarget(null);
      if (
        lifecycleTarget.action === "DELETE" &&
        lifecycleTarget.mode === "DIRECT"
      ) {
        router.push("/dashboard/accounting/contracts");
        return;
      }
      await loadDetail();
    } catch (error: any) {
      const blockers = error?.response?.data?.blockers || [];
      setActionError(
        blockers.length
          ? `اقدام متوقف شد: ${formatLifecycleBlockers(blockers)}`
          : userFacingError(error, "اقدام مدیریت وضعیت قرارداد انجام نشد"),
      );
    } finally {
      setActionLoading(false);
    }
  };

  const decideLifecycle = async (
    requestId: string,
    decision: "APPROVE" | "REJECT",
  ) => {
    if (!canManageLifecycle || actionLoading) return;
    try {
      setActionLoading(true);
      setActionError(null);
      await accountingAPI.decideContractLifecycleRequest(requestId, {
        decision,
        reason:
          decision === "REJECT" ? "درخواست مدیریت وضعیت رد شد" : undefined,
      });
      await loadDetail();
    } catch (error: any) {
      const blockers = error?.response?.data?.blockers || [];
      setActionError(
        blockers.length
          ? `اقدام متوقف شد: ${formatLifecycleBlockers(blockers)}`
          : userFacingError(error, "تصمیم درخواست ثبت نشد"),
      );
    } finally {
      setActionLoading(false);
    }
  };

  const deleteDraftRecord = async (values: Record<string, string | number>) => {
    if (!deleteTarget) return;
    const applied = await execute({
      kind: "DELETE_DRAFT_ACCOUNTING_RECORD",
      recordId: deleteTarget.id,
      note: String(
        values.note || "Deleted draft from accounting contract detail",
      ),
    });
    if (applied) setDeleteTarget(null);
  };

  const voidAccountingRecord = async (
    values: Record<string, string | number>,
  ) => {
    if (!voidTarget) return;
    const applied = await execute({
      kind: "VOID_ACCOUNTING_RECORD",
      recordId: voidTarget.sourceRecordId || voidTarget.id,
    });
    if (applied) setVoidTarget(null);
  };

  const startAccountingVoidCase = async (
    values: Record<string, string | number>,
  ) => {
    if (!startVoidTarget) return;
    const reasonKind = String(values.reasonKind || "OTHER");
    const applied = await execute({
      kind: "START_ACCOUNTING_VOID_CASE",
      recordId: startVoidTarget.id,
      reasonKind,
      reason: String(values.reason || "").trim(),
      effectiveAt: PersianCalendar.toGregorian(
        String(values.effectiveAt),
      ).toISOString(),
      ...(reasonKind === "DUPLICATE_ISSUE"
        ? { retainedRecordId: String(values.retainedRecordId || "") }
        : {}),
    });
    if (applied) setStartVoidTarget(null);
  };

  const voidAccountingReceivable = async (
    values: Record<string, string | number>,
  ) => {
    if (!voidReceivableTarget) return;
    const applied = await execute({
      kind: "VOID_ACCOUNTING_RECEIVABLE",
      receivableId: voidReceivableTarget.receivableId,
      reason: String(values.reason || "").trim(),
      effectiveAt: PersianCalendar.toGregorian(
        String(values.effectiveAt),
      ).toISOString(),
    });
    if (applied) setVoidReceivableTarget(null);
  };

  const resolveTaxForVoid = async (values: Record<string, string | number>) => {
    if (!resolveTaxTarget) return;
    const applied = await execute({
      kind: "RESOLVE_TAX_FOR_VOID",
      taxRecordId: resolveTaxTarget.taxRecordId,
      reason: String(values.reason || "").trim(),
      effectiveAt: PersianCalendar.toGregorian(
        String(values.effectiveAt),
      ).toISOString(),
    });
    if (applied) setResolveTaxTarget(null);
  };

  const cancelAccountingVoidCase = async (
    values: Record<string, string | number>,
  ) => {
    if (!cancelVoidTarget) return;
    const applied = await execute({
      kind: "CANCEL_ACCOUNTING_VOID_CASE",
      voidCaseId: cancelVoidTarget.id,
      cancellationReason: String(values.reason || "").trim(),
    });
    if (applied) setCancelVoidTarget(null);
  };

  const createReplacementInvoice = async (
    values: Record<string, string | number>,
  ) => {
    if (!replacementTarget) return;
    const applied = await execute({
      kind: "CREATE_REPLACEMENT_INVOICE",
      contractId: params.contractId,
      correctionRequestId: replacementTarget.correctionRequestId,
      replacesRecordId: replacementTarget.sourceRecordId,
      note: String(values.note || "").trim() || undefined,
      idempotencyKey: `replacement-invoice:${params.contractId}:${replacementTarget.correctionRequestId}`,
    });
    if (applied) setReplacementTarget(null);
  };

  const resolveCorrection = async (values: Record<string, string | number>) => {
    if (!resolveTarget) return;
    if (!canCloseCorrection(resolveTarget.id)) return;
    const resolutionNote = String(values.resolutionNote || "").trim();
    const verification = data?.correctionVerification;
    const applied = verification?.correctionRequestId === resolveTarget.id
      ? await runAccountingAction(async () => {
        await crossWorkspaceDutyApi.respond(verification.duty, "VERIFY", resolutionNote);
        announceCrossWorkspaceDutyChanged();
      })
      : await execute({
        kind: "RESOLVE_CORRECTION",
        correctionRequestId: resolveTarget.id,
        resolutionNote,
      });
    if (applied) setResolveTarget(null);
  };

  const flagContract = async (values: Record<string, string | number>) => {
    const note = String(values.note || "").trim();
    if (!note) return;
    const applied = await execute({
      kind: "FLAG_CONTRACT",
      contractId: params.contractId,
      category: values.category || "OTHER",
      severity: values.severity || "MEDIUM",
      title: String(values.title || "نیازمند بررسی حسابداری"),
      note,
    });
    if (applied) setFlagModalOpen(false);
  };

  const closeFlag = async (values: Record<string, string | number>) => {
    if (!flagCloseTarget) return;
    const note = String(values.note || "").trim();
    if (!note) return;
    const applied = await execute({
      kind:
        flagCloseTarget.mode === "resolve"
          ? "RESOLVE_CONTRACT_FLAG"
          : "CANCEL_CONTRACT_FLAG",
      flagId: flagCloseTarget.item.id,
      ...(flagCloseTarget.mode === "resolve"
        ? { resolutionNote: note }
        : { reason: note }),
    });
    if (applied) setFlagCloseTarget(null);
  };

  const requestCorrection = async (values: Record<string, string | number>) => {
    const reason = String(values.reason || "").trim();
    if (!reason) return;
    try {
      setActionError(null);
      setActionLoading(true);
      await accountingAPI.createCorrectionRequest(
        params.contractId,
        {
          category: String(values.category || "OTHER"),
          priority: String(values.priority || "MEDIUM"),
          reason,
        },
        crypto.randomUUID(),
      );
      await loadDetail();
      setCorrectionModalOpen(false);
    } catch (error) {
      const response = (error as any)?.response?.data;
      setActionError(
        response?.message || "ثبت درخواست اصلاح انجام نشد. دوباره تلاش کنید.",
      );
    } finally {
      setActionLoading(false);
    }
  };

  const openPdfUrl = (url: string, tryPrint: boolean) => {
    const viewerUrl = toPdfViewerUrl(url);
    const pdfWindow = window.open(viewerUrl, "_blank", "noopener,noreferrer");
    if (!pdfWindow) {
      window.location.href = viewerUrl;
      return;
    }

    if (!tryPrint) return;

    const triggerPrint = () => {
      try {
        pdfWindow.focus();
        pdfWindow.print();
      } catch (error) {
        console.error("Print trigger failed:", error);
      }
    };

    try {
      pdfWindow.addEventListener("load", triggerPrint, { once: true });
      setTimeout(triggerPrint, 1200);
    } catch (error) {
      console.error("Print setup failed:", error);
    }
  };

  const applyCustomPreset = (preset: CustomPrintPreset) => {
    setCustomPrintSettings((current) => {
      const next: CustomPrintSettings = {
        ...current,
        preset,
        productRowsMode: preset === "summarized" ? "summarized" : "detailed",
      };

      if (preset === "workshop") {
        return {
          ...next,
          showCustomerSection: false,
          showDeliverySection: true,
          showPrices: false,
          showPaymentSection: false,
          showTotals: false,
          columns: {
            ...next.columns,
            rate: false,
            total: false,
          },
        };
      }

      return {
        ...next,
        showPrices: true,
        showPaymentSection: true,
        showTotals: true,
        columns: {
          ...next.columns,
          rate: true,
          total: true,
        },
      };
    });
  };

  const buildCustomPrintParams = () => {
    if (salesPdfVariant !== "custom") return {};
    const params: Record<string, any> = {
      preset: customPrintSettings.preset,
      productRowsMode: customPrintSettings.productRowsMode,
      showCustomerSection: customPrintSettings.showCustomerSection,
      showProductsSection: customPrintSettings.showProductsSection,
      showPrices: customPrintSettings.showPrices,
      showExplanatoryRows: customPrintSettings.showExplanatoryRows,
      showDeliverySection: customPrintSettings.showDeliverySection,
      showPaymentSection: customPrintSettings.showPaymentSection,
      showTotals: customPrintSettings.showTotals,
      showNotes: customPrintSettings.showNotes,
    };

    Object.entries(customPrintSettings.columns).forEach(([key, value]) => {
      params[`column_${key}`] = value;
    });

    return params;
  };

  const openSalesContractPdf = async (tryPrint = false) => {
    const actionKey = tryPrint ? "PRINT_SALES_PDF" : "DOWNLOAD_SALES_PDF";
    setPdfActionLoading(actionKey);
    try {
      const pdfParams = {
        fresh: true,
        variant: salesPdfVariant,
        ...buildCustomPrintParams(),
      };
      if (tryPrint && (salesPdfVariant === 'production' || salesPdfVariant === 'workshop')) {
        const response = await accountingAPI.downloadSalesContractPdf(params.contractId, pdfParams);
        const url = URL.createObjectURL(new Blob([response.data], { type: 'application/pdf' }));
        openPdfUrl(url, true);
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        return;
      }
      if (!tryPrint) {
        const response = await accountingAPI.downloadSalesContractPdf(
          params.contractId,
          pdfParams,
        );
        downloadBlobResponse(
          response,
          `sales_contract_${params.contractId}_${salesPdfVariant}.pdf`,
        );
        return;
      }

      const response = await accountingAPI.getSalesContractPdf(
        params.contractId,
        pdfParams,
      );
      const url = response.data?.data?.url;
      if (!response.data?.success || !url)
        throw new Error("Sales contract PDF url was not returned");
      openPdfUrl(url, tryPrint);
    } catch (error) {
      console.error("Sales contract PDF failed:", error);
      setActionError(
        tryPrint ? "پرینت قرارداد انجام نشد" : "دانلود PDF قرارداد انجام نشد",
      );
    } finally {
      setPdfActionLoading(null);
    }
  };

  if (detail.status === "loading") return <ErpLoading />;
  if (detail.status !== "ready") {
    const failure = contractFailureMessages[detail.status];
    return (
      <ErpPage appearance="glass"
        eyebrow="حسابداری"
        title={failure.title}
        backHref={backHref}
      >
        <ErpInlineState
          kind={failure.kind}
          title={failure.detail}
          action={detail.status === "error" ? { label: "تلاش دوباره", onClick: loadDetail } : undefined}
        />
      </ErpPage>
    );
  }

  const contract = data.contract;
  const canUseAccountingAction = (kind: string) =>
    accountingActionAvailability(contract, kind)?.visible === true;
  const canExecuteAccountingAction = (kind: string) =>
    accountingActionAvailability(contract, kind)?.enabled === true;
  const accountingActionReason = (kind: string) =>
    accountingActionAvailability(contract, kind)?.reason || undefined;
  const canActFinancially = contract.commercialFlowVersion === 1 ? contract.capabilities?.canActFinancially === true : contract.capabilities?.canActFinancially !== false;
  const source = data.sourceSnapshot;
  const canCreateRecords = contract.accounting.eligibleForFinancialRecords;
  const replacementWorkflow = data.replacementWorkflow;
  const canCloseCorrection = (correctionId: string) => {
    const correction = data.correctionRequests.find((request: { id: string }) => request.id === correctionId);
    if (correction?.status !== "SALES_EDITED") return false;
    if (replacementWorkflow?.correctionRequestId === correctionId && !replacementWorkflow.canResolve) return false;
    return !correction.requestIdempotencyKey || data.correctionVerification?.correctionRequestId === correctionId;
  };
  const replacementRecord = replacementWorkflow?.replacementRecordId
    ? (data.financialRecords || []).find(
        (record: any) => record.id === replacementWorkflow.replacementRecordId,
      )
    : null;
  const reviewCaseForFlag = (flag: any) =>
    (data.financialEvidenceReviewCases || []).find(
      (reviewCase: any) => reviewCase.id === flag.id,
    );

  return (
    <ErpPage appearance="glass"
      eyebrow="حسابداری"
      title={`پرونده حسابداری قرارداد ${contract.contractNumber}`}
      description={<span className="flex flex-wrap items-center gap-2">
        <span>{contract.customer?.displayName}</span>
        <AccountingCustomerCategoryBadge contract={contract} />
      </span>}
      backHref={backHref}
      actions={[
        {
          label: "به‌روزرسانی",
          icon: FaSync,
          onClick: loadDetail,
          tone: "neutral",
        },
      ]}
      metrics={[
        {
          label: "مبلغ قرارداد",
          value: money(contract.accounting.totalContractAmount),
          icon: FaBalanceScale,
          tone: "primary",
        },
        {
          label: "صورتحساب شده",
          value: money(contract.accounting.invoicedAmount),
          icon: FaFileInvoice,
          tone: "info",
        },
        {
          label: "دریافت شده",
          value: money(contract.accounting.receivedAmount),
          icon: FaReceipt,
          tone: "success",
        },
        {
          label: "مانده",
          value: money(contract.accounting.remainingAmount),
          icon: FaMoneyCheckAlt,
          tone:
            contract.accounting.receivableStatus === "OVERDUE"
              ? "danger"
              : "warning",
        },
      ]}
    >
      <ErpSheet appearance="form" open={Boolean(pendingDraftAction) && draftDirty} onClose={() => setPendingDraftAction(null)} title="تغییرات ذخیره‌نشده" presentation="modal">
        <div data-draft-exit-dialog className="space-y-4">
          <p>تغییرات این پیش‌نویس ذخیره نشده است. می‌خواهید بدون ذخیره خارج شوید؟</p>
          <div className="flex flex-wrap gap-2">
            <ErpButton label="بازگشت به ویرایش" onClick={() => setPendingDraftAction(null)} />
            <ErpButton label="خروج بدون ذخیره" tone="danger" onClick={discardDraftAndContinue} />
          </div>
        </div>
      </ErpSheet>
      {actionError &&
        !deleteTarget &&
        !voidTarget &&
        !startVoidTarget &&
        !voidReceivableTarget &&
        !resolveTaxTarget &&
        !cancelVoidTarget &&
        !replacementTarget &&
        !resolveTarget &&
        !flagModalOpen &&
        !correctionModalOpen && (
          <div className="rounded-lg border border-[var(--sds-danger-border)] bg-[var(--sds-danger-surface)] px-4 py-3 text-sm text-[var(--sds-danger)] dark:border-[var(--sds-danger-border)] dark:bg-[var(--sds-danger-surface)] dark:text-[var(--sds-danger)]">
            {actionError}
            {reviewActionUrl && (
              <div className="mt-3">
                <ErpButton
                  label="رفتن به پرونده بررسی"
                  tone="danger"
                  variant="outline"
                  href={reviewActionUrl}
                />
              </div>
            )}
          </div>
        )}
      {contract.customerId && !contract.partnerContext && <ContractCustomerPostedAccount customerId={contract.customerId} contractId={contract.contractId} contractNumber={contract.contractNumber} refreshToken={data} />}
      <ErpSegmentedControl appearance="toolbar" mobileDensity="compact"
        value={detailSection}
        onChange={setDetailSection}
        options={[...accountingContractTabs]}
      />
      <div hidden={detailSection !== "summary"}>
        {!contract.partnerKind && !contract.partnerCaseId && <ErpSection title="امضای مشتری و مجوز ارسال">
          <ContractDispatchCreditPanel contractId={params.contractId} refreshKey={contract.updatedAt} onChanged={() => void loadDetail()}>
            {contract.capabilities?.canRecordPaperSignature && <ErpButton label="ثبت امضای کاغذی مشتری" icon={FaCheckCircle} tone="success" disabled={actionLoading} onClick={() => void recordPaperSignature()} />}
          </ContractDispatchCreditPanel>
        </ErpSection>}
        <ErpSection title="مدیریت وضعیت قرارداد">
          {contract.isInactive && (
            <ErpInlineState
              kind="stale"
              title={`قرارداد غیرفعال است${contract.inactiveReason ? ` — ${contract.inactiveReason}` : ""}`}
              className="mb-3"
            />
          )}
          {(lifecycleRead.status === "loading" || roleRead.status === "loading") && (
            <ErpSkeleton lines={1} label="در حال بررسی وضعیت و مجوز اقدامات قرارداد" />
          )}
          {lifecycleRead.status === "error" && (
            <ErpInlineState
              kind="error"
              title="وضعیت مدیریت قرارداد دریافت نشد."
              action={{ label: "تلاش دوباره برای وضعیت قرارداد", onClick: loadLifecycle }}
            />
          )}
          {roleRead.status === "error" && (
            <ErpInlineState
              kind="error"
              title="نقش شما برای مدیریت وضعیت قرارداد دریافت نشد."
              action={{ label: "تلاش دوباره برای بررسی نقش", onClick: loadLifecycleRole }}
            />
          )}
          <div className="flex flex-wrap gap-2">
            {!contract.isInactive && (
              <ErpButton
                label={
                  !userRole || userRole === "ADMIN" || userRole === "MANAGER"
                    ? "غیرفعال‌سازی"
                    : "درخواست غیرفعال‌سازی"
                }
                tone="warning"
                variant="outline"
                disabled={!canManageLifecycle || actionLoading}
                onClick={() =>
                  setLifecycleTarget({
                    action: "DEACTIVATE",
                    mode:
                      userRole === "ADMIN" || userRole === "MANAGER"
                        ? "DIRECT"
                        : "REQUEST",
                  })
                }
              />
            )}
            {contract.isInactive && (
              <ErpButton
                label={
                  !userRole || userRole === "ADMIN"
                    ? "فعال‌سازی مجدد"
                    : "درخواست فعال‌سازی مجدد"
                }
                tone="success"
                variant="outline"
                disabled={!canManageLifecycle || actionLoading}
                onClick={() =>
                  setLifecycleTarget({
                    action: "REACTIVATE",
                    mode: userRole === "ADMIN" ? "DIRECT" : "REQUEST",
                  })
                }
              />
            )}
            {["DRAFT", "CANCELLED"].includes(contract.status) && (
              <ErpButton
                label={!userRole || userRole === "ADMIN" ? "حذف دائمی" : "درخواست حذف دائمی"}
                icon={FaTrashAlt}
                tone="danger"
                variant="outline"
                disabled={!canManageLifecycle || actionLoading}
                onClick={() =>
                  setLifecycleTarget({
                    action: "DELETE",
                    mode: userRole === "ADMIN" ? "DIRECT" : "REQUEST",
                  })
                }
              />
            )}
          </div>
          {lifecycle && (
            <div className="mt-3 space-y-2">
              {[
                ...(contract.isInactive
                  ? []
                  : lifecycle.deactivationEligibility?.blockers || []),
                ...(["DRAFT", "CANCELLED"].includes(contract.status)
                  ? lifecycle.deleteEligibility?.blockers || []
                  : []),
              ].map((blocker) => (
                <ErpInlineState
                  key={blocker.code}
                  kind="stale"
                  title={`${blocker.label}: ${Number(blocker.count).toLocaleString("fa-IR")}`}
                />
              ))}
            </div>
          )}
          {(data.lifecycleRequests || [])
            .filter((request: any) => request.status === "PENDING")
            .map((request: any) => {
              const canDecide =
                userRole === "ADMIN" ||
                (userRole === "MANAGER" && request.kind === "DEACTIVATE");
              return (
                <div
                  key={request.id}
                  className="mt-3 rounded-[var(--sds-radius-lg)] border border-[var(--sds-border-default)] p-3"
                >
                  <p className="font-semibold">
                    درخواست{" "}
                    {request.kind === "DELETE"
                      ? "حذف دائمی"
                      : request.kind === "DEACTIVATE"
                        ? "غیرفعال‌سازی"
                        : "فعال‌سازی مجدد"}
                  </p>
                  <p className="mt-1 text-sm sds-text-secondary">
                    {request.reason}
                  </p>
                  {canDecide && (
                    <div className="mt-3 flex gap-2">
                      <ErpButton
                        label="تأیید"
                        tone="success"
                        onClick={() =>
                          void decideLifecycle(request.id, "APPROVE")
                        }
                        disabled={!canManageLifecycle || actionLoading}
                      />
                      <ErpButton
                        label="رد"
                        tone="danger"
                        variant="outline"
                        onClick={() =>
                          void decideLifecycle(request.id, "REJECT")
                        }
                        disabled={!canManageLifecycle || actionLoading}
                      />
                    </div>
                  )}
                </div>
              );
            })}
        </ErpSection>
        <ErpSection
          title="خروجی چاپ قرارداد"
          description="نسخه مورد نیاز حسابداری را انتخاب کنید و سپس چاپ یا دانلود بگیرید."
        >
          <AccountingContractPrintActions value={salesPdfVariant}
            options={Object.entries(salesPdfVariantLabels).map(([value, label]) => ({ value, label }))}
            onChange={value => setSalesPdfVariant(value as SalesPdfVariant)} pending={Boolean(pdfActionLoading)}
            blockedReason={['production', 'workshop'].includes(salesPdfVariant) && !(data.financialRecords || []).some((record: any) => ['ISSUED', 'POSTED'].includes(record.status) && record.financiallyApprovedAt) ? 'این خروجی به رکورد مالی تأییدشده و معتبر نیاز دارد.' : undefined}
            onDownload={() => void openSalesContractPdf(false)} onPrint={() => void openSalesContractPdf(true)} />
          {salesPdfVariant === "custom" && <AccountingCustomPrintSettings customPrintSettings={customPrintSettings}
            setCustomPrintSettings={setCustomPrintSettings} applyCustomPreset={applyCustomPreset} />}
        </ErpSection>
      </div>

      <div className="accounting-print-view">
        <ErpTwoColumn
          main={
            <>
              {detailSection === "summary" && (
                <ErpSection title="خلاصه قرارداد">
                  <ErpSummaryGrid
                    columns={3}
                    items={[
                      { label: "مشتری", value: contract.customer.displayName },
                      {
                        label: "وضعیت قرارداد",
                        value: (
                          <StatusBadge
                            status={contract.status}
                            label={
                              contractLifecycleLabel(contract)
                            }
                          />
                        ),
                      },
                      {
                        label: "وضعیت حسابداری",
                        value: (
                          <StatusBadge
                            status={contract.accounting.sourceStatus}
                            label={
                              sourceStatusLabels[
                                contract.accounting.sourceStatus
                              ] ||
                              operationalStatusLabel(
                                contract.accounting.sourceStatus,
                              )
                            }
                          />
                        ),
                      },
                      {
                        label: "صورتحساب",
                        value:
                          invoiceStatusLabels[
                            contract.accounting.invoiceStatus
                          ] ||
                          operationalStatusLabel(
                            contract.accounting.invoiceStatus,
                          ),
                      },
                      {
                        label: "دریافتنی",
                        value:
                          receivableStatusLabels[
                            contract.accounting.receivableStatus
                          ] ||
                          operationalStatusLabel(
                            contract.accounting.receivableStatus,
                          ),
                      },
                      {
                        label: "مالیات",
                        value:
                          taxStatusLabels[contract.accounting.taxStatus] ||
                          operationalStatusLabel(contract.accounting.taxStatus),
                      },
                    ]}
                  />
                </ErpSection>
              )}

              {detailSection === "financial" && replacementWorkflow && (
                <ErpSection title="جایگزینی رکورد مالی">
                  <div className="space-y-4">
                    <ErpSummaryGrid
                      columns={3}
                      items={[
                        {
                          label: "مبلغ رکورد قبلی",
                          value: replacementWorkflow.oldAmount
                            ? money(replacementWorkflow.oldAmount)
                            : "-",
                        },
                        {
                          label: "مبلغ اصلاح‌شده",
                          value: money(replacementWorkflow.correctedAmount),
                        },
                        {
                          label: "اثر مبلغی",
                          value: replacementWorkflow.amountChanged
                            ? "دارد"
                            : "ندارد",
                        },
                      ]}
                    />

                    {replacementWorkflow.status?.startsWith("DRAFT_SOURCE") ? (
                      <div className="space-y-3">
                        <ErpInlineState
                          kind="stale"
                          title={replacementWorkflow.status === "DRAFT_SOURCE_MUST_BE_RECREATED"
                            ? "پیش‌نویس مالی قبلی را از بخش رکوردهای مالی حذف کنید؛ سپس از مبلغ اصلاح‌شده پیش‌نویس تازه بسازید."
                            : "پیش‌نویس قبلی حذف شد. از بخش اقدام سریع، پیش‌نویس تازه با مبلغ اصلاح‌شده بسازید."}
                        />
                        {replacementWorkflow.replacementRecordId && (
                          <ErpInlineState kind="success" title="پیش‌نویس تازه با مبلغ اصلاح‌شده ثبت شده است." />
                        )}
                        <ErpButton
                          label="بستن اصلاح پس از بررسی پیش‌نویس تازه"
                          icon={FaCheckCircle}
                          tone="success"
                          disabled={actionLoading || !canCloseCorrection(replacementWorkflow.correctionRequestId)}
                          onClick={() => setResolveTarget({ id: replacementWorkflow.correctionRequestId })}
                        />
                      </div>
                    ) : !replacementWorkflow.amountChanged ? (
                      <ErpButton
                        label="بستن اصلاح"
                        icon={FaCheckCircle}
                        tone="success"
                        disabled={actionLoading || !canCloseCorrection(replacementWorkflow.correctionRequestId)}
                        onClick={() => setResolveTarget({ id: replacementWorkflow.correctionRequestId })}
                      />
                    ) : (
                      <div className="space-y-3">
                        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
                          <CompactQueueItem
                            icon={FaFileInvoice}
                            title="۱. ابطال رکورد قبلی"
                            meta={
                              replacementWorkflow.sourceRecordStatus ===
                              "VOIDED"
                                ? "انجام شده"
                                : "نیازمند شاهد خارجی"
                            }
                            status={
                              <StatusBadge
                                status={replacementWorkflow.sourceRecordStatus}
                              />
                            }
                          />
                          <CompactQueueItem
                            icon={FaFileInvoice}
                            title="۲. پیش‌نویس جایگزین"
                            meta={
                              replacementWorkflow.replacementRecordId
                                ? "ایجاد شده"
                                : "در انتظار"
                            }
                            status={
                              <StatusBadge
                                status={
                                  replacementWorkflow.replacementRecordStatus ||
                                  "PENDING"
                                }
                              />
                            }
                          />
                          <CompactQueueItem
                            icon={FaCheckCircle}
                            title="۳. تایید مالی جایگزین"
                            meta={
                              replacementWorkflow.replacementFinanciallyApprovedAt
                                ? dateFa(
                                    replacementWorkflow.replacementFinanciallyApprovedAt,
                                  )
                                : "در انتظار"
                            }
                            status={
                              <StatusBadge
                                status={
                                  replacementWorkflow.replacementFinanciallyApprovedAt
                                    ? "ISSUED"
                                    : "PENDING"
                                }
                              />
                            }
                          />
                          <CompactQueueItem
                            icon={FaCheckCircle}
                            title="۴. بستن اصلاح"
                            meta={
                              replacementWorkflow.canResolve
                                ? "آماده بستن"
                                : "ناتمام"
                            }
                            status={
                              <StatusBadge
                                status={
                                  replacementWorkflow.canResolve
                                    ? "READY"
                                    : "NEEDS_CORRECTION"
                                }
                              />
                            }
                          />
                        </div>

                        {replacementWorkflow.blockingReasons?.length > 0 && (
                          <div className="rounded-lg border border-[var(--sds-warning-border)] bg-[var(--sds-warning-surface)] p-3 text-sm text-[var(--sds-warning)] dark:border-[var(--sds-warning-border)] dark:bg-[var(--sds-warning-surface)] dark:text-[var(--sds-warning)]">
                            {replacementWorkflow.blockingReasons.join("، ")}
                          </div>
                        )}

                        <div className="flex flex-wrap gap-2">
                          {canActFinancially && <ErpButton
                            label="ابطال رکورد قبلی"
                            icon={FaExclamationTriangle}
                            tone="danger"
                            disabled={
                              !replacementWorkflow.canVoidSource ||
                              actionLoading
                            }
                            onClick={() => {
                              const sourceRecord = (
                                data.financialRecords || []
                              ).find(
                                (record: any) =>
                                  record.id ===
                                  replacementWorkflow.sourceRecordId,
                              );
                              if (sourceRecord)
                                setStartVoidTarget(sourceRecord);
                            }}
                          />}
                          {canActFinancially && <ErpButton
                            label="ایجاد پیش‌نویس جایگزین"
                            icon={FaFileInvoice}
                            tone="info"
                            disabled={
                              !canActFinancially || !replacementWorkflow.canCreateReplacement ||
                              actionLoading
                            }
                            onClick={() =>
                              setReplacementTarget(replacementWorkflow)
                            }
                          />}
                          <ErpButton
                            label="بستن اصلاح"
                            icon={FaCheckCircle}
                            tone="success"
                            disabled={
                              actionLoading || !canCloseCorrection(replacementWorkflow.correctionRequestId)
                            }
                            onClick={() =>
                              setResolveTarget({
                                id: replacementWorkflow.correctionRequestId,
                              })
                            }
                          />
                        </div>

                        {canActFinancially && replacementWorkflow.canApproveReplacement &&
                          replacementRecord && (
                            <div className="rounded-lg border border-[var(--sds-border-default)] bg-[var(--sds-surface-subtle)] p-3 dark:border-[var(--sds-border-strong)] dark:bg-[var(--sds-surface-raised)]">
                              {actionError && (
                                <div className="mb-3 rounded-lg border border-[var(--sds-danger-border)] bg-[var(--sds-danger-surface)] px-3 py-2 text-sm text-[var(--sds-danger)] dark:border-[var(--sds-danger-border)] dark:bg-[var(--sds-danger-surface)] dark:text-[var(--sds-danger)]">
                                  {actionError}
                                </div>
                              )}
                              <ErpButton label="بررسی و تأیید مالی" href={financialRecordReviewHref(replacementRecord.id,
                                `/dashboard/accounting/contracts/${encodeURIComponent(params.contractId)}?section=financial`)} />
                            </div>
                          )}
                      </div>
                    )}
                  </div>
                </ErpSection>
              )}

              {detailSection === "items" && (
                <ErpSection
                  title="اقلام قرارداد"
                  description="این اطلاعات از قرارداد فروش خوانده می‌شود و در رکوردهای حسابداری به صورت Snapshot نگهداری می‌شود."
                >
                  <div className="space-y-3">
                    {(source.items || []).map((item: any) => (
                      <CompactQueueItem
                        key={item.id}
                        icon={FaFileInvoice}
                        title={item.productName}
                        meta={`مقدار: ${
                          item.quantityPresentation?.status === "RECONCILED"
                            ? `${item.quantityPresentation.quantity} متر`
                            : item.quantityPresentation?.status ===
                                "REVIEW_REQUIRED"
                              ? "نیازمند بررسی مقدار"
                              : item.quantity
                        } · قیمت واحد: ${money(item.unitPrice)}`}
                        amount={money(item.totalPrice)}
                      />
                    ))}
                    {(!source.items || source.items.length === 0) && (
                      <p className="text-sm text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">
                        قلمی برای قرارداد ثبت نشده است.
                      </p>
                    )}
                  </div>
                </ErpSection>
              )}

              {detailSection === "financial" && (
                <div id="financial-records" className="scroll-mt-24">
                  <ErpSection title="رکوردهای مالی">
                    <div className="space-y-3">
                      {(data.financialRecords || []).map((record: any) => (
                        <CompactQueueItem
                          key={record.id}
                          icon={FaFileInvoice}
                          title={
                            financialRecordKindLabels[record.kind] ||
                            "رکورد مالی"
                          }
                          meta={[
                            `ایجاد: ${dateFa(record.createdAt)}`,
                            record.systemInvoiceNumber
                              ? `شماره فاکتور سیستمی: ${record.systemInvoiceNumber}`
                              : null,
                            record.systemInvoiceDate
                              ? `تاریخ فاکتور سیستمی: ${dateFa(record.systemInvoiceDate)}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                          amount={money(record.amount, record.currency)}
                          status={<StatusBadge status={record.status} />}
                          fullWidthFooter={editingDraftId === record.id}
                          footer={
                            record.kind === "INVOICE_CANDIDATE" && (canActFinancially || canUseAccountingAction("SAVE_INVOICE_DRAFT")) ? (
                              <div className="space-y-3">
                                {record.status === "DRAFT" && (canUseAccountingAction("SAVE_INVOICE_DRAFT") || (canActFinancially && canExecuteAccountingAction("APPROVE_FINANCIAL_INVOICE"))) && (
                                  editingDraftId === record.id ? <InvoiceDraftEditor record={record}
                                    canSave={canExecuteAccountingAction("SAVE_INVOICE_DRAFT")}
                                    canApprove={canActFinancially && canExecuteAccountingAction("APPROVE_FINANCIAL_INVOICE")}
                                    busy={actionLoading}
                                    onSave={details => execute({ kind: "SAVE_INVOICE_DRAFT", invoiceId: record.id, ...details })}
                                    onApprove={details => approveInvoiceDraft(record.id, details)} onDirtyChange={onDraftDirtyChange} />
                                    : <ErpButton label="ادامه تکمیل" onClick={() => setEditingDraftId(record.id)} />
                                )}
                                {(contract.accounting.openCorrections > 0 ||
                                  contract.accounting.openBlockerFlags > 0) &&
                                !["ISSUED", "POSTED", "VOIDED"].includes(
                                  record.status,
                                ) ? (
                                  <div className="rounded-lg border border-[var(--sds-warning-border)] bg-[var(--sds-warning-surface)] p-3 text-sm text-[var(--sds-warning)] dark:border-[var(--sds-warning-border)] dark:bg-[var(--sds-warning-surface)] dark:text-[var(--sds-warning)]">
                                    ابتدا درخواست‌های اصلاح و پرچم‌های
                                    مسدودکننده باز را بررسی و ببندید؛ سپس تایید
                                    مالی انجام می‌شود.
                                  </div>
                                ) : canActFinancially ? (
                                  <ErpButton label="بررسی رکورد مالی" href={financialRecordReviewHref(record.id,
                                    `/dashboard/accounting/contracts/${encodeURIComponent(params.contractId)}?section=financial`)} />
                                ) : null}
                                {canActFinancially && record.status === "DRAFT" && (
                                  <div className="flex justify-end">
                                    <ErpButton
                                      label="حذف پیش‌نویس"
                                      icon={FaTrashAlt}
                                      tone="danger"
                                      variant="outline"
                                      disabled={actionLoading}
                                      onClick={() => setDeleteTarget(record)}
                                    />
                                  </div>
                                )}
                                {canActFinancially && ["ISSUED", "POSTED"].includes(record.status) &&
                                  !(data.voidWorkflows || []).some(
                                    (workflow: AccountingVoidWorkflowView) =>
                                      workflow.sourceRecordId === record.id &&
                                      workflow.status === "OPEN",
                                  ) && (
                                    <div className="flex justify-end">
                                      <ErpButton
                                        label="شروع ابطال"
                                        icon={FaExclamationTriangle}
                                        tone="danger"
                                        variant="outline"
                                        disabled={actionLoading}
                                        onClick={() =>
                                          setStartVoidTarget(record)
                                        }
                                      />
                                    </div>
                                  )}
                              </div>
                            ) : undefined
                          }
                        />
                      ))}
                      {(!data.financialRecords ||
                        data.financialRecords.length === 0) && (
                        <p className="text-sm text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">
                          هنوز رکورد مالی برای این قرارداد ایجاد نشده است.
                        </p>
                      )}
                    </div>
                  </ErpSection>
                </div>
              )}

              {detailSection === "financial" &&
                (data.voidWorkflows || []).length > 0 && (
                  <div id="financial-void-cases" className="scroll-mt-24">
                    <ErpSection
                      title="پرونده‌های ابطال مالی"
                      description="هر مرحله را به‌ترتیب انجام دهید؛ فقط اقدام بعدی فعال است."
                    >
                      <AccountingVoidWorkflowPanel
                        workflows={data.voidWorkflows}
                        canAct={canActFinancially}
                        busy={actionLoading}
                        onResolveTax={(workflow, taxRecordId) =>
                          setResolveTaxTarget({ workflow, taxRecordId })
                        }
                        onVoidReceivable={(workflow, receivableId) =>
                          setVoidReceivableTarget({ workflow, receivableId })
                        }
                        onVoidRecord={(workflow, recordId) =>
                          setVoidTarget({
                            ...workflow,
                            sourceRecordId: recordId,
                          })
                        }
                        onCancel={setCancelVoidTarget}
                      />
                    </ErpSection>
                  </div>
                )}

              {detailSection === "collections" && (
                <div id="collections" className="scroll-mt-6">
                  <ErpSection title="دریافتنی‌ها و دریافت‌ها">
                    {collectionFocusState === "missing" && (
                      <ErpInlineState
                        kind="stale"
                        title="رکورد پیوندشده دیگر در این پرونده در دسترس نیست؛ اطلاعات فعلی قرارداد نمایش داده می‌شود."
                      />
                    )}
                    {collectionFocusState === "focused" && (
                      <ErpInlineState
                        kind="success"
                        title="رکورد پیوندشده در وضعیت فعلی پرونده پیدا و متمرکز شد."
                      />
                    )}
                    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                      {(data.receivables || []).map((item: any) => (
                        <div
                          id={`collection-receivable-${item.id}`}
                          key={item.id}
                          className={`scroll-mt-24 rounded-[var(--sds-radius-lg)] transition ${highlightedCollectionId === `collection-receivable-${item.id}` ? "ring-2 ring-[var(--sds-focus-ring)] shadow-[var(--sds-shadow-raised)]" : ""}`}
                        >
                          <CompactQueueItem
                            icon={FaReceipt}
                            title="دریافتنی"
                            meta={`سررسید: ${dateFa(item.dueDate)} · پرداخت شده: ${money(item.paidAmount, item.currency)}`}
                            amount={money(item.remainingAmount, item.currency)}
                            status={
                              <StatusBadge
                                status={item.status}
                                label={
                                  receivableStatusLabels[item.status] ||
                                  operationalStatusLabel(item.status)
                                }
                              />
                            }
                          />
                        </div>
                      ))}
                      {(data.paymentEvents || []).map((item: any) => (
                        <div
                          id={`collection-check-${item.id}`}
                          key={item.id}
                          className={`scroll-mt-24 rounded-[var(--sds-radius-lg)] transition ${highlightedCollectionId === `collection-check-${item.id}` ? "ring-2 ring-[var(--sds-focus-ring)] shadow-[var(--sds-shadow-raised)]" : ""}`}
                        >
                          <CompactQueueItem
                            icon={FaMoneyCheckAlt}
                            title={
                              item.method === "CHECK"
                                ? `چک ${item.checkNumber || ""}`
                                : "دریافت"
                            }
                            meta={`تاریخ: ${dateFa(item.occurredAt || item.createdAt)}`}
                            amount={money(item.amount, item.currency)}
                            status={
                              <StatusBadge
                                status={item.checkStatus || item.status}
                              />
                            }
                          />
                        </div>
                      ))}
                    </div>
                  </ErpSection>
                </div>
              )}
            </>
          }
          aside={
            <>
              {detailSection === "financial" && ["CREATE_INVOICE", "CREATE_RECEIVABLE", "FLAG_CONTRACT", "CREATE_CORRECTION_REQUEST"].some(canUseAccountingAction) && (
                <ErpSection title="اقدام سریع">
                  <div className="space-y-2">
                    {canUseAccountingAction("CREATE_INVOICE") && (
                      <ErpButton
                        label="ایجاد پیش‌نویس صورتحساب"
                        icon={FaFileInvoice}
                        tone="info"
                        disabled={
                          !canExecuteAccountingAction("CREATE_INVOICE") ||
                          !canCreateRecords ||
                          actionLoading
                        }
                        title={
                          accountingActionReason("CREATE_INVOICE") ||
                          contract.accounting.eligibilityReason
                        }
                        onClick={() =>
                          execute({
                            kind: "CREATE_INVOICE",
                            contractId: contract.contractId,
                            mode: "FROM_CONTRACT_TOTAL",
                            issueDate: new Date().toISOString(),
                            idempotencyKey: `invoice-candidate:${contract.contractId}:full`,
                          })
                        }
                      />
                    )}
                    {canUseAccountingAction("CREATE_RECEIVABLE") && (
                      <ErpButton
                        label="ایجاد دریافتنی"
                        icon={FaReceipt}
                        tone="success"
                        disabled={
                          !canExecuteAccountingAction("CREATE_RECEIVABLE") ||
                          !canCreateRecords ||
                          contract.accounting.invoiceStatus !== "ISSUED" ||
                          actionLoading
                        }
                        title={
                          accountingActionReason("CREATE_RECEIVABLE") ||
                          contract.accounting.eligibilityReason ||
                          (contract.accounting.invoiceStatus !== "ISSUED"
                            ? "ابتدا صورتحساب را تایید مالی کنید"
                            : undefined)
                        }
                        onClick={() =>
                          execute({
                            kind: "CREATE_RECEIVABLE",
                            contractId: contract.contractId,
                            amount:
                              contract.accounting.remainingAmount ||
                              contract.accounting.totalContractAmount,
                            dueDate: new Date(
                              Date.now() + 30 * 24 * 60 * 60 * 1000,
                            ).toISOString(),
                            idempotencyKey: `receivable:${contract.contractId}:planned`,
                          })
                        }
                      />
                    )}
                    {canUseAccountingAction("FLAG_CONTRACT") && (
                      <ErpButton
                        label="پرچم حسابداری"
                        icon={FaFlag}
                        tone="warning"
                        disabled={
                          !canExecuteAccountingAction("FLAG_CONTRACT") ||
                          actionLoading
                        }
                        title={accountingActionReason("FLAG_CONTRACT")}
                        onClick={() => setFlagModalOpen(true)}
                      />
                    )}
                    {canUseAccountingAction("CREATE_CORRECTION_REQUEST") && (
                      <ErpButton
                        label="درخواست اصلاح"
                        icon={FaExclamationTriangle}
                        tone="danger"
                        disabled={
                          !canExecuteAccountingAction(
                            "CREATE_CORRECTION_REQUEST",
                          ) || actionLoading
                        }
                        title={accountingActionReason(
                          "CREATE_CORRECTION_REQUEST",
                        )}
                        onClick={() => setCorrectionModalOpen(true)}
                      />
                    )}
                  </div>
                </ErpSection>
              )}

              {detailSection === "compliance" && (
                <ErpSection title="مالیات و سامانه مودیان">
                  <div className="space-y-3">
                    {(data.tax || []).map((item: any) => (
                      <CompactQueueItem
                        key={item.id}
                        icon={FaBalanceScale}
                        title={
                          taxStatusLabels[item.submissionStatus] ||
                          operationalStatusLabel(item.submissionStatus)
                        }
                        meta={
                          item.missingFields?.length
                            ? `کسری: ${item.missingFields.join("، ")}`
                            : item.trackingCode || "بدون کد پیگیری"
                        }
                        amount={money(item.taxableAmount)}
                        status={<StatusBadge status={item.submissionStatus} />}
                      />
                    ))}
                    {(!data.tax || data.tax.length === 0) && (
                      <p className="text-sm text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">
                        پرونده مالیاتی هنوز ایجاد نشده است.
                      </p>
                    )}
                  </div>
                </ErpSection>
              )}

              {detailSection === "compliance" && (
                <div id="financial-evidence-review" className="scroll-mt-24">
                  <ErpSection title="درخواست‌های اصلاح و پرچم‌ها">
                    <div className="space-y-3">
                      {(data.flags || []).map((item: any) => {
                        const financialReview = reviewCaseForFlag(item);
                        return (
                          <CompactQueueItem
                            key={item.id}
                            icon={FaFlag}
                            title={item.title}
                            meta={
                              item.resolutionNote ||
                              item.cancellationReason ||
                              item.evidence?.userMessageFa ||
                              item.note
                            }
                            status={<StatusBadge status={item.status} />}
                            footer={
                              item.status === "OPEN" ? (
                                <div className="flex flex-wrap gap-2">
                                  {isFinancialEvidenceReviewCase(item) &&
                                  financialReview ? (
                                    <ErpButton
                                      label="باز کردن پرونده بررسی"
                                      href={financialEvidenceCaseHref(
                                        contract.contractId,
                                        financialReview.id,
                                      )}
                                      tone="danger"
                                      variant="outline"
                                    />
                                  ) : (
                                    <>
                                      <ErpButton
                                        label="بستن پرچم"
                                        icon={FaCheckCircle}
                                        tone="success"
                                        variant="soft"
                                        onClick={() =>
                                          setFlagCloseTarget({
                                            item,
                                            mode: "resolve",
                                          })
                                        }
                                      />
                                      <ErpButton
                                        label="لغو پرچم"
                                        icon={FaTimes}
                                        tone="danger"
                                        variant="soft"
                                        onClick={() =>
                                          setFlagCloseTarget({
                                            item,
                                            mode: "cancel",
                                          })
                                        }
                                      />
                                    </>
                                  )}
                                </div>
                              ) : undefined
                            }
                          />
                        );
                      })}
                      {(data.correctionRequests || []).map((item: any) => (
                        <CompactQueueItem
                          key={item.id}
                          icon={FaExclamationTriangle}
                          title={item.accountantNote}
                          meta={`اولویت: ${correctionPriorityLabels[item.priority] || "ثبت‌شده"}`}
                          status={<StatusBadge status={item.status} />}
                          footer={
                            [
                              "APPROVED_FOR_SALES_EDIT",
                              "SALES_EDITED",
                            ].includes(item.status) ? (
                              <div className="flex flex-wrap gap-2">
                                {item.status === "APPROVED_FOR_SALES_EDIT" && (
                                  <ErpButton
                                    label="اصلاح قرارداد"
                                    href={`/dashboard/sales/contracts/${contract.contractId}/edit`}
                                    icon={FaEdit}
                                    tone="info"
                                    variant="outline"
                                  />
                                )}
                                {item.status === "SALES_EDITED" && (
                                  <ErpButton
                                    label="بستن اصلاح"
                                    icon={FaCheckCircle}
                                    tone="success"
                                    disabled={
                                      actionLoading || !canCloseCorrection(item.id)
                                    }
                                    onClick={() => setResolveTarget(item)}
                                  />
                                )}
                              </div>
                            ) : undefined
                          }
                        />
                      ))}
                    </div>
                  </ErpSection>
                </div>
              )}
            </>
          }
        />
      </div>
      <AccountingActionModal
        open={Boolean(deleteTarget)}
        title="حذف پیش‌نویس رکورد مالی"
        description="فقط رکوردهای پیش‌نویس، تایید نشده و بدون رکورد پایین‌دستی حذف می‌شوند."
        fields={[
          {
            id: "note",
            label: "یادداشت حذف",
            type: "textarea",
            defaultValue: "Deleted draft from accounting contract detail",
          },
        ]}
        submitLabel="حذف پیش‌نویس"
        busy={actionLoading}
        error={actionError}
        onClose={() => setDeleteTarget(null)}
        onSubmit={deleteDraftRecord}
      />
      <AccountingActionModal
        open={Boolean(lifecycleTarget) && canManageLifecycle}
        title={
          lifecycleTarget?.action === "DELETE"
            ? "حذف دائمی قرارداد"
            : lifecycleTarget?.action === "DEACTIVATE"
              ? "غیرفعال‌سازی قرارداد"
              : "فعال‌سازی مجدد قرارداد"
        }
        description={
          lifecycleTarget?.action === "DELETE"
            ? "حذف دائمی برگشت‌پذیر نیست و فقط در نبود وابستگی مسدودکننده انجام می‌شود."
            : undefined
        }
        fields={[
          { id: "reason", label: "دلیل", type: "textarea", required: true },
        ]}
        submitLabel={
          lifecycleTarget?.mode === "REQUEST"
            ? "ثبت درخواست"
            : lifecycleTarget?.action === "DELETE"
              ? "حذف دائمی"
              : "ثبت اقدام"
        }
        busy={actionLoading}
        error={actionError}
        onClose={() => setLifecycleTarget(null)}
        onSubmit={submitLifecycle}
      />
      <AccountingActionModal
        open={Boolean(startVoidTarget)}
        title="شروع پرونده ابطال مالی"
        description="سامانه ابتدا دریافت‌ها و چک‌ها، سپس دریافتنی و در پایان رکورد مالی را مرحله‌به‌مرحله تعیین‌تکلیف می‌کند."
        fields={[
          {
            id: "reasonKind",
            label: "نوع دلیل",
            type: "select",
            required: true,
            defaultValue: "DUPLICATE_ISSUE",
            options: [
              { label: "صدور تکراری", value: "DUPLICATE_ISSUE" },
              { label: "اشتباه ثبت", value: "ENTRY_ERROR" },
              { label: "لغو معامله", value: "SALE_CANCELLED" },
              { label: "سایر", value: "OTHER" },
            ],
          },
          {
            id: "retainedRecordId",
            label: "فاکتور معتبر باقی‌مانده",
            type: "select",
            visibleWhen: { fieldId: "reasonKind", equals: "DUPLICATE_ISSUE" },
            requiredWhen: { fieldId: "reasonKind", equals: "DUPLICATE_ISSUE" },
            options: (data.financialRecords || [])
              .filter(
                (record: any) =>
                  record.id !== startVoidTarget?.id &&
                  ["ISSUED", "POSTED"].includes(record.status),
              )
              .map((record: any) => ({
                label: record.systemInvoiceNumber
                  ? `فاکتور ${record.systemInvoiceNumber}`
                  : record.id,
                value: record.id,
              })),
          },
          {
            id: "reason",
            label: "دلیل ابطال",
            type: "textarea",
            required: true,
          },
          {
            id: "effectiveAt",
            label: "تاریخ مؤثر",
            type: "date",
            required: true,
          },
        ]}
        submitLabel="شروع ابطال"
        destructive
        busy={actionLoading}
        error={actionError}
        onClose={() => setStartVoidTarget(null)}
        onSubmit={startAccountingVoidCase}
      />
      <AccountingActionModal
        open={Boolean(voidTarget)}
        title="تکمیل ابطال رکورد مالی"
        description="تمام مراحل قبلی انجام شده‌اند. با تأیید، رکورد مالی باطل و پرونده تکمیل می‌شود."
        fields={[]}
        submitLabel="تأیید ابطال نهایی"
        destructive
        busy={actionLoading}
        error={actionError}
        onClose={() => setVoidTarget(null)}
        onSubmit={voidAccountingRecord}
      />
      <AccountingActionModal
        open={Boolean(resolveTaxTarget)}
        title="تعیین‌تکلیف مالیات برای ابطال"
        description="وضعیت ارسال‌شده در سابقه باقی می‌ماند و تعیین‌تکلیف آن با دلیل و تاریخ مؤثر ثبت می‌شود."
        fields={[
          {
            id: "reason",
            label: "دلیل تعیین‌تکلیف مالیات",
            type: "textarea",
            required: true,
          },
          {
            id: "effectiveAt",
            label: "تاریخ مؤثر",
            type: "date",
            required: true,
          },
        ]}
        submitLabel="ثبت تعیین‌تکلیف مالیات"
        destructive
        busy={actionLoading}
        error={actionError}
        onClose={() => setResolveTaxTarget(null)}
        onSubmit={resolveTaxForVoid}
      />
      <AccountingActionModal
        open={Boolean(voidReceivableTarget)}
        title="ابطال دریافتنی"
        description="این دریافتنی اثر وصول فعالی ندارد و پس از ابطال در تاریخچه باقی می‌ماند."
        fields={[
          {
            id: "reason",
            label: "دلیل ابطال دریافتنی",
            type: "textarea",
            required: true,
          },
          {
            id: "effectiveAt",
            label: "تاریخ مؤثر",
            type: "date",
            required: true,
          },
        ]}
        submitLabel="ابطال دریافتنی"
        destructive
        busy={actionLoading}
        error={actionError}
        onClose={() => setVoidReceivableTarget(null)}
        onSubmit={voidAccountingReceivable}
      />
      <AccountingActionModal
        open={Boolean(cancelVoidTarget)}
        title="لغو پرونده ابطال"
        description="چون هنوز تغییر مالی پایین‌دستی انجام نشده است، این پرونده قابل لغو است."
        fields={[
          {
            id: "reason",
            label: "دلیل لغو پرونده",
            type: "textarea",
            required: true,
          },
        ]}
        submitLabel="لغو پرونده"
        destructive
        busy={actionLoading}
        error={actionError}
        onClose={() => setCancelVoidTarget(null)}
        onSubmit={cancelAccountingVoidCase}
      />
      <AccountingActionModal
        open={Boolean(replacementTarget)}
        title="ایجاد پیش‌نویس جایگزین"
        description="پیش‌نویس جایگزین با مبلغ اصلاح‌شده قرارداد و پیوند به اصلاح جاری ساخته می‌شود."
        fields={[{ id: "note", label: "یادداشت جایگزینی", type: "textarea" }]}
        submitLabel="ایجاد پیش‌نویس جایگزین"
        busy={actionLoading}
        error={actionError}
        onClose={() => setReplacementTarget(null)}
        onSubmit={createReplacementInvoice}
      />
      <AccountingActionModal
        open={Boolean(resolveTarget)}
        title="بستن درخواست اصلاح"
        description={resolveTarget?.accountantNote}
        fields={[
          {
            id: "resolutionNote",
            label: "یادداشت بستن درخواست",
            type: "textarea",
            required: true,
          },
        ]}
        submitLabel="بستن اصلاح"
        busy={actionLoading}
        error={actionError}
        onClose={() => setResolveTarget(null)}
        onSubmit={resolveCorrection}
      />
      <AccountingActionModal
        open={flagModalOpen}
        title="پرچم حسابداری"
        description={`${contract.contractNumber} - ${contract.customer.displayName}`}
        fields={[
          {
            id: "title",
            label: "عنوان پرچم",
            type: "text",
            required: true,
            defaultValue: "نیازمند بررسی حسابداری",
          },
          {
            id: "category",
            label: "دسته",
            type: "select",
            defaultValue: "OTHER",
            options: [
              { label: "هویت مشتری", value: "CUSTOMER_IDENTITY" },
              { label: "مبلغ و قیمت", value: "AMOUNT_PRICING" },
              { label: "برنامه پرداخت", value: "PAYMENT_PLAN" },
              { label: "برنامه تحویل", value: "DELIVERY_SCHEDULE" },
              { label: "مالیات", value: "TAX_INFO" },
              { label: "اسناد و امضا", value: "DOCUMENT_SIGNATURE" },
              { label: "سایر", value: "OTHER" },
            ],
          },
          {
            id: "severity",
            label: "شدت",
            type: "select",
            defaultValue: "MEDIUM",
            options: [
              { label: "کم", value: "LOW" },
              { label: "متوسط", value: "MEDIUM" },
              { label: "زیاد", value: "HIGH" },
              { label: "مسدودکننده", value: "BLOCKER" },
            ],
          },
          { id: "note", label: "یادداشت", type: "textarea", required: true },
        ]}
        submitLabel="ثبت پرچم"
        busy={actionLoading}
        error={actionError}
        onClose={() => setFlagModalOpen(false)}
        onSubmit={flagContract}
      />
      <AccountingActionModal
        open={Boolean(flagCloseTarget)}
        title={flagCloseTarget?.mode === "resolve" ? "بستن پرچم" : "لغو پرچم"}
        description={flagCloseTarget?.item?.title}
        fields={[
          {
            id: "note",
            label:
              flagCloseTarget?.mode === "resolve"
                ? "یادداشت نتیجه بررسی"
                : "دلیل لغو",
            type: "textarea",
            required: true,
          },
        ]}
        submitLabel={
          flagCloseTarget?.mode === "resolve" ? "بستن پرچم" : "لغو پرچم"
        }
        busy={actionLoading}
        error={actionError}
        onClose={() => setFlagCloseTarget(null)}
        onSubmit={closeFlag}
      />
      <AccountingActionModal
        open={correctionModalOpen}
        title="درخواست اصلاح"
        description={`${contract.contractNumber} - ${contract.customer.displayName}`}
        fields={accountingCorrectionFields}
        submitLabel="ثبت درخواست"
        busy={actionLoading}
        error={actionError}
        onClose={() => setCorrectionModalOpen(false)}
        onSubmit={requestCorrection}
      />
    </ErpPage>
  );
}
