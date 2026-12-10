"use client";

import React, { useState } from "react";
import {
  FaCheck,
  FaDownload,
  FaFileAlt,
  FaHistory,
  FaPrint,
  FaRedo,
  FaTimes,
} from "react-icons/fa";
import {
  ErpActionMenu,
  ErpBadge,
  ErpButton,
  ErpCard,
  ErpEmptyState,
  ErpFieldView,
  ErpInlineState,
  ErpLoading,
  ErpPressable,
  ErpSection,
  ErpSegmentedControl,
  ErpSheet,
  ErpSummaryGrid,
  ErpTextarea,
  ErpTwoColumn,
} from "@/components/erp";
import type {
  DispatchDocumentHandoff,
  DispatchDocumentsClient,
} from "./dispatchDocumentsClient";
import {
  canRunDispatchDocumentCommand,
  formatDisplayedMoney,
  hasCompletePrimaryBundle,
  type DispatchDocumentArtifact,
  type DispatchDocumentCase,
  type DispatchDocumentFilter,
  type DispatchDocumentWorkspace,
} from "./dispatchDocumentsViewModel";
import { useAccountingDispatchDocuments } from "./useAccountingDispatchDocuments";
import { dispatchCaseReference } from "@/features/dispatch-case/dispatchCasePresentation";
import { operationalStatusLabel } from "@/features/dispatch/operationalStatusPresentation";

type DetailSheet =
  "ARTIFACTS" | "PRINT_HISTORY" | "REPLACE" | "REJECT" | "ERROR" | null;

const filterLabels: Record<DispatchDocumentFilter, string> = {
  READY: "آماده",
  BLOCKED: "مسدود",
  ISSUED: "صادرشده",
};
const stateTone = {
  READY: "warning",
  BLOCKED: "danger",
  ISSUED: "success",
} as const;
const printActionLabels = {
  WAYBILL: "چاپ بارنامه",
  STATEMENT: "چاپ صورت‌حساب",
  BOTH: "چاپ هر دو",
};
const quantityUnitLabels: Record<string, string> = {
  meter: "متر طول",
  squareMeter: "متر مربع",
  count: "عدد",
  ton: "تن",
};

const faDate = (value: string) => new Date(value).toLocaleString("fa-IR");

function ArtifactList({
  artifacts,
}: {
  artifacts: DispatchDocumentArtifact[];
}) {
  if (!artifacts.length)
    return (
      <ErpEmptyState
        title="فایل نگهداری‌شده‌ای برای این سابقه قابل اثبات نیست"
        description="تحویل سند از این نما غیرفعال است؛ شواهد اصلی باید از مسیر بازیابی بررسی شود."
      />
    );
  return (
    <div className="space-y-3">
      {artifacts.map((item) => (
        <ErpCard key={item.id} className="p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <strong className="text-sm text-[var(--sds-text-primary)]">
              {item.kind === "WAYBILL"
                ? "بارنامه"
                : item.kind === "STATEMENT"
                  ? "صورت‌حساب محموله"
                  : "اصلاحیه صورت‌حساب"}
            </strong>
            <ErpBadge tone="success">فایل نگهداری‌شده</ErpBadge>
          </div>
          <dl className="mt-3 space-y-2 text-sm">
            <div>
              <dt className="sds-text-secondary">نام فایل</dt>
              <dd className="break-all" dir="ltr">
                {item.fileName}
              </dd>
            </div>
            <div>
              <dt className="sds-text-secondary">کد صحت فایل</dt>
              <dd className="break-all font-mono text-xs" dir="ltr">
                {item.checksum}
              </dd>
            </div>
            <div>
              <dt className="sds-text-secondary">اندازه</dt>
              <dd>{item.byteSize.toLocaleString("fa-IR")} بایت</dd>
            </div>
          </dl>
        </ErpCard>
      ))}
    </div>
  );
}

function QueueCase({
  item,
  selected,
  onSelect,
}: {
  item: DispatchDocumentCase;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <ErpPressable
      onClick={onSelect}
      aria-pressed={selected}
      className={`min-h-11 w-full rounded-xl border p-3 text-right ${selected ? "border-[var(--sds-accent)] bg-[var(--sds-accent-soft)]" : "border-[var(--sds-border-default)] bg-[var(--sds-surface-raised)]"}`}
    >
      <span className="flex items-start justify-between gap-2">
        <span className="min-w-0">
          <strong className="block truncate text-sm text-[var(--sds-text-primary)]">
            {dispatchCaseReference(item.loadingNumber)} · {item.customerName}
          </strong>
          <span className="mt-1 block text-xs text-[var(--sds-text-secondary)]">
            {item.destination} · {formatDisplayedMoney(item.total)}
          </span>
        </span>
        <ErpBadge tone={stateTone[item.state]}>
          {filterLabels[item.state]}
        </ErpBadge>
      </span>
    </ErpPressable>
  );
}

export default function AccountingDispatchDocuments({
  client,
  actorId = 'fixture',
}: {
  client: DispatchDocumentsClient;
  actorId?: string;
}) {
  const [sheet, setSheet] = useState<DetailSheet>(null);
  const session = useAccountingDispatchDocuments(client, actorId);
  const {
    workspace,
    filter,
    selectFilter,
    setSelectedId,
    rejectionReason,
    setRejectionReason,
    replacementReason,
    setReplacementReason,
    loading,
    stale,
    pending,
    notice,
    errorDetail,
    queueRef,
    persist,
    load,
    runDecision,
    runHandoff,
    view,
    selected,
  } = session;

  const unsafeDetail = stale || loading || Boolean(session.intent) || (!!session.groupError && session.groupError === selected?.loadingId);
  const handoff = async (kind: DispatchDocumentHandoff["kind"]) => {
    if (
      !selected ||
      !canRunDispatchDocumentCommand(
        kind.startsWith("PRINT") ? "PRINT" : "DOWNLOAD",
        workspace,
        selected,
        unsafeDetail || pending,
      )
    )
      return;
    const printWindow = kind.startsWith("PRINT")
      ? window.open("about:blank", "_blank")
      : null;
    await runHandoff(
      async () => {
        let result;
        try {
          result = await client.handoff(selected.id, { kind });
        } catch (error) {
          printWindow?.close();
          throw error;
        }
        if (kind.startsWith("DOWNLOAD")) {
          const retained = result.artifacts[0];
          if (!retained || result.artifacts.length !== 1)
            throw new Error("پاسخ دانلود با سند درخواستی منطبق نیست.");
          const link = document.createElement("a");
          link.href = retained.url;
          link.download = retained.fileName;
          document.body.appendChild(link);
          link.click();
          link.remove();
        } else {
          const expectedKinds =
            kind === "PRINT_BOTH"
              ? ["WAYBILL", "STATEMENT"]
              : [kind.endsWith("WAYBILL") ? "WAYBILL" : "STATEMENT"];
          if (
            result.artifacts.length !== expectedKinds.length ||
            result.artifacts.some(
              (artifact, index) => artifact.kind !== expectedKinds[index],
            )
          )
            throw new Error("ترتیب فایل‌های چاپ با فرمان درخواستی منطبق نیست.");
          if (!printWindow)
            throw new Error("مرورگر پنجره تحویل چاپ را مسدود کرد.");
          printWindow.opener = null;
          printWindow.document.title = `تحویل چاپ ${selected.bundle?.number || ""}`;
          printWindow.document.body.style.margin = "0";
          result.artifacts.forEach((artifact, index) => {
            const frame = printWindow.document.createElement("iframe");
            frame.src = artifact.url;
            frame.title =
              artifact.kind === "WAYBILL" ? "بارنامه" : "صورت‌حساب محموله";
            frame.style.width = "100%";
            frame.style.height = "100vh";
            frame.style.border = "0";
            if (index > 0) frame.style.breakBefore = "page";
            printWindow.document.body.appendChild(frame);
          });
        }
      },
      kind.startsWith("PRINT")
        ? "تحویل فایل چاپ ثبت شد؛ موفقیت چاپ فیزیکی ادعا نمی‌شود."
        : "فایل نگهداری‌شده برای دانلود تحویل شد.",
    );
  };

  if (loading && !workspace.retrievedAt) return <ErpLoading />;
  if (workspace.permission === "UNAUTHORIZED")
    return (
      <ErpInlineState
        kind="permission"
        title="دسترسی به اسناد ارسال حسابداری برای این نقش مجاز نیست."
      />
    );

  const totalPages = Math.max(1, Math.ceil(view.counts[filter] / (workspace.pageSize ?? 50)));
  const selectedFirst = selected ? (
    <CaseReview
      item={selected}
      workspace={workspace}
      stale={unsafeDetail}
      pending={pending}
      onAccept={() => runDecision('ACCEPT', '')}
      onReject={() => setSheet("REJECT")}
      onHandoff={(kind) => void handoff(kind)}
      onMore={setSheet}
    />
  ) : session.detailStatus === 'loading' ? <ErpLoading /> : session.detailStatus === 'error' ? (
    <ErpInlineState kind="error" title="جزئیات این پرونده دریافت نشد."
      actions={[{ label: "تلاش دوباره برای جزئیات", onClick: session.retryDetail }]} />
  ) : view.pageNeedsReload && !view.visibleCases.length ? (
    <ErpEmptyState title="ردیف‌های این صفحه را تکمیل کنید" />
  ) : view.visibleCases.length ? (
    <ErpEmptyState title="یک پرونده را انتخاب کنید" />
  ) : (
    <ErpEmptyState
      title={
        workspace.cases.length
          ? "در این فیلتر موردی وجود ندارد"
          : "صف اسناد ارسال خالی است"
      }
      description={
        workspace.cases.length
          ? "فیلتر دیگری را انتخاب کنید یا فیلتر را به «آماده» برگردانید."
          : "پرونده‌های معتبر پس از نهایی‌سازی لجستیک اینجا ظاهر می‌شوند."
      }
      action={
        workspace.cases.length && filter !== "READY"
          ? { label: "بازنشانی فیلتر", onClick: () => selectFilter("READY") }
          : undefined
      }
    />
  );

  return (
    <ErpSection
      title="پرونده‌های اسناد ارسال"
      description="یک پرونده را انتخاب کنید؛ فقط اقدام مناسب وضعیت فعلی آن نمایش داده می‌شود."
      actions={[
        {
          label: "تازه‌سازی",
          icon: FaRedo,
          onClick: () => void load(),
          variant: "outline",
          disabled: loading || pending,
        },
      ]}
    >
      <div aria-live="polite" className="space-y-3">
        {notice && (
          <ErpInlineState
            kind={notice.kind}
            title={notice.text}
            actions={
              notice.kind === "error"
                ? [
                    {
                      label: "تلاش دوباره",
                      icon: FaRedo,
                      onClick: () => void load(),
                    },
                    {
                      label: "جزئیات خطا",
                      variant: "ghost",
                      onClick: () => setSheet("ERROR"),
                    },
                  ]
                : []
            }
          />
        )}
        {stale && (
          <ErpInlineState
            kind="stale"
            title="نمای زنده در دسترس نیست؛ آخرین نمایش موفق، فیلتر، انتخاب و دلیل رد حفظ شده‌اند. فرمان‌های ناامن غیرفعال‌اند."
          />
        )}
        {session.intent && !pending && (
          <ErpInlineState kind="stale" title="پاسخ قطعی فرمان دریافت نشد."
            actions={[{ label: "بازیابی همان فرمان", onClick: session.recoverIntent }]} />
        )}
        {session.groupError && (
          <ErpInlineState kind="stale" title="وضعیت جدید این بارگیری دریافت نشد."
            actions={[{ label: "تازه‌سازی همین بارگیری", onClick: session.retryGroup }]} />
        )}
        {workspace.permission === "VIEW" && (
          <ErpInlineState
            kind="permission"
            title="دسترسی شما فقط برای مشاهده و دریافت اسناد صادرشده است؛ فرمان‌های تصمیم و جایگزینی نمایش داده نمی‌شوند."
          />
        )}
      </div>
      <div className="mt-4">
        <ErpTwoColumn
          main={selectedFirst}
          aside={
            <ErpCard className="min-w-0 p-4">
              <ErpSegmentedControl appearance="toolbar" mobileDensity="compact"
                options={(
                  Object.keys(filterLabels) as DispatchDocumentFilter[]
                ).map((value) => ({
                  value,
                  label: `${filterLabels[value]} · ${view.counts[value].toLocaleString("fa-IR")}`,
                }))}
                value={filter}
                onChange={selectFilter}
              />
              <div
                ref={queueRef}
                onScroll={() =>
                  persist({ scrollTop: queueRef.current?.scrollTop || 0 })
                }
                className="mt-3 max-h-[34rem] space-y-2 overflow-y-auto"
                aria-label="صف پرونده‌های اسناد ارسال"
              >
                {view.visibleCases.map((item) => (
                  <QueueCase
                    key={item.id}
                    item={item}
                    selected={session.selectedId === item.id}
                    onSelect={() => { setSheet(null); setSelectedId(item.id); }}
                  />
                ))}
                {!view.visibleCases.length && !view.pageNeedsReload && (
                  <p className="py-5 text-center text-sm text-[var(--sds-text-secondary)]">
                    موردی در فیلتر «{filterLabels[filter]}» نیست.
                  </p>
                )}
              </div>
              {view.pageNeedsReload && !stale && (
                <ErpButton label="تکمیل ردیف‌های این صفحه" variant="outline" className="mt-3"
                  disabled={loading || pending} onClick={() => {
                    if (session.page > totalPages) session.selectPage(totalPages);
                    else void load();
                  }} />
              )}
              {totalPages > 1 && session.page <= totalPages && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <ErpButton label="صفحهٔ قبل" variant="ghost" disabled={loading || pending || session.page <= 1}
                    onClick={() => session.selectPage(session.page - 1)} />
                  <span className="text-sm sds-text-secondary">
                    {session.page.toLocaleString('fa-IR')} از {totalPages.toLocaleString('fa-IR')}
                  </span>
                  <ErpButton label="صفحهٔ بعد" variant="ghost" disabled={loading || pending || session.page >= totalPages}
                    onClick={() => session.selectPage(session.page + 1)} />
                </div>
              )}
            </ErpCard>
          }
        />
      </div>
      <ErpSheet appearance="form"
        presentation="modal"
        open={Boolean(sheet)}
        pending={pending}
        onClose={() => setSheet(null)}
        title={
          sheet === "ARTIFACTS"
            ? "اطلاعات تخصصی فایل‌ها"
            : sheet === "PRINT_HISTORY"
              ? "سابقه تحویل برای چاپ"
              : sheet === "REPLACE"
                ? "جایگزینی بسته اسناد"
                : sheet === "REJECT"
                  ? "بازگرداندن برای اصلاح"
                  : "جزئیات خطا"
        }
      >
        {notice?.kind === "error" && sheet !== "ERROR" && (
          <ErpInlineState kind="error" title={notice.text} />
        )}
        {sheet === "ARTIFACTS" && selected?.bundle && (
          <ArtifactList artifacts={selected.bundle.artifacts} />
        )}
        {sheet === "PRINT_HISTORY" && selected?.bundle && (
          <div className="space-y-3">
            {selected.bundle.printHistory.length ? (
              selected.bundle.printHistory.map((event) => (
                <ErpCard key={event.id} className="p-4">
                  <div className="flex flex-wrap justify-between gap-2">
                    <strong>{printActionLabels[event.action]}</strong>
                    <ErpBadge
                      tone={
                        event.outcome === "SUCCEEDED" ? "success" : "danger"
                      }
                    >
                      {event.outcome === "SUCCEEDED"
                        ? "تحویل موفق فایل"
                        : "تلاش ناموفق"}
                    </ErpBadge>
                  </div>
                  <p className="mt-2 text-sm text-[var(--sds-text-secondary)]">
                    {event.actorName} · {faDate(event.occurredAt)}
                  </p>
                </ErpCard>
              ))
            ) : (
              <ErpEmptyState title="سابقه چاپی ثبت نشده است" />
            )}
          </div>
        )}
        {sheet === "REPLACE" && selected && (
          <div className="space-y-4">
            <ErpInlineState
              kind="stale"
              title="جایگزینی کل بسته را با شماره تازه صادر می‌کند؛ بسته و فایل‌های قبلی در سابقه می‌مانند."
            />
            <ErpTextarea
              aria-label="دلیل جایگزینی بسته اسناد"
              value={replacementReason}
              onChange={(event) => setReplacementReason(event.target.value)}
              rows={4}
            />
            <ErpButton
              label="جایگزینی بسته اسناد"
              icon={FaRedo}
              tone="warning"
              disabled={!replacementReason.trim() || pending || unsafeDetail}
              className="min-h-11"
              onClick={() =>
                runDecision('REPLACE', replacementReason, () => {
                    setReplacementReason("");
                    setSheet(null);
                  },
                )
              }
            />
          </div>
        )}
        {sheet === "REJECT" && selected && (
          <div className="space-y-4">
            <p className="text-sm leading-7 sds-text-secondary">
              دلیل و محل اصلاح را روشن بنویسید. پرونده برای اصلاح به بخش مالک
              اطلاعات بازمی‌گردد.
            </p>
            <ErpTextarea
              aria-label="دلیل بازگرداندن پرونده"
              value={rejectionReason}
              onChange={(event) => setRejectionReason(event.target.value)}
              rows={4}
            />
            <ErpButton
              label="بازگرداندن برای اصلاح"
              icon={FaTimes}
              tone="danger"
              disabled={!rejectionReason.trim() || pending || unsafeDetail}
              onClick={() =>
                runDecision('REJECT', rejectionReason, () => {
                    setRejectionReason("");
                    setSheet(null);
                    setSelectedId(null);
                  },
                )
              }
            />
          </div>
        )}
        {sheet === "ERROR" && (
          <ErpCard className="p-4">
            <p className="break-words text-sm text-[var(--sds-text-primary)]">
              {errorDetail || "جزئیات بیشتری ثبت نشده است."}
            </p>
          </ErpCard>
        )}
      </ErpSheet>
    </ErpSection>
  );
}

export function CaseReview({
  item,
  workspace,
  stale,
  pending,
  onAccept,
  onReject,
  onHandoff,
  onMore,
}: {
  item: DispatchDocumentCase;
  workspace: DispatchDocumentWorkspace;
  stale: boolean;
  pending: boolean;
  onAccept: () => void;
  onReject: () => void;
  onHandoff: (kind: DispatchDocumentHandoff["kind"]) => void;
  onMore: (sheet: DetailSheet) => void;
}) {
  const unsafe = stale || pending;
  const canAccept = canRunDispatchDocumentCommand(
    "ACCEPT",
    workspace,
    item,
    unsafe,
  );
  const canPrint = canRunDispatchDocumentCommand(
    "PRINT",
    workspace,
    item,
    unsafe,
  );
  const canReplace = canRunDispatchDocumentCommand(
    "REPLACE",
    workspace,
    item,
    unsafe,
  );
  const completePrimaryBundle = hasCompletePrimaryBundle(item);
  return (
    <div className="space-y-4" dir="rtl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[var(--sds-text-primary)]">
            {dispatchCaseReference(item.loadingNumber)} · {item.customerName}
          </h2>
          <p className="mt-1 text-sm text-[var(--sds-text-secondary)]">
            {item.destination} · پلاک {item.vehiclePlate} · راننده:{" "}
            {item.driverName}
          </p>
        </div>
        <ErpBadge tone={stateTone[item.state]}>
          {filterLabels[item.state]}
        </ErpBadge>
      </div>
      {item.state === "BLOCKED" && (
        <ErpInlineState kind="error" title={item.readiness.label} />
      )}
      {item.state === "READY" && (
        <ErpInlineState
          kind="success"
          title="شواهد مقدار، هویت ردیف، قیمت، تخفیف و ارز کامل و آماده تصمیم است."
        />
      )}
      {item.state === "ISSUED" &&
        item.bundle &&
        (completePrimaryBundle ? (
          <ErpInlineState
            kind="success"
            title={`بسته شماره ${item.bundle.number} از یک تصویر ثابت صادر شده و فایل‌های اصلی نگهداری شده‌اند.`}
          />
        ) : (
          <ErpInlineState
            kind="stale"
            title="بسته کامل بارنامه و صورت‌حساب در این نما قابل اثبات نیست؛ تحویل و جایگزینی غیرفعال است."
          />
        ))}
      {item.readiness.reasons.map((reason) => (
        <ErpCard key={reason.id} className="p-4">
          <p className="text-sm text-[var(--sds-text-primary)]">
            {reason.label}
          </p>
          <div className="mt-3">
            <ErpButton
              label={reason.ownerLabel}
              href={reason.ownerHref}
              variant="outline"
              className="min-h-11"
            />
          </div>
        </ErpCard>
      ))}
      <ErpSummaryGrid
        columns={3}
        items={[
          {
            label: "مقدار قطعی",
            value: `${item.contracts.reduce((count, contract) => count + contract.rows.length, 0).toLocaleString("fa-IR")} ردیف پایدار`,
            hint: "ویرایش‌ناپذیر در حسابداری",
          },
          {
            label: "وضعیت قیمت",
            value: item.readiness.label,
            hint: "منطبق با نهایی‌سازی لجستیک",
            tone: item.state === "BLOCKED" ? "danger" : "success",
          },
          {
            label: "جمع ارسال",
            value: formatDisplayedMoney(item.total),
            hint: "جمع معتبر ذخیره‌شده",
            tone: "primary",
          },
        ]}
      />
      <ErpCard className="p-4">
        <h3 className="font-semibold text-[var(--sds-text-primary)]">
          اقلام این ارسال
        </h3>
        <div className="mt-3 space-y-4">
          {item.contracts.map((contract) => (
            <section
              key={contract.id}
              aria-label={`قرارداد ${contract.number}`}
            >
              <h4 className="text-sm font-semibold text-[var(--sds-text-primary)]">
                قرارداد {contract.number}
              </h4>
              <div className="mt-2 space-y-2">
                {contract.rows.map((row) => (
                  <div
                    key={row.id}
                    className="rounded-lg border border-[var(--sds-border-subtle)] bg-[var(--sds-surface-subtle)] p-3 text-sm"
                  >
                    <strong>{row.label}</strong>
                    <p className="mt-1 text-[var(--sds-text-secondary)]">
                      {row.quantity}{" "}
                      {quantityUnitLabels[row.unit] || "واحد ثبت‌شده"} · خالص{" "}
                      {formatDisplayedMoney(row.net)}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </ErpCard>
      {item.state === "READY" && workspace.permission === "MANAGE" && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <ErpButton
              label={pending ? "در حال صدور…" : "پذیرش و صدور اسناد"}
              icon={FaCheck}
              tone="success"
              disabled={!canAccept}
              className="min-h-11"
              onClick={onAccept}
            />
            <ErpButton
              label="بازگرداندن برای اصلاح"
              icon={FaTimes}
              tone="danger"
              variant="outline"
              disabled={!canAccept}
              className="min-h-11"
              onClick={onReject}
            />
          </div>
        </div>
      )}
      {item.state === "ISSUED" && item.bundle && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <ErpButton
              label="دانلود بارنامه"
              icon={FaDownload}
              variant="ghost"
              disabled={!canPrint}
              className="min-h-11"
              onClick={() => onHandoff("DOWNLOAD_WAYBILL")}
            />
            <ErpButton
              label="دانلود صورت‌حساب"
              icon={FaDownload}
              variant="ghost"
              disabled={!canPrint}
              className="min-h-11"
              onClick={() => onHandoff("DOWNLOAD_STATEMENT")}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <ErpButton
              label="چاپ بارنامه"
              icon={FaPrint}
              disabled={!canPrint}
              className="min-h-11"
              onClick={() => onHandoff("PRINT_WAYBILL")}
            />
            <ErpButton
              label="چاپ صورت‌حساب"
              icon={FaPrint}
              variant="outline"
              disabled={!canPrint}
              className="min-h-11"
              onClick={() => onHandoff("PRINT_STATEMENT")}
            />
            <ErpButton
              label="چاپ هر دو"
              icon={FaPrint}
              variant="soft"
              disabled={!canPrint}
              className="min-h-11"
              onClick={() => onHandoff("PRINT_BOTH")}
            />
            <ErpActionMenu
              label="اقدامات بیشتر"
              actions={[
                ...(workspace.permission === "MANAGE"
                  ? [
                      {
                        label: "جایگزینی بسته اسناد",
                        icon: FaRedo,
                        tone: "warning" as const,
                        disabled: !canReplace,
                        onClick: () => onMore("REPLACE"),
                      },
                    ]
                  : []),
                {
                  label: "اطلاعات تخصصی فایل‌ها",
                  icon: FaFileAlt,
                  onClick: () => onMore("ARTIFACTS"),
                },
                {
                  label: "سابقه چاپ",
                  icon: FaHistory,
                  onClick: () => onMore("PRINT_HISTORY"),
                },
              ]}
            />
          </div>
          {item.bundle.adjustments.length > 0 && (
            <ErpCard className="p-4">
              <h3 className="font-semibold text-[var(--sds-text-primary)]">
                اصلاحیه‌های افزایشی
              </h3>
              <div className="mt-3 space-y-3">
                {item.bundle.adjustments.map((adjustment) => (
                  <div
                    key={adjustment.id}
                    className="border-t border-[var(--sds-border-subtle)] pt-3 first:border-0 first:pt-0"
                  >
                    <div className="flex flex-wrap justify-between gap-2">
                      <strong className="text-sm">
                        {adjustment.sharedNumber} / اصلاحیه{" "}
                        {adjustment.sequence.toLocaleString("fa-IR")}
                      </strong>
                      <ErpBadge tone="purple">
                        {formatDisplayedMoney(adjustment.netDelta)}
                      </ErpBadge>
                    </div>
                    <p className="mt-1 text-sm text-[var(--sds-text-secondary)]">
                      {adjustment.summary} · {faDate(adjustment.issuedAt)}
                    </p>
                  </div>
                ))}
              </div>
            </ErpCard>
          )}
          {item.bundle.history.length > 1 && (
            <ErpCard className="p-4">
              <h3 className="font-semibold text-[var(--sds-text-primary)]">
                سابقه اسناد
              </h3>
              {item.bundle.history.map((entry) => (
                <p
                  key={entry.id}
                  className="mt-2 text-sm text-[var(--sds-text-secondary)]"
                >
                  بسته {entry.number} · {operationalStatusLabel(entry.status)} ·{" "}
                  {faDate(entry.occurredAt)}
                  {entry.reason ? ` · ${entry.reason}` : ""}
                </p>
              ))}
            </ErpCard>
          )}
        </div>
      )}
    </div>
  );
}
