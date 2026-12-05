"use client";
import {
  ErpActionMenu,
  ErpCheckboxControl,
  ErpField,
  ErpInput,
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
  FaSearch,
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
  ErpLoading,
  ErpPagination,
  ErpQuickFilters,
} from "@/components/erp";
import { dashboardAPI, logisticsAPI } from "@/lib/api";
import { normalizeDigits } from "@/lib/numberFormat";
import { StatusBadge, dateFa, loadingDriversName } from "../logistics-ui";
import { dispatchCaseReference } from "@/features/dispatch-case/dispatchCasePresentation";
import { userFacingError } from "@/features/dispatch/userFacingError";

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
  const [status, setStatus] = useState("ALL");
  useEffect(() => {
    const requested = searchParams.get("status");
    setStatus(requested && ["DRAFT", "FINALIZED", "CANCELLED"].includes(requested) ? requested : "ALL");
  }, [searchParams]);
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [acting, setActing] = useState(false);
  const [message, setMessage] = useState("");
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
    may("CANCEL_LOADING") && (row.sourceKind === "PARTNER_CASE" ? row.status === "DRAFT" : row.status !== "CANCELLED");
  const canEdit = (row: any) => may("EDIT_LOADING") && row.status === "DRAFT";

  const load = async () => {
    setError("");
    try {
      setIsLoading(true);
      const [response, availability] = await Promise.all([
        logisticsAPI.getLoadings(),
        dashboardAPI.getActionAvailability("logistics"),
      ]);
      if (response.data.success) {
        setRows(response.data.data);
      }
      setActionAvailability(availability.data.data || {});
    } catch (err: any) {
      setError(userFacingError(err, "دریافت بارگیری‌ها ناموفق بود."));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const counts = useMemo(
    () => ({
      ALL: rows.length,
      DRAFT: rows.filter((row) => row.status === "DRAFT").length,
      FINALIZED: rows.filter((row) => row.status === "FINALIZED").length,
      CANCELLED: rows.filter((row) => row.status === "CANCELLED").length,
    }),
    [rows],
  );

  const filteredRows = useMemo(() => {
    const normalized = normalizeDigits(search.trim()).toLowerCase();
    return rows.filter((row) => {
      if (status !== "ALL" && row.status !== status) return false;
      if (!normalized) return true;
      return [
        row.loadingNumber,
        row.customerName,
        row.projectName,
        loadingDriversName(row),
        row.status,
      ].some((value) =>
        normalizeDigits(String(value || ""))
          .toLowerCase()
          .includes(normalized),
      );
    });
  }, [rows, search, status]);

  const selectedRows = useMemo(
    () => rows.filter((row) => selectedIds.includes(row.id)),
    [rows, selectedIds],
  );
  const selectedWithoutAllocation = selectedRows.filter(needsAllocation).length;
  const selectedVisibleRows = useMemo(
    () => filteredRows.filter((row) => selectedIds.includes(row.id)),
    [filteredRows, selectedIds],
  );
  const allVisibleSelected =
    filteredRows.length > 0 &&
    selectedVisibleRows.length === filteredRows.length;

  const toggleSelected = (id: string) => {
    setSelectedIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  };

  const toggleVisible = () => {
    const visibleIds = filteredRows.map((row) => row.id);
    setSelectedIds((current) => {
      if (allVisibleSelected)
        return current.filter((id) => !visibleIds.includes(id));
      return Array.from(new Set([...current, ...visibleIds]));
    });
  };

  const selectByStatus = (nextStatus: string) => {
    setStatus(nextStatus);
    setSelectedIds(
      rows.filter((row) => row.status === nextStatus).map((row) => row.id),
    );
  };

  const removeMissingSelections = (nextRows: any[]) => {
    const nextIds = new Set(nextRows.map((row) => row.id));
    setSelectedIds((current) => current.filter((id) => nextIds.has(id)));
  };

  const reloadAfterAction = async () => {
    const response = await logisticsAPI.getLoadings();
    if (response.data.success) {
      setRows(response.data.data);
      removeMissingSelections(response.data.data);
    }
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
    setActionRequest({ action, targets: [row] });
  };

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
    setActionRequest({ action, targets });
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
      for (const row of targets) {
        try {
          if (action === "finalize") await logisticsAPI.finalizeLoading(row.id);
          if (action === "delete") await logisticsAPI.deleteLoading(row.id);
          if (action === "cancel")
            await logisticsAPI.cancelLoading(row.id, actionReason.trim());
        } catch (err: any) {
          failures.push(
            `${dispatchCaseReference(row.loadingNumber)}: ${userFacingError(err, "انجام نشد")}`,
          );
        }
      }
      await reloadAfterAction();
      if (failures.length) {
        setError(`برخی عملیات‌ها ناموفق بود: ${failures.join(" | ")}`);
      } else {
        setMessage(
          targets.length === 1
            ? `${actionLabel(action)} ${dispatchCaseReference(targets[0].loadingNumber)} انجام شد.`
            : `${actionLabel(action)} گروهی برای ${targets.length.toLocaleString("fa-IR")} بارگیری انجام شد.`,
        );
        setActionRequest(null);
        setActionReason("");
      }
    } finally {
      mutationLock.current = false;
      setActing(false);
    }
  };

  if (isLoading) return <ErpLoading />;

  return (
    <LogisticsPage
      title="بارگیری‌ها"
      actions={[
        {
          label: "بارگیری جدید",
          variant: "solid",
          href: "/dashboard/logistics/loadings/new",
          icon: FaPlus,
        },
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
      {error && <ErpInlineState kind="error" title={error} />}

      <ErpCard className="p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <ErpField label="جستجوی بارگیری" className="w-full lg:max-w-xl lg:flex-1">
          <div className="relative">
            <FaSearch className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--sds-text-secondary)]" />
            <ErpInput
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="جستجو در شماره، مشتری، پروژه، راننده یا وضعیت"
              className="pr-10"
            />
          </div>
          </ErpField>
          <ErpQuickFilters
            value={status}
            onChange={(value) => setStatus(value)}
            items={[
              { id: "ALL", value: "ALL", label: "همه", count: counts.ALL },
              {
                id: "DRAFT",
                value: "DRAFT",
                label: "پیش‌نویس",
                count: counts.DRAFT,
                tone: "warning",
              },
              {
                id: "FINALIZED",
                value: "FINALIZED",
                label: "نهایی‌شده",
                count: counts.FINALIZED,
                tone: "success",
              },
              {
                id: "CANCELLED",
                value: "CANCELLED",
                label: "لغوشده",
                count: counts.CANCELLED,
                tone: "danger",
              },
            ]}
          />
        </div>
      </ErpCard>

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
                disabled={!filteredRows.length || acting}
              />
              <ErpButton
                label="انتخاب پیش‌نویس‌ها"
                onClick={() => selectByStatus("DRAFT")}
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

      <ErpCard className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="block w-full text-right text-sm lg:table">
            <thead className="hidden bg-[var(--sds-surface-subtle)] text-xs sds-text-secondary lg:table-header-group"><tr>
              <th className="px-3 py-3"><label className="inline-flex min-h-11 min-w-11 items-center justify-center"><ErpCheckboxControl aria-label="انتخاب همه بارگیری‌های نمایش‌داده‌شده" checked={allVisibleSelected} onChange={toggleVisible} /></label></th>
              <th className="px-3 py-3">بارگیری / مشتری</th><th className="px-3 py-3">وضعیت</th><th className="px-3 py-3">رانندگان</th><th className="px-3 py-3">تاریخ</th><th className="px-3 py-3">عملیات</th>
            </tr></thead>
            <tbody className="block divide-y divide-[var(--sds-border-subtle)] lg:table-row-group">
              {filteredRows.map(row => <tr key={row.id} className={`grid grid-cols-[44px_minmax(0,1fr)] items-start gap-y-3 p-3 md:grid-cols-[44px_minmax(0,1fr)_auto] lg:table-row lg:p-0 ${selectedIds.includes(row.id) ? 'bg-[var(--sds-accent-soft)]' : ''}`}>
                <td className="block lg:table-cell lg:px-3 lg:py-3"><label className="inline-flex min-h-11 min-w-11 items-center justify-center"><ErpCheckboxControl aria-label={`انتخاب ${dispatchCaseReference(row.loadingNumber)}`} checked={selectedIds.includes(row.id)} onChange={() => toggleSelected(row.id)} /></label></td>
                <td className="block min-w-0 lg:table-cell lg:px-3 lg:py-3">
                  <ErpButton label={dispatchCaseReference(row.loadingNumber)} href={loadingHref(row)} variant="ghost" className="max-w-full whitespace-normal text-right" />
                  <p className="mt-1 text-base font-bold sds-text-primary">{row.customerName || 'مشتری ثبت نشده'}</p>
                  <p className="mt-1 text-sm sds-text-secondary">پروژه: {row.projectName || 'ثبت نشده'}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs sds-text-secondary">{(row.lineCount || 0).toLocaleString('fa-IR')} ردیف {row.correctionCount > 0 && <ErpBadge tone="warning">{row.correctionCount.toLocaleString('fa-IR')} اصلاح</ErpBadge>}</div>
                </td>
                <td className="col-span-2 block md:col-span-1 md:self-center lg:table-cell lg:px-3 lg:py-3">
                  <StatusBadge status={row.status} />
                  {needsAllocation(row) && <p className="mt-1 text-xs sds-text-secondary">{loadingAllocationRequiredMessage}</p>}
                </td>
                <td className="col-span-2 block text-sm md:col-span-1 md:col-start-2 lg:table-cell lg:px-3 lg:py-3">{loadingDriversName(row)}</td>
                <td className="col-span-2 block text-xs sds-text-secondary md:col-span-1 md:text-left lg:table-cell lg:text-right lg:px-3 lg:py-3">{dateFa(row.loadingDate)}</td>
                <td className="col-span-2 block w-full md:col-span-3 lg:table-cell lg:w-auto lg:min-w-44 lg:px-3 lg:py-3">
                  <div className="flex items-center justify-between gap-3">
                    <ErpButton label={canEdit(row) ? 'ادامه' : 'مشاهده'} href={loadingHref(row, canEdit(row))} variant="outline" />
                        <ErpActionMenu
                          portal
                          label="اقدامات بیشتر"
                          actions={[
                            ...(canFinalize(row)
                              ? [
                                  {
                                    label: "نهایی‌سازی",
                                    icon: FaCheck,
                                    tone: "success" as const,
                                    disabled: acting,
                                    onClick: () => {
                                      void runSingle(row, "finalize");
                                    },
                                  },
                                ]
                              : []),
                            ...(canCancel(row)
                              ? [
                                  {
                                    label: row.status === "FINALIZED" ? "لغو بارگیری نهایی‌شده پیش از خروج" : "لغو بارگیری",
                                    icon: FaBan,
                                    tone: "danger" as const,
                                    disabled: acting,
                                    onClick: () => {
                                      void runSingle(row, "cancel");
                                    },
                                  },
                                ]
                              : []),
                            ...(canDelete(row)
                              ? [
                                  {
                                    label: "حذف پیش‌نویس",
                                    icon: FaTrash,
                                    tone: "danger" as const,
                                    disabled: acting,
                                    onClick: () => {
                                      void runSingle(row, "delete");
                                    },
                                  },
                                ]
                              : []),
                          ]}
                        />
                  </div>
                </td>
              </tr>)}
            </tbody>
          </table>
        </div>
        {!filteredRows.length && (
          <div className="p-8">
            <ErpEmptyState
              icon={FaTruck}
              title="بارگیری‌ای برای نمایش وجود ندارد"
              action={{
                label: "بارگیری جدید",
                href: "/dashboard/logistics/loadings/new",
                icon: FaPlus,
              }}
            />
          </div>
        )}
      </ErpCard>

      <ErpPagination
        currentPage={1}
        totalPages={1}
        onPageChange={() => undefined}
        totalItems={filteredRows.length}
        itemsPerPage={filteredRows.length || 1}
        itemLabel="بارگیری"
      />
      <ErpSheet
        open={Boolean(actionRequest)}
        onClose={() => {
          if (!acting) {
            setActionRequest(null);
            setActionReason("");
          }
        }}
        title={`${actionRequest ? actionLabel(actionRequest.action) : ""} ${actionRequest?.targets.length === 1 ? dispatchCaseReference(actionRequest.targets[0].loadingNumber) : `${actionRequest?.targets.length.toLocaleString("fa-IR")} بارگیری`}`}
        presentation="modal"
        scope="workspace"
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
