"use client";
import { LoadingVisitPanel, useLoadingVisit, reviewOf } from "@/features/logistics/LoadingVisit";
import { LogisticsPage } from "@/features/logistics/LogisticsWorkspace";
import { LoadingAllocationCards } from "@/features/logistics/LoadingAllocationCards";
import ManagerPastExit from "@/features/logistics/ManagerPastExit";
import { useAuth } from "@/contexts/AuthContext";
import { loadingAllocationRequiredMessage, loadingFinalizationPrerequisite } from "@/features/logistics/loadingFinalization";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  FaBan,
  FaCheck,
  FaEdit,
  FaPlus,
  FaPrint,
  FaSync,
  FaTrash,
} from "react-icons/fa";
import {
  ErpActionMenu,
  ErpButton,
  ErpCard,
  ErpField,
  ErpInlineState,
  ErpInput,
  ErpLoading,
  ErpSection,
  ErpSegmentedControl,
  ErpSearchableSelect,
  ErpSheet,
  ErpSummaryGrid,
  ErpTextarea,
} from "@/components/erp";
import api, { dashboardAPI, logisticsAPI } from "@/lib/api";
import RoleAwareDispatchCases from "@/features/dispatch-case/RoleAwareDispatchCases";
import SalesDispatchInvoices from "@/features/accounting/SalesDispatchInvoices";
import { dispatchCaseReference } from "@/features/dispatch-case/dispatchCasePresentation";
import { loadingDriverSnapshots } from '../../loading-driver-snapshots';
import { userFacingError } from "@/features/dispatch/userFacingError";
import { normalizeDigits } from "@/lib/numberFormat";
import type { LoadingMeasurementCorrection, PartnerLoadingRead } from "@/features/logistics/partnerLoadingWizard";
import {
  StatusBadge,
  dateFa,
  loadingDriversName,
  numberFa,
  unitLabels,
} from "../../logistics-ui";

type DetailSection = "summary" | "items" | "print" | "cases";
type DetailAction = "finalize" | "delete" | "cancel" | "correct" | null;

type CancellationPreview = {
  documents: { id: string; number: string; kind: "INVOICE" | "WAYBILL" }[];
  canVoidDocuments: boolean;
};

export default function LoadingDetailPage() {
  const { user } = useAuth();
  const canManageAcrossWorkspaces = user?.role === "ADMIN" || user?.role === "MANAGER";
  const [pastExitRecorded, setPastExitRecorded] = useState(false);
  const mutationLock = useRef(false);
  const requestedActionHandled = useRef(false);
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [section, setSection] = useState<DetailSection>(() => searchParams.get("print") === "1" ? "print" : "summary");
  const [action, setAction] = useState<DetailAction>(null);
  const [loading, setLoading] = useState<any>(null);
  const { visit: review } = useLoadingVisit(loading?.visitTurnId ? loading.id : undefined, loading?.updatedAt);
  const [activeInvoiceId, setActiveInvoiceId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState("");
  const [dispatchTimelineStale, setDispatchTimelineStale] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancellationPreview, setCancellationPreview] = useState<CancellationPreview | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [previewRefresh, setPreviewRefresh] = useState(0);
  const [measurement, setMeasurement] = useState<{
    productRowId: string; expectedQuantity: string; reason: string;
  } | null>(null);
  const usesUnifiedCancellation = Boolean(loading?.canonicalAllocationRevisions?.length) ||
    (loading?.sourceKind === "PARTNER_CASE" && loading.status === "FINALIZED");
  useEffect(() => {
    setCancellationPreview(null);
    setPreviewError("");
    if (action !== "cancel" || !usesUnifiedCancellation) return;
    let current = true;
    logisticsAPI.getCancellationDocuments(params.id).then(response => {
      if (current) setCancellationPreview(response.data.data);
    }).catch(error => {
      if (current) setPreviewError(userFacingError(error, "بررسی اسناد بارگیری انجام نشد."));
    });
    return () => { current = false; };
  }, [action, params.id, previewRefresh, usesUnifiedCancellation]);
  const [correction, setCorrection] = useState({
    sourceContractItemId: "",
    loadingLineId: "",
    deltaQuantity: "",
    reason: "",
  });
  const [actionAvailability, setActionAvailability] = useState<any>({});

  const load = useCallback(async () => {
    try {
      setIsLoading(true);
      setActionError("");
      const [response, availability] = await Promise.all([
        logisticsAPI.getLoading(params.id),
        dashboardAPI.getActionAvailability("logistics"),
      ]);
      if (response.data.success) {
        const record = response.data.data;
        if (record.source?.sourceKind === "PARTNER_CASE" && record.status === "DRAFT") {
          router.replace(`/dashboard/logistics/loadings/new?draftId=${encodeURIComponent(params.id)}`);
          return;
        }
        if (record.source?.sourceKind === "PARTNER_CASE") {
          const partner: PartnerLoadingRead = record;
          setLoading({
            id: partner.loadingId, partnerName: partner.partnerName, sourceKind: partner.source.sourceKind,
            loadingNumber: partner.loadingNumber, status: partner.status,
            loadingDate: partner.detail?.loadingDate, finalizedAt: partner.detail?.finalizedAt,
            customer: { firstName: partner.source.recipient.displayName },
            project: { projectName: partner.source.recipient.destination },
            drivers: partner.detail?.drivers,
            measurementCorrections: partner.measurementCorrections,
            measurementCorrectableRows: partner.measurementCorrectableRows,
            lines: (partner.detail?.lines ?? []).map(line => ({
              ...line, productRowId: line.id, productSnapshot: { name: line.name },
              sourceContract: { contractNumber: partner.contractNumber },
            })),
          });
        } else {
          setLoading(record);
        }
      }
      setActionAvailability(availability.data.data || {});
    } catch (error: any) {
      setActionAvailability({});
      if ([401, 403, 404].includes(error?.response?.status)) setLoading(null);
      setActionError(userFacingError(error, "اطلاعات بارگیری دریافت نشد."));
    } finally {
      setIsLoading(false);
    }
  }, [params.id, router]);

  useEffect(() => {
    void load();
  }, [load]);
  const printInvoice = async () => {
    if (!activeInvoiceId) return;
    const preview = window.open("", "_blank");
    if (!preview) { setActionError("مرورگر پنجره چاپ را مسدود کرد."); return; }
    try {
      const list = await api.get(`/logistics/loadings/${encodeURIComponent(params.id)}/sales-invoices`);
      if (!list.data.data.invoices.some((invoice: { id: string; status: string }) => invoice.id === activeInvoiceId && invoice.status === "ISSUED")) {
        throw new Error("فاکتور دیگر معتبر نیست؛ اطلاعات را به‌روزرسانی کنید.");
      }
      const response = await api.get(`/logistics/loadings/${encodeURIComponent(params.id)}/sales-invoices/${encodeURIComponent(activeInvoiceId)}/pdf`, { responseType: "blob" });
      const url = URL.createObjectURL(new Blob([response.data], { type: "application/pdf" }));
      preview.location.href = url;
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) {
      preview.close();
      setActiveInvoiceId(null);
      setActionError(userFacingError(error, "فاکتور معتبر برای چاپ در دسترس نیست."));
    }
  };

  const runAction = async (command: () => Promise<any>): Promise<boolean> => {
    if (mutationLock.current) return false;
    mutationLock.current = true;
    setActionError("");
    setSaving(true);
    try {
      await command();
      await load();
      return true;
    } catch (error: any) {
      setActionError(
        userFacingError(error, "عملیات انجام نشد. دوباره تلاش کنید."),
      );
      return false;
    } finally {
      mutationLock.current = false;
      setSaving(false);
    }
  };

  const deleteDraft = async () => {
    if (mutationLock.current) return;
    mutationLock.current = true;
    setActionError("");
    setSaving(true);
    try {
      await logisticsAPI.deleteLoading(loading.id);
      router.push("/dashboard/logistics/loadings");
    } catch (error: any) {
      setActionError(userFacingError(error, "حذف پیش‌نویس انجام نشد."));
    } finally {
      mutationLock.current = false;
      setSaving(false);
    }
  };

  const finalizationPrerequisite = loadingFinalizationPrerequisite(loading);
  const canFinalize = actionAvailability.FINALIZE_LOADING?.enabled === true && finalizationPrerequisite === "CANONICAL_ALLOCATION_PRESENT";

  useEffect(() => {
    if (isLoading || !loading || requestedActionHandled.current) return;
    requestedActionHandled.current = true;
    const requested = searchParams.get('action');
    if (requested === 'finalize' && canFinalize) setAction('finalize');
    if (requested === 'delete' && loading.status === 'DRAFT' && actionAvailability.EDIT_LOADING?.enabled === true) setAction('delete');
    if (requested === 'cancel' && loading.cancellationRequest?.status !== "PENDING" && loading.status !== 'CANCELLED' && actionAvailability.CANCEL_LOADING?.enabled === true) setAction('cancel');
  }, [isLoading, loading, actionAvailability, canFinalize, searchParams]);

  if (isLoading && loading?.id !== params.id) return <ErpLoading />;
  if (!loading || loading.id !== params.id)
    return (
      <LogisticsPage
        title="بارگیری پیدا نشد"
        backHref="/dashboard/logistics/loadings"
      >
        <ErpInlineState kind="error" title={actionError || "بارگیری در دسترس نیست."} action={{ label: "تلاش دوباره", onClick: load }} />
      </LogisticsPage>
    );

  const driver = loading.driverSnapshot || {};
  const assignedDrivers = loadingDriverSnapshots(loading).map(driverSnapshot => ({ driverSnapshot }));
  const driverSummary = loadingDriversName(loading);
  const singleExit = loading.canonicalAllocationRevisions?.length === 1
    ? loading.canonicalAllocationRevisions[0].physicalExit : undefined;
  const managerialDepartures: { id: string; occurredAt: string }[] = (loading.canonicalAllocationRevisions || [])
    .flatMap((revision: { physicalExit?: { id: string; method: string; occurredAt: string } }) =>
      revision.physicalExit?.method === "MANAGER_RECORDED_PAST_EXIT" ? [revision.physicalExit] : []);
  const plateSummary = assignedDrivers.length
    ? assignedDrivers
        .map(
          (item: any) =>
            item.driverSnapshot?.vehiclePlate || item.vehiclePair?.vehiclePlate,
        )
        .filter(Boolean)
        .join("، ")
    : driver.vehiclePlate || "—";
  const vehicleTypeSummary = assignedDrivers.length
    ? assignedDrivers
        .map(
          (item: any) =>
            item.driverSnapshot?.vehicleType || item.vehiclePair?.vehicleType,
        )
        .filter(Boolean)
        .join("، ")
    : driver.vehicleType || "—";
  const phoneSummary = assignedDrivers.length
    ? assignedDrivers
        .map(
          (item: any) => item.driverSnapshot?.phone || item.vehiclePair?.phone,
        )
        .filter(Boolean)
        .join("، ")
    : driver.phone || "—";
  const canEditDraft =
    actionAvailability.EDIT_LOADING?.enabled === true &&
    loading.status === "DRAFT";
  const canCompleteCancellation = loading.status === "CANCELLED" && Boolean(loading.finalizedAt) &&
    loading.guardQueueTurns?.some((turn: { status: string }) => turn.status === "LOADING_FINALIZED");
  const cancelLabel = canCompleteCancellation ? "تکمیل لغو و آزادسازی نوبت گارد" :
    loading.status === "FINALIZED" ? "لغو بارگیری نهایی‌شده پیش از خروج" : "لغو بارگیری";
  const cancellationRequest = loading.cancellationRequest;
  const partnerLoading = loading.sourceKind === "PARTNER_CASE";
  const needsAccountingReview = cancellationPreview?.canVoidDocuments === false;
  const canCancel =
    cancellationRequest?.status !== "PENDING" &&
    actionAvailability.CANCEL_LOADING?.enabled === true &&
    (loading.status !== "CANCELLED" || canCompleteCancellation);
  const canCorrect =
    !partnerLoading && actionAvailability.CREATE_CORRECTION?.enabled === true &&
    loading.status === "FINALIZED";
  const actionMenu = [
    ...(canFinalize
      ? [
          {
            label: "نهایی‌سازی بارگیری",
            icon: FaCheck,
            tone: "success" as const,
            onClick: () => setAction("finalize"),
          },
        ]
      : []),
    ...(canCorrect
      ? [
          {
            label: "ثبت اصلاح مقدار",
            icon: FaPlus,
            tone: "warning" as const,
            onClick: () => setAction("correct"),
          },
        ]
      : []),
    ...(canCancel
      ? [
          {
            label: cancelLabel,
            icon: FaBan,
            tone: "danger" as const,
            onClick: () => {
              setCancelReason("");
              setAction("cancel");
            },
          },
        ]
      : []),
    ...(canEditDraft
      ? [
          {
            label: "حذف پیش‌نویس",
            icon: FaTrash,
            tone: "danger" as const,
            onClick: () => setAction("delete"),
          },
        ]
      : []),
  ];
  const sheetError = actionError ? (
    <div aria-live="assertive">
      <ErpInlineState kind="error" title={actionError} />
    </div>
  ) : null;

  return (
    <LogisticsPage printPreview={section === "print"}
      headerDetails={<StatusBadge status={loading.status} />}
      title={dispatchCaseReference(loading.loadingNumber)}
      description={[`${loading.customer?.firstName || ""} ${loading.customer?.lastName || ""}`.trim(), loading.project?.projectName || loading.project?.address].filter(Boolean).join(" · ")}
      backHref="/dashboard/logistics/loadings"
      actions={[
        ...(canEditDraft
          ? [
              {
                label: "ادامه ویرایش",
                icon: FaEdit,
                href: `/dashboard/logistics/loadings/new?draftId=${loading.id}`,
                tone: "primary" as const,
              },
            ]
          : []),
        ...(activeInvoiceId ? [{
          label: "چاپ فاکتور فروش",
          icon: FaPrint,
          onClick: () => void printInvoice(),
          tone: "neutral" as const,
        }] : []),
        { label: "به‌روزرسانی", icon: FaSync, onClick: load, tone: "neutral" },
      ]}
    >
      {section !== "print" && <LoadingVisitPanel id={params.id} readOnly={!actionAvailability.EDIT_LOADING?.enabled} />}
      {section !== "print" && finalizationPrerequisite === "CANONICAL_ALLOCATION_REQUIRED" && (
        <ErpInlineState kind="stale" title={loadingAllocationRequiredMessage} />
      )}
      {cancellationRequest?.status === "PENDING" && (
        <ErpInlineState kind="stale" title="درخواست لغو در انتظار تصمیم حسابداری است." />
      )}
      {cancellationRequest?.status === "REJECTED" && loading.status !== "CANCELLED" && (
        <ErpInlineState kind="stale" title={`حسابداری درخواست لغو را رد کرد. دلیل رد: ${cancellationRequest.reason || "ثبت نشده"}`} />
      )}
      {actionError && (
        <ErpInlineState
          kind="error"
          title={actionError}
          action={{ label: "تلاش مجدد", onClick: load }}
        />
      )}
      <ErpSegmentedControl appearance="toolbar"
        value={section}
        onChange={setSection}
        options={[
          { value: "summary", label: "خلاصه" },
          { value: "items", label: "اقلام بارگیری" },
          { value: "print", label: "برگه چاپی" },
          { value: "cases", label: "تاریخچهٔ عملیات" },
        ]}
      />

      {section === "summary" && (
        <ErpSection title="وضعیت بارگیری">
          <div className="mb-4 flex flex-wrap justify-end gap-2">
            {!singleExit && user && canManageAcrossWorkspaces && ["FINALIZED", "CANCELLED"].includes(loading.status) && (
              <ManagerPastExit key={`${user.id}:${loading.id}`} actorId={user.id} loadingId={loading.id} finalized={loading.status === "FINALIZED"}
                onRecorded={() => { setPastExitRecorded(true); void load(); }} />
            )}
            {!singleExit && canManageAcrossWorkspaces && loading.status === "FINALIZED" && <ErpButton label="تأیید راننده و مجوز خروج"
              variant="ghost" href={`/dashboard/accounting/dispatch?loading=${encodeURIComponent(loading.loadingNumber)}`} />}
            {actionMenu.length > 0 && <ErpActionMenu portal label="عملیات بارگیری" actions={actionMenu} />}
          </div>
          {pastExitRecorded && <ErpInlineState kind="success" title="خروج ثبت شد." />}
          {singleExit && !managerialDepartures.length && <ErpInlineState kind="success"
            title={`خروج خودرو در ${dateFa(singleExit.occurredAt)} ثبت شد.`} />}
          {managerialDepartures.map(exit => <ErpInlineState key={exit.id} kind="success"
            title={`خروج انجام‌شده در ${dateFa(exit.occurredAt)} ثبت شده است.`} />)}
          <ErpSummaryGrid
            columns={3}
            items={[
              ...(loading.sourceKind === "PARTNER_CASE" ? [
                { label: "همکار", value: loading.partnerName || "نام ثبت نشده" },
                { label: "مشتری نهایی", value: loading.customer.firstName },
              ] : []),
              { label: "تاریخ بارگیری", value: dateFa(loading.loadingDate) },
              { label: "راننده", value: driverSummary },
              { label: "پلاک", value: plateSummary },
              { label: "نوع خودرو", value: vehicleTypeSummary },
              { label: "شماره تماس", value: phoneSummary },
            ]}
          />
          {loading.status === "DRAFT" && (
            <ErpInlineState
              className="mt-4"
              kind="stale"
              title="این بارگیری هنوز پیش‌نویس است و مانده قرارداد را کاهش نمی‌دهد."
            />
          )}
          {!singleExit && (loading.status === "FINALIZED" || canCompleteCancellation) && (
            <ErpInlineState
              className="mt-4"
              kind="success"
              title="بارگیری نهایی شده است؛ ارسال فیزیکی فقط پس از ثبت خروج توسط گارد انجام می‌شود."
            />
          )}
        </ErpSection>
      )}

      {section === "items" && <LoadingAllocationCards loading={loading} />}
      {section === "items" && (
        <ErpSection title="اقلام بارگیری">
          <div className="space-y-3">
            {loading.lines.map((line: any) => {
              const correction = (loading.measurementCorrections as LoadingMeasurementCorrection[] | undefined)
                ?.find(item => item.productRowId === line.productRowId && item.quantity === String(line.quantity));
              const canCorrectMeasurement = !correction && line.unit === "squareMeter" &&
                actionAvailability.CREATE_CORRECTION?.enabled === true &&
                loading.measurementCorrectableRows?.includes(line.productRowId);
              return (
                <ErpCard key={line.id} className="p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <p className="font-semibold sds-text-primary">
                        {line.productSnapshot?.name ||
                          line.product?.namePersian ||
                          line.product?.name}
                      </p>
                      <p className="mt-1 text-xs sds-text-secondary">
                        قرارداد {line.sourceContract?.contractNumber}
                      </p>
                    </div>
                    <p className="rounded-lg bg-[var(--sds-accent)]/10 px-3 py-2 text-sm font-semibold sds-text-accent">
                      {numberFa(line.quantity)}{" "}
                      {unitLabels[correction?.unit ?? line.unit] || "واحد ثبت‌شده"}
                    </p>
                  </div>
                  {(line.khatRas || line.pieceCount) && (
                    <p className="mt-3 text-sm sds-text-secondary">
                      خط راس {numberFa(line.khatRas)} × تعداد{" "}
                      {numberFa(line.pieceCount)} + اضافه {numberFa(line.plus)} -
                      کسر {numberFa(line.minus)}
                    </p>
                  )}
                  {correction && (
                    <p className="mt-3 text-sm sds-text-secondary">دلیل اصلاح واحد · {correction.reason}</p>
                  )}
                  {canCorrectMeasurement && (
                    <ErpButton
                      className="mt-3"
                      label="اصلاح مدیریتی واحد"
                      icon={FaEdit}
                      variant="soft"
                      onClick={() => {
                        setActionError("");
                        setMeasurement({ productRowId: line.productRowId, expectedQuantity: String(line.quantity), reason: "" });
                      }}
                    />
                  )}
                  {line.corrections?.length > 0 && (
                    <ErpInlineState
                      className="mt-3"
                      kind="stale"
                      title={`اصلاحات: ${line.corrections.map((item: any) => `${numberFa(item.deltaQuantity)} ${unitLabels[item.unit] || "واحد ثبت‌شده"}`).join("، ")}`}
                    />
                  )}
                </ErpCard>
              );
            })}
          </div>
        </ErpSection>
      )}

      <ErpSheet
        open={measurement !== null}
        onClose={() => { if (!saving) setMeasurement(null); }}
        title="اصلاح مدیریتی واحد"
        appearance="form" presentation="modal"
        pending={saving}
        footer={measurement && (
          <div className="flex justify-end gap-2">
            <ErpButton label="انصراف" variant="ghost" disabled={saving} onClick={() => setMeasurement(null)} />
            <ErpButton
              label="ثبت اصلاح واحد"
              disabled={saving || measurement.reason.trim().length < 3}
              onClick={async () => {
                if (await runAction(() => logisticsAPI.correctMeasurement(loading.id, measurement))) setMeasurement(null);
              }}
            />
          </div>
        )}
      >
        {measurement && (
          <div className="space-y-4">
            {sheetError}
            <ErpSummaryGrid items={[
              { label: "اندازه در سابقه خروج", value: `${numberFa(measurement.expectedQuantity)} متر مربع` },
              { label: "اندازه اصلاح‌شده بارگیری", value: `${numberFa(measurement.expectedQuantity)} متر طول` },
            ]} />
            <ErpField label="دلیل اصلاح" required>
              <ErpTextarea
                value={measurement.reason}
                maxLength={2000}
                disabled={saving}
                onChange={event => setMeasurement({ ...measurement, reason: event.target.value })}
              />
            </ErpField>
          </div>
        )}
      </ErpSheet>

      {section === "print" && (
        <ErpSection
          title="برگه چاپی بارگیری"
          description="خلاصه اطلاعات بارگیری؛ فاکتور فروش صادرشده سند چاپی این صفحه است."
        >
          <div className="rounded-lg border border-[var(--sds-border-default)] bg-[var(--sds-surface-raised)] p-5 text-sm leading-7 sds-text-primary">
            <div className="mb-4 flex items-start justify-between gap-4 border-b pb-3">
              <div>
                <h2 className="text-lg font-bold">برگه بارگیری سبلان</h2>
                <p>{dispatchCaseReference(loading.loadingNumber)}</p>
              </div>
              <p>{dateFa(loading.finalizedAt || loading.loadingDate)}</p>
            </div>
            <p>
              مشتری / پروژه:{" "}
              {loading.customer?.companyName ||
                `${loading.customer?.firstName || ""} ${loading.customer?.lastName || ""}`}{" "}
              · {loading.project?.projectName || loading.project?.address}
            </p>
            <p>
              راننده: {driverSummary} · پلاک: {plateSummary} · خودرو:{" "}
              {vehicleTypeSummary}
            </p>
            <div className="mt-4 space-y-2">
              {loading.lines.map((line: any, index: number) => (
                <div
                  key={line.id}
                  className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-3 border-b border-[var(--sds-border-default)] py-2"
                >
                  <span>{(index + 1).toLocaleString("fa-IR")}</span>
                  <span>
                    {line.productSnapshot?.name ||
                      line.product?.namePersian ||
                      line.product?.name}{" "}
                    · قرارداد {line.sourceContract?.contractNumber}
                  </span>
                  <span>
                    {numberFa(line.quantity)}{" "}
                    {unitLabels[line.unit] || "واحد ثبت‌شده"}
                  </span>
                </div>
              ))}
            </div>
            <div className="mt-8 grid grid-cols-2 gap-8 text-center md:grid-cols-4">
              <span>انبار</span>
              <span>راننده</span>
              <span>نگهبانی</span>
              <span>نماینده پروژه</span>
            </div>
          </div>
        </ErpSection>
      )}

      {loading.status !== 'DRAFT' && <div hidden={section === 'print'}><SalesDispatchInvoices workspace="logistics" loadingId={loading.id} refreshKey={loading} onActiveInvoiceChange={setActiveInvoiceId}/></div>}
      <div hidden={section !== "cases"}>
        <RoleAwareDispatchCases
          workspace="logistics"
          loadingId={params.id}
          onStaleChange={setDispatchTimelineStale}
        />
      </div>

      <ErpSheet
        open={action === "finalize" && canFinalize}
        onClose={() => {
          if (!saving) setAction(null);
        }}
        title="نهایی‌سازی بارگیری"
        appearance="form" presentation="modal"
        pending={saving}
        footer={
          <div className="flex justify-end gap-2">
            <ErpButton
              label="انصراف"
              variant="ghost"
              disabled={saving}
              onClick={() => setAction(null)}
            />
            <ErpButton
              label="ثبت نهایی بارگیری"
              icon={FaCheck}
              tone="success"
              disabled={dispatchTimelineStale || saving || !canFinalize}
              onClick={async () => {
                if (
                  await runAction(() =>
                    logisticsAPI.finalizeLoading(loading.id, undefined, reviewOf(review)),
                  )
                )
                  setAction(null);
              }}
            />
          </div>
        }
      >
        {sheetError}
        <ErpInlineState
          kind="stale"
          title={review ? "پیش‌نویس‌های این مراجعه با هم نهایی می‌شوند — " + review.rows.filter(r => r.status === "DRAFT").map(r => r.loadingNumber).join("، ") :
            "پس از نهایی‌سازی، اقلام و راننده این سند قابل ویرایش مستقیم نیستند. این اقدام هنوز به معنی خروج فیزیکی بار نیست."}
        />
      </ErpSheet>
      <ErpSheet
        open={action === "delete"}
        onClose={() => {
          if (!saving) setAction(null);
        }}
        title="حذف پیش‌نویس"
        appearance="form" presentation="modal"
        pending={saving}
        footer={
          <div className="flex justify-end gap-2">
            <ErpButton
              label="انصراف"
              variant="ghost"
              disabled={saving}
              onClick={() => setAction(null)}
            />
            <ErpButton
              label="حذف پیش‌نویس"
              icon={FaTrash}
              tone="danger"
              disabled={saving || !canEditDraft}
              onClick={() => void deleteDraft()}
            />
          </div>
        }
      >
        {sheetError}
        <p className="text-sm leading-7 sds-text-muted">
          این پیش‌نویس هنوز اثری بر مانده بارگیری ندارد و پس از حذف قابل بازیابی
          نیست.
        </p>
      </ErpSheet>
      <ErpSheet
        open={action === "cancel"}
        onClose={() => {
          if (!saving) {
            setAction(null);
            setCancelReason("");
          }
        }}
        title={cancelLabel}
        appearance="form" presentation="modal"
        pending={saving}
        footer={
          <div className="flex justify-end gap-2">
            <ErpButton
              label="انصراف"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setAction(null);
                setCancelReason("");
              }}
            />
            <ErpButton
              label={needsAccountingReview ? "ارسال درخواست به حسابداری" : cancellationPreview?.documents.length ? "ابطال اسناد و تأیید لغو" : "تأیید لغو"}
              icon={FaBan}
              tone="danger"
              disabled={dispatchTimelineStale || saving ||
                ((!canManageAcrossWorkspaces || needsAccountingReview) && !cancelReason.trim()) ||
                (usesUnifiedCancellation && (!cancellationPreview ||
                  (cancellationPreview.documents.length > 0 && (!canManageAcrossWorkspaces || needsAccountingReview) && cancelReason.trim().length < 3)))}
              onClick={async () => {
                if (
                  await runAction(() => needsAccountingReview
                    ? logisticsAPI.requestLoadingCancellation(loading.id, cancelReason.trim())
                    : logisticsAPI.cancelLoading(loading.id, cancelReason.trim(), cancellationPreview?.documents.map(doc => doc.id)),
                  )
                ) {
                  setAction(null);
                  setCancelReason("");
                }
              }}
            />
          </div>
        }
      >
        <div className="space-y-4">
          {sheetError}
          {usesUnifiedCancellation && (
            previewError ? <ErpInlineState kind="error" title={previewError}
              action={{ label: "تلاش مجدد", onClick: () => setPreviewRefresh(value => value + 1) }} />
            : !cancellationPreview ? <ErpLoading />
            : <>
                {cancellationPreview.documents.length > 0 && <ul className="space-y-1 text-sm">
                  {cancellationPreview.documents.map(doc => <li key={doc.id}>
                    {doc.kind === "INVOICE" ? "فاکتور فروش" : "بارنامه"} شمارهٔ {doc.number.replace(/\d/g, digit => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)])}
                  </li>)}
                </ul>}
                {cancellationPreview.canVoidDocuments
                  ? <p className="text-sm sds-text-secondary">{cancellationPreview.documents.length ? "اسناد بالا ابطال می‌شوند. " : ""}بار آزاد می‌شود و پذیرش راننده باز می‌ماند و راننده و خودروی واجد شرایط برای بارگیری بعدی آماده می‌شوند.</p>
                  : <div className="space-y-2">
                      <ErpInlineState kind="stale" title="برای این بارگیری سند فعال صادر شده است. ابطال فاکتور و بارنامه به دسترسی ویرایش حسابداری و مجوز مدیریت اسناد ارسال نیاز دارد. حساب کاربری شما مجوز لازم برای ابطال این اسناد را ندارد." />
                      <p className="text-sm sds-text-secondary">دلیل لغو را بنویسید و درخواست را ارسال کنید. حسابداری آن را در وظایف بین‌واحدی بررسی می‌کند. با تأیید حسابداری، اسناد ابطال می‌شوند و بار آزاد می‌شود. پذیرش راننده و خودرو در گارد باز می‌ماند.</p>
                    </div>}
              </>
          )}
          <ErpField label={canManageAcrossWorkspaces && !needsAccountingReview ? "توضیح لغو (اختیاری)" : "دلیل لغو"}
            required={!canManageAcrossWorkspaces || needsAccountingReview}>
            <ErpTextarea
              value={cancelReason}
              onChange={(event) => setCancelReason(event.target.value)}
              rows={4}
              maxLength={2000}
            />
          </ErpField>
        </div>
      </ErpSheet>
      <ErpSheet
        open={action === "correct"}
        onClose={() => {
          if (!saving) setAction(null);
        }}
        title="اصلاح مقدار بارگیری"
        appearance="form" presentation="modal"
        pending={saving}
        footer={
          <div className="flex justify-end gap-2">
            <ErpButton
              label="انصراف"
              variant="ghost"
              disabled={saving}
              onClick={() => setAction(null)}
            />
            <ErpButton
              label="ثبت اصلاح"
              icon={FaPlus}
              disabled={
                dispatchTimelineStale ||
                saving ||
                !correction.sourceContractItemId ||
                !correction.deltaQuantity ||
                !correction.reason.trim()
              }
              onClick={async () => {
                if (
                  await runAction(() =>
                    logisticsAPI.createCorrection(loading.id, correction),
                  )
                ) {
                  setAction(null);
                  setCorrection({
                    sourceContractItemId: "",
                    loadingLineId: "",
                    deltaQuantity: "",
                    reason: "",
                  });
                }
              }}
            />
          </div>
        }
      >
        <div className="space-y-4">
          {sheetError}
          <ErpField label="قلم بارگیری" required>
            <ErpSearchableSelect aria-label="قلم بارگیری" placeholder="انتخاب کنید"
              value={correction.sourceContractItemId}
              onChange={(event) => {
                const line = loading.lines.find(
                  (item: any) =>
                    item.sourceContractItemId === event.target.value,
                );
                setCorrection((current) => ({
                  ...current,
                  sourceContractItemId: event.target.value,
                  loadingLineId: line?.id || "",
                }));
              }}
            >
              <option value="">انتخاب کنید</option>
              {loading.lines.map((line: any) => (
                <option key={line.id} value={line.sourceContractItemId}>
                  {line.productSnapshot?.name || line.product?.namePersian} ·
                  قرارداد {line.sourceContract?.contractNumber}
                </option>
              ))}
            </ErpSearchableSelect>
          </ErpField>
          <ErpField label="مقدار تغییر" required>
            <ErpInput
              value={correction.deltaQuantity}
              onChange={(event) =>
                setCorrection((current) => ({
                  ...current,
                  deltaQuantity: normalizeDigits(event.target.value),
                }))
              }
              placeholder="برای کاهش از علامت منفی استفاده کنید"
            />
          </ErpField>
          <ErpField label="دلیل اصلاح" required>
            <ErpTextarea
              value={correction.reason}
              onChange={(event) =>
                setCorrection((current) => ({
                  ...current,
                  reason: event.target.value,
                }))
              }
              rows={4}
            />
          </ErpField>
        </div>
      </ErpSheet>
    </LogisticsPage>
  );
}
