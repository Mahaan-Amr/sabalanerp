"use client";
import {
  ErpListContent,
  ErpFilters,
  ErpCheckbox,
  ErpCheckboxControl,
  ErpField,
  ErpSheet,
  ErpTextarea,
} from "@/components/erp";
import { LogisticsPage } from "@/features/logistics/LogisticsWorkspace";
import { loadingAllocationRequiredMessage, loadingFinalizationPrerequisite } from "@/features/logistics/loadingFinalization";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  FaBan,
  FaCheck,
  FaPlus,
  FaSync,
  FaTrash,
  FaTruck,
} from "react-icons/fa";
import {
  ErpBadge,
  ErpButton,
  ErpCard,
  ErpEmptyState,
  ErpInlineState,
  ErpPagination,

} from "@/components/erp";
import { useVisitGroups } from "@/features/logistics/useVisitGroups";
import { dashboardAPI, logisticsAPI } from "@/lib/api";
import { LoadingDriverPlates, StatusBadge, dateFa, statusLabels } from "../logistics-ui";
import { dispatchCaseReference } from "@/features/dispatch-case/dispatchCasePresentation";
import { userFacingError } from "@/features/dispatch/userFacingError";

const emptyPagination = {
  page: 1, totalPages: 1, pageSize: 40, total: 0,
  counts: { ALL: 0, DRAFT: 0, FINALIZED: 0, CANCELLED: 0 },
};

const loadingHref = (row: { id: string; sourceKind?: string; status?: string }, edit = false) =>
  edit || (row.sourceKind === "PARTNER_CASE" && row.status === "DRAFT")
    ? `/dashboard/logistics/loadings/new?draftId=${encodeURIComponent(row.id)}`
    : `/dashboard/logistics/loadings/${encodeURIComponent(row.id)}`;

const actionLabel = (action: "finalize" | "delete" | "cancel" | "print") =>
  ({
    finalize: "نهایی‌سازی",
    delete: "حذف",
    cancel: "لغو",
    print: "چاپ",
  })[action];

export default function LogisticsLoadingsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [rows, setRows] = useState<any[]>([]);
  const requestedStatus = searchParams.get("status") || "ALL";
  const [status, setStatus] = useState(Object.keys(statusLabels).includes(requestedStatus) ? requestedStatus : "ALL");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState(emptyPagination);
  const [refresh, setRefresh] = useState(0);
  const load = () => setRefresh(value => value + 1);
  useEffect(() => {
    setStatus(Object.keys(statusLabels).includes(requestedStatus) ? requestedStatus : "ALL");
    setPage(1);
  }, [requestedStatus]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [acting, setActing] = useState(false);
  const [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [actionRequest, setActionRequest] = useState<null | {
    action: "finalize" | "delete" | "cancel";
    targets: any[];
  }>(null);
  const [actionReason, setActionReason] = useState("");
  const [actionAvailability, setActionAvailability] = useState<any>({});
  const mutationLock = useRef(false);
  const may = (action: string) => actionAvailability[action]?.enabled === true;
  const canFinalize = (row: any) => may("FINALIZE_LOADING") && loadingFinalizationPrerequisite(row) === "CANONICAL_ALLOCATION_PRESENT";
  const needsAllocation = (row: any) => loadingFinalizationPrerequisite(row) === "CANONICAL_ALLOCATION_REQUIRED";
  const canDelete = (row: any) => may("EDIT_LOADING") && row.status === "DRAFT";
  const canCancel = (row: any) =>
    may("CANCEL_LOADING") && row.status !== "CANCELLED";
  const canEdit = (row: any) => may("EDIT_LOADING") && row.status === "DRAFT";

  const lastSearch = useRef("");
  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    setIsLoading(true);
    setLoadError("");
    setSelectedIds([]);
    const timer = window.setTimeout(async () => {
      lastSearch.current = search;
      try {
        const [response, availability] = await Promise.all([
          logisticsAPI.getLoadings({ page, search: search.trim() || undefined,
            status: status === "ALL" ? undefined : status }, controller.signal),
          dashboardAPI.getActionAvailability("logistics"),
        ]);
        if (!current) return;
        if (!response.data.success) throw new Error("دریافت بارگیری‌ها ناموفق بود.");
        setRows(response.data.data);
        setPagination(response.data.pagination);
        if (response.data.pagination.page !== page) setPage(response.data.pagination.page);
        setActionAvailability(availability.data.data || {});
      } catch (err) {
        if (!current) return;
        setRows([]);
        setPagination(emptyPagination);
        setActionAvailability({});
        setLoadError(userFacingError(err, "دریافت بارگیری‌ها ناموفق بود."));
      } finally {
        if (current) setIsLoading(false);
      }
    }, search !== lastSearch.current && search.trim() ? 300 : 0);
    return () => {
      current = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [page, search, status, refresh]);

  const selectedRows = useMemo(
    () => rows.filter((row) => selectedIds.includes(row.id)),
    [rows, selectedIds],
  );
  const selectedWithoutAllocation = selectedRows.filter(needsAllocation).length;
  const allVisibleSelected = rows.length > 0 && selectedRows.length === rows.length;

  const groups = useVisitGroups<any>(rows, row => row.visitTurnId, () => true,
    row => row.status === "FINALIZED", !!search.trim());
  const toggleSelected = (row: any) => {
    const ids = groups.selection(row).map(item => item.id);
    setSelectedIds(current => ids.every(id => current.includes(id))
      ? current.filter(id => !ids.includes(id)) : Array.from(new Set([...current, ...ids])));
  };

  const toggleVisible = () => setSelectedIds(allVisibleSelected ? [] : rows.map(row => row.id));

  const finalizeScope = (targets: any[]) => {
    const turns = new Set(targets.map(r => r.visitTurnId).filter(Boolean));
    return rows.filter(r => targets.includes(r) || (turns.has(r.visitTurnId) && r.status === "DRAFT"));
  };
  const runSingle = async (
    row: any,
    action: "finalize" | "delete" | "cancel" | "print",
  ) => {
    setMessage("");
    setError("");

    if (action === "finalize" && !canFinalize(row)) return;

    if (action === "cancel" && row.status === "FINALIZED") {
      router.push(`/dashboard/logistics/loadings/${row.id}?action=cancel`);
      return;
    }

    if (action === "print") {
      window.open(
        `/dashboard/logistics/loadings/${row.id}?print=1`,
        "_blank",
        "noopener,noreferrer",
      );
      return;
    }

    setActionReason("");
    setActionRequest({ action, targets: action === "finalize" ? finalizeScope([row]) : [row] });
  };

  const requestedRowId = searchParams.get("loadingId");
  const requestedAction = searchParams.get("action");
  const handledRequest = useRef<string | null>(null);
  useEffect(() => {
    if (!requestedRowId || isLoading || !["cancel", "delete"].includes(requestedAction ?? "")) return;
    const row = rows.find(item => item.id === requestedRowId && item.status === "DRAFT");
    const key = requestedRowId + "/" + requestedAction;
    if (!row || handledRequest.current === key) return;
    if (requestedAction === "delete" && actionAvailability.EDIT_LOADING?.enabled ||
        requestedAction === "cancel" && actionAvailability.CANCEL_LOADING?.enabled) {
      handledRequest.current = key;
      setActionReason("");
      setActionRequest({ action: requestedAction, targets: [row] });
    }
  }, [requestedRowId, requestedAction, rows, isLoading, actionAvailability]);

  const eligibleRows = (action: "finalize" | "delete" | "cancel" | "print") => {
    if (action === "finalize") return selectedRows.filter(canFinalize);
    if (action === "delete") return selectedRows.filter(canDelete);
    if (action === "cancel") return selectedRows.filter(row => row.status === "DRAFT" && canCancel(row));
    return selectedRows;
  };

  const runBulk = async (
    action: "finalize" | "delete" | "cancel" | "print",
  ) => {
    const targets = eligibleRows(action);
    if (!targets.length) return;

    setMessage("");
    setError("");

    if (action === "print") {
      targets.forEach((row) =>
        window.open(
          `/dashboard/logistics/loadings/${row.id}?print=1`,
          "_blank",
          "noopener,noreferrer",
        ),
      );
      return;
    }

    setActionReason("");
    setActionRequest({ action, targets: action === "finalize" ? finalizeScope(targets) : targets });
  };

  const confirmRequestedAction = async () => {
    if (
      !actionRequest ||
      mutationLock.current ||
      acting ||
      (actionRequest.action === "cancel" && !actionReason.trim())
    )
      return;
    const { action, targets } = actionRequest;
    const failures: string[] = [];
    try {
      mutationLock.current = true;
      setActing(true);
      const submitted = new Set<string>();
      for (const row of targets) {
        if (action === "finalize" && row.visitTurnId) {
          if (submitted.has(row.visitTurnId)) continue;
          submitted.add(row.visitTurnId);
        }
        try {
          if (action === "finalize") await logisticsAPI.finalizeLoading(row.id, undefined, row.visitTurnId ? {
            version: row.visitVersion, drafts: Object.fromEntries(targets.filter(item => item.visitTurnId === row.visitTurnId)
              .map(item => [item.id,item.updatedAt])),
          } : undefined);
          if (action === "delete") await logisticsAPI.deleteLoading(row.id);
          if (action === "cancel")
            await logisticsAPI.cancelLoading(row.id, actionReason.trim());
        } catch (err: any) {
          failures.push(
            `${dispatchCaseReference(row.loadingNumber)}: ${userFacingError(err, "انجام نشد")}`,
          );
        }
      }
      setActionRequest(null);
      setActionReason("");
      setSelectedIds([]);
      load();
      if (failures.length) {
        setError(`برخی عملیات‌ها ناموفق بود: ${failures.join(" | ")}`);
      } else {
        setMessage(
          targets.length === 1
            ? `${actionLabel(action)} ${dispatchCaseReference(targets[0].loadingNumber)} انجام شد.`
            : `${actionLabel(action)} گروهی برای ${targets.length.toLocaleString("fa-IR")} بارگیری انجام شد.`,
        );
      }
    } catch (reason) {
      setActionAvailability({});
      setError(userFacingError(reason, "نتیجهٔ ثبت را با به‌روزرسانی فهرست بررسی کنید."));
    } finally {
      mutationLock.current = false;
      setActing(false);
    }
  };


  return (
    <LogisticsPage
      backHref="/dashboard/logistics"
      title="بارگیری‌ها"
      actions={[
        ...(may("CREATE_LOADING") ? [{
          label: "بارگیری جدید",
          variant: "solid" as const,
          href: "/dashboard/logistics/loadings/new",
          icon: FaPlus,
        }] : []),
        {
          label: "به‌روزرسانی",
          onClick: () => {
            void load();
          },
          icon: FaSync,
          tone: "neutral",
        },
      ]}
    >
      {message && <ErpInlineState kind="success" title={message} />}
      {loadError && <ErpInlineState kind="error" title={loadError} action={{ label: "به‌روزرسانی فهرست", onClick: load }} />}
      {error && <ErpInlineState kind="error" title={error} action={{ label: "به‌روزرسانی فهرست", onClick: load }} />}

      <ErpFilters layout="compact" showLabels filters={[
        { id: 'search', type: 'search', label: 'جستجوی بارگیری', value: search, onChange: value => { setSearch(value); setPage(1); },
          placeholder: 'شماره بارگیری، مشتری، پروژه، راننده، پلاک یا وضعیت' },
        { id: 'status', type: 'select', label: 'وضعیت بارگیری', value: status, onChange: value => { setStatus(value); setPage(1); },
          options: Object.entries(pagination.counts).map(([value, count]) => ({ value, count, label: statusLabels[value] || 'همه' })) },
      ]} />

      {selectedRows.length > 0 && (
        <ErpCard className="p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
                عملیات گروهی
              </p>
              <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">
                {selectedRows.length
                  ? `${selectedRows.length.toLocaleString("fa-IR")} سند انتخاب شده`
                  : "برای فعال‌شدن عملیات گروهی چند سند را انتخاب کنید."}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <ErpButton
                label={allVisibleSelected ? "لغو انتخاب صفحه" : "انتخاب صفحه"}
                onClick={toggleVisible}
                tone="neutral"
                variant="soft"
                disabled={!rows.length || acting}
              />
              <ErpButton
                label="انتخاب پیش‌نویس‌های این صفحه"
                onClick={() => setSelectedIds(rows.filter(row => row.status === "DRAFT").map(row => row.id))}
                tone="warning"
                variant="soft"
                disabled={acting}
              />
              <ErpButton
                label="پاک‌کردن انتخاب"
                onClick={() => setSelectedIds([])}
                tone="neutral"
                variant="ghost"
                disabled={!selectedRows.length || acting}
              />
              <ErpButton
                label="نهایی‌سازی گروهی"
                icon={FaCheck}
                onClick={() => {
                  void runBulk("finalize");
                }}
                tone="success"
                disabled={!selectedRows.some(canFinalize) || acting}
              />
              <ErpButton
                label="لغو گروهی"
                icon={FaBan}
                onClick={() => {
                  void runBulk("cancel");
                }}
                tone="danger"
                disabled={!selectedRows.some(canCancel) || acting}
              />
              <ErpButton
                label="حذف پیش‌نویس‌ها"
                icon={FaTrash}
                onClick={() => {
                  void runBulk("delete");
                }}
                tone="danger"
                variant="outline"
                disabled={!selectedRows.some(canDelete) || acting}
              />
            </div>
          </div>
          {selectedWithoutAllocation > 0 && (
            <p className="mt-2 text-sm sds-text-secondary">
              نهایی‌سازی گروهی شامل {selectedWithoutAllocation.toLocaleString("fa-IR")} پیش‌نویس بدون تخصیص بار به راننده نمی‌شود.
            </p>
          )}
        </ErpCard>
      )}

      <ErpListContent isLoading={isLoading} density="compact" rows={groups.visible} rowKey={row => row.id}
        columns={[
          { id: 'selection', mobilePlacement: 'header',
            header: <ErpCheckbox label="انتخاب همه بارگیری‌های نمایش‌داده‌شده" checked={allVisibleSelected} onChange={toggleVisible} />,
            cell: row => <label className="inline-flex min-h-11 min-w-11 items-center justify-center">
              <ErpCheckboxControl aria-label={`انتخاب ${dispatchCaseReference(row.loadingNumber)}`}
                checked={groups.selection(row).every(item => selectedIds.includes(item.id))} onChange={() => toggleSelected(row)} />
            </label> },
          { id: 'loading', header: 'بارگیری / مشتری', priority: 'primary', cell: row => <>
            {groups.toggle(row)}
            <ErpButton label={dispatchCaseReference(row.loadingNumber)} href={loadingHref(row)} variant="ghost" />
            <p className={row.searchHit ? "font-bold underline" : "font-bold"}>{row.customerName || 'مشتری ثبت نشده'}</p>
            <p className="text-sm sds-text-secondary">{row.projectName || 'پروژه ثبت نشده'}</p>
            <p className="text-xs sds-text-secondary">{(row.lineCount || 0).toLocaleString('fa-IR')} ردیف
              {row.correctionCount > 0 && <ErpBadge tone="warning">{row.correctionCount.toLocaleString('fa-IR')} اصلاح</ErpBadge>}
            </p></> },
          { id: 'status', header: 'وضعیت', mobilePlacement: 'header', cell: row => <>
            {groups.progress(row) ? <span>{groups.progress(row)} نهایی شده</span> : <StatusBadge status={row.status} />}
            {row.canAddLoading && row.status !== "CANCELLED" && row.admittedAt &&
              new Date(row.admittedAt).toLocaleDateString("en-CA", { timeZone: "Asia/Tehran" }) !==
              new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tehran" }) && <strong>از روز قبل</strong>}
            {row.visitAdding && <p>در حال افزودن بارگیری</p>}
            {needsAllocation(row) && <p className="text-xs sds-text-secondary">{loadingAllocationRequiredMessage}</p>}</> },
          { id: 'drivers', header: 'راننده / شماره پلاک', cell: row => <LoadingDriverPlates loading={row} /> },
          { id: 'date', header: 'تاریخ', cell: row => dateFa(row.loadingDate) },
        ]}
        rowActionMode="menu"
        rowActions={row => [
          ...(may("EDIT_LOADING") && ["DRAFT","FINALIZED"].includes(row.status) && row.canAddLoading ? [{
            label: "افزودن بارگیری برای همین راننده", disabled: acting, onClick: async () => {
              try {
                const { data: { data: visit } } = await logisticsAPI.loadingVisit(row.id);
                if (!visit || visit.confirmed || !visit.open) { router.push(loadingHref(row)); return; }
                if (!visit.adding) await logisticsAPI.changeLoadingVisit(row.id, { action: "begin", version: visit.version });
                router.push("/dashboard/logistics/loadings/new?addTo=" + encodeURIComponent(row.id));
              } catch (e) { setError(userFacingError(e, "افزودن بارگیری ممکن نشد.")); }
            }
          }] : []),
          { label: canEdit(row) ? 'ادامه' : 'مشاهده', href: loadingHref(row, canEdit(row)) },
          ...(canFinalize(row) ? [{ label: 'نهایی‌سازی', icon: FaCheck, tone: 'success' as const,
            disabled: acting, onClick: () => void runSingle(row, 'finalize') }] : []),
          ...(row.sourceKind === 'PARTNER_CASE' && row.status === 'DRAFT' ? [] : [{ label: 'چاپ', onClick: () => void runSingle(row, 'print') }]),
          ...(canCancel(row) ? [{ label: row.status === 'FINALIZED' ? 'لغو بارگیری نهایی‌شده پیش از خروج' : 'لغو بارگیری',
            icon: FaBan, tone: 'danger' as const, disabled: acting, onClick: () => void runSingle(row, 'cancel') }] : []),
          ...(canDelete(row) ? [{ label: 'حذف پیش‌نویس', icon: FaTrash, tone: 'danger' as const,
            disabled: acting, onClick: () => void runSingle(row, 'delete') }] : []),
        ]}
        emptyState={!error && !loadError && <ErpEmptyState icon={FaTruck} title="بارگیری‌ای برای نمایش وجود ندارد" />}
      />

      <ErpPagination
        currentPage={pagination.page}
        totalPages={pagination.totalPages}
        onPageChange={setPage}
        totalItems={pagination.total}
        itemsPerPage={pagination.pageSize}
        itemLabel="مورد"
      />
      <ErpSheet
        scope="workspace"
        open={Boolean(actionRequest)}
        onClose={() => {
          if (!acting) {
            setActionRequest(null);
            setActionReason("");
          }
        }}
        title={`${actionRequest ? actionLabel(actionRequest.action) : ""} ${actionRequest?.targets.length === 1 ? dispatchCaseReference(actionRequest.targets[0].loadingNumber) : `${actionRequest?.targets.length.toLocaleString("fa-IR")} بارگیری`}`}
        appearance="form" presentation="modal"
        pending={acting}
        footer={
          <div className="flex justify-end gap-2">
            <ErpButton
              label="انصراف"
              variant="ghost"
              disabled={acting}
              onClick={() => {
                setActionRequest(null);
                setActionReason("");
              }}
            />
            <ErpButton
              label="تأیید و اجرا"
              tone={actionRequest?.action === "finalize" ? "success" : "danger"}
              variant="solid"
              disabled={
                acting ||
                (actionRequest?.action === "cancel" && !actionReason.trim())
              }
              onClick={() => void confirmRequestedAction()}
            />
          </div>
        }
      >
        <div className="space-y-4">
          <ErpInlineState
            kind={actionRequest?.action === "delete" ? "error" : "stale"}
            title={
              actionRequest?.action === "delete"
                ? "حذف پیش‌نویس قابل بازگشت نیست."
                : "پیش از اجرا، تعداد و نوع عملیات را بازبینی کنید."
            }
          />
          {loadError && <ErpInlineState kind="error" title={loadError} action={{ label: "به‌روزرسانی فهرست", onClick: load }} />}
      {error && <ErpInlineState kind="error" title={error} />}
          {actionRequest?.action === "cancel" && actionRequest.targets.some(row => row.status === "FINALIZED") && (
            <ErpInlineState kind="stale" title="برای لغو پیش از خروج، ابتدا فاکتور و بارنامه‌های صادرشده را در حسابداری ابطال کنید." />
          )}
          {actionRequest?.action === "cancel" && (
            <ErpField label="دلیل لغو" required>
              <ErpTextarea
                value={actionReason}
                onChange={(event) => setActionReason(event.target.value)}
              />
            </ErpField>
          )}
        </div>
      </ErpSheet>
    </LogisticsPage>
  );
}
