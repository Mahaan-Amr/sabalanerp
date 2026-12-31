"use client";

import { DispatchIssueTime } from "./DispatchIssueTime";
import { useCallback, useEffect, useRef, useState } from "react";
import { TripReservation } from './TripReservation';
import api from "@/lib/api";
import { FaBan, FaDownload, FaEye, FaFileInvoice, FaPrint, FaSync } from "react-icons/fa";
import {
  ErpButton,
  ErpCard,
  ErpField,
  ErpInlineState,
  ErpInput,
  ErpLoading,
  ErpSheet,
  ErpSelect,
  ErpTextarea,
} from "@/components/erp";
import { userFacingError } from "@/features/dispatch/userFacingError";
import { normalizeDigits } from "@/lib/numberFormat";
import { buyerConfirmationPresentation } from "./buyerConfirmationPresentation";

type Invoice = {
  queueTurnId?: string | null;
  issuedAt?: string;
  id: string;
  number: string;
  status: "ISSUED" | "VOIDED" | "INVALIDATED";
  voidReason: string | null;
  invalidReason: string | null;
  customerInvoiceNumber?: string | null;
  buyerConfirmation?: {
    decidedAt: string | null;
    discrepancy: string | null;
    linkExpiresAt: string;
    linkRetired?: boolean;
    smsStatus: string;
  };
};
type ReadModel = {
  ready: boolean;
  blockedReason: string | null;
  documentsComplete?: boolean;
  canVoidAfterExit?: boolean;
  replacementNeedsCorrection?: boolean;
  areaReplacement?: { invoiceId: string; number: string; length: string } | null;
  recovery?: { waybillId: string; waybillNumber: string; invoiceId: string; invoiceNumber: string } | null;
  invoices: Invoice[];
};
type RecoveryRequest = { waybillId: string; invoiceId: string; reason: string };
export default function SalesDispatchInvoices({
  loadingId,
  queueTurnId,
  workspace,
  canManage = false,
  refreshKey,
  onActiveInvoiceChange,
  onIssueAll,
  onVoided,
  onPrintAll,
  onDownloadPair,
  documentBlockReason,
  groupedIssueBlocked,
  confirmedInvoiceId,
  onCloseVoid,
}: {
  loadingId: string;
  queueTurnId?: string;
  workspace: "accounting" | "logistics";
  canManage?: boolean;
  refreshKey?: unknown;
  onActiveInvoiceChange?: (invoiceId: string | null) => void;
  onVoided?: () => Promise<void>;
  onIssueAll?: (recovery?: RecoveryRequest) => Promise<void>;
  onPrintAll?: () => Promise<void>;
  onDownloadPair?: () => Promise<void>;
  documentBlockReason?: string;
  groupedIssueBlocked?: boolean;
  confirmedInvoiceId?: string;
  onCloseVoid?: () => void;
}) {
  const [data, setData] = useState<ReadModel | null>(null),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  const [targetId, setTargetId] = useState(""),
    [reason, setReason] = useState("");
  const [recoveryDraft, setRecoveryDraft] = useState<{ waybillId: string; reason: string } | null>(null);
  const [invalidInvoiceVoid, setInvalidInvoiceVoid] = useState<{ invoiceId: string; reason: string } | null>(null);
  const [areaDraft, setAreaDraft] = useState<{ widthCm: string; reason: string } | null>(null);
  const areaRequestKey = useRef<string | null>(null);
  const busy = useRef(false),
    requestKey = useRef<string | null>(null);
  const base = `/${workspace}/loadings/${encodeURIComponent(loadingId)}/sales-invoices`;
  const load = useCallback(async () => {
    try {
      const response = await api.get(base, { params: { queueTurnId } });
      setData(response.data.data);
      const issued = response.data.data.invoices.filter((invoice: Invoice) => invoice.status === "ISSUED");
      onActiveInvoiceChange?.(issued.length === 1 ? issued[0].id : null);
      setError("");
    } catch (e) {
      onActiveInvoiceChange?.(null);
      setError(userFacingError(e, "فاکتورهای فروش دریافت نشد."));
    }
  }, [base, queueTurnId, onActiveInvoiceChange]);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  const run = async (work: () => Promise<void>, reload = true) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      await work();
      if (reload) await load();
    } catch (e) {
      setError(userFacingError(e, "عملیات فاکتور انجام نشد."));
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  const file = async (invoice: Invoice, download: boolean) => {
    if (busy.current) return;
    // Safari requires the preview window to open during the click.
    const preview = download ? null : window.open("", "_blank");
    if (!download && !preview) {
      setError("مرورگر پنجره پیش‌نمایش فاکتور را مسدود کرد.");
      return;
    }
    if (preview) preview.opener = null;
    await run(async () => {
      try {
        const response = await api.get(`${base}/${invoice.id}/pdf`, {
          responseType: "blob",
          params: { download },
        });
        const url = URL.createObjectURL(
          new Blob([response.data], { type: "application/pdf" }),
        );
        if (preview) {
          preview.location.href = url;
        } else {
          const link = document.createElement("a");
          link.href = url;
          link.download = `sales_invoice_${invoice.number}.pdf`;
          link.click();
        }
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      } catch (error) {
        preview?.close();
        throw error;
      }
    });
  };
  if (onCloseVoid) {
    const eligible = data?.invoices.filter(invoice => invoice.status !== "VOIDED") ?? [];
    const target = targetId ? eligible.find(invoice => invoice.id === targetId) : eligible.length === 1 ? eligible[0] : undefined;
    const afterExit = canManage && data?.canVoidAfterExit === true;
    return (
      <ErpSheet appearance="form" open onClose={onCloseVoid} title="ابطال فاکتور فروش" presentation="modal" pending={pending}>
        <div className="space-y-3">
          {error && <ErpInlineState kind="error" title={error} />}
          {!data && !error && <ErpLoading />}
          {data && eligible.length === 0 && <ErpInlineState kind="stale" title="این بارگیری فاکتور قابل ابطال ندارد." />}
          {eligible.length > 1 && (
            <ErpField label="فاکتور فروش" required>
              <ErpSelect value={targetId} onChange={event => setTargetId(event.target.value)} disabled={pending}>
                <option value="">انتخاب فاکتور</option>
                {eligible.map(invoice => <option key={invoice.id} value={invoice.id}>فاکتور {invoice.number}</option>)}
              </ErpSelect>
            </ErpField>
          )}
          {target && <>
            <p>فاکتور فروش شماره <bdi>{target.number}</bdi> · {target.queueTurnId ? "سفر انتخاب‌شده" : "کل بارگیری"}</p>
            {afterExit && <ErpInlineState
              kind="stale"
              title={target.customerInvoiceNumber
                ? `فاکتور مشتری شمارهٔ ${target.customerInvoiceNumber} و لینک آن هم از اعتبار می‌افتند. صدور جایگزین به اصلاح مبنای مالی نیاز دارد.`
                : "سابقهٔ خروج حفظ می‌شود. صدور فاکتور جایگزین به اصلاح مبنای مالی نیاز دارد."}
            />}
            <ErpField label="دلیل ابطال" required>
              <ErpTextarea value={reason} maxLength={2000} onChange={event => setReason(event.target.value)} disabled={pending || !canManage} />
            </ErpField>
            <ErpButton label={afterExit ? "تأیید ابطال مدیریتی پس از خروج" : "ثبت ابطال فاکتور فروش"} tone="danger"
              disabled={!canManage || pending || reason.trim().length < 3}
              onClick={() => void run(async () => {
                await api.post(`${base}/${target.id}/${afterExit ? "void-after-exit" : "void"}`, {
                  reason: reason.trim(),
                  ...(afterExit && { customerInvoiceNumber: target.customerInvoiceNumber ?? null }),
                });
                onCloseVoid();
                await onVoided?.();
              })} />
          </>}
        </div>
      </ErpSheet>
    );
  }
  const recovery = canManage && workspace === "accounting" && onIssueAll ? data?.recovery : null;
  const hasInvalidInvoice = data?.invoices.some(invoice => invoice.status === "INVALIDATED");
  const canIssueReplacement = data?.documentsComplete && data.ready && data.invoices.length > 0 &&
    data.invoices.every(invoice => invoice.status === "VOIDED");
  const issueBlocked = groupedIssueBlocked || Boolean(confirmedInvoiceId && !data?.invoices.some(invoice => invoice.id === confirmedInvoiceId));
  const areaReplacement = canManage && workspace === "accounting" ? data?.areaReplacement : null;
  return (
    <ErpCard className="mt-4 space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{queueTurnId ? "اسناد همین بارگیری" : "فاکتورهای فروش بارگیری"}</strong>
        <div className="flex flex-wrap gap-2">
          <ErpButton
            label="به‌روزرسانی فاکتورها" icon={FaSync}
            variant="ghost"
            disabled={pending}
            onClick={() => void load()}
          />
          {recovery && recoveryDraft?.waybillId !== recovery.waybillId && (
            <ErpButton label="صدور مجدد بارنامه و فاکتور" icon={FaFileInvoice} disabled={pending || issueBlocked}
              onClick={() => setRecoveryDraft({ waybillId: recovery.waybillId, reason: "" })} />
          )}
          {areaReplacement && !areaDraft && (
            <ErpButton label="صدور فاکتور جایگزین" icon={FaFileInvoice}
              disabled={pending || issueBlocked} onClick={() => setAreaDraft({ widthCm: "", reason: "" })} />
          )}
          {!recovery && !areaReplacement && canManage && workspace === "accounting" && !(onIssueAll && data?.documentsComplete && data.invoices.some(i => i.status === "ISSUED")) && (
            <ErpButton
              icon={FaFileInvoice}
              label={canIssueReplacement ? "صدور فاکتور جایگزین" :
                onIssueAll ? (data?.invoices.some(i => i.status === "ISSUED") ? "تکمیل اسناد همین بارگیری" : "صدور فاکتور و بارنامه همین بارگیری") : "صدور فاکتور فروش"}
              disabled={
                pending ||
                issueBlocked ||
                Boolean(data?.replacementNeedsCorrection) ||
                hasInvalidInvoice ||
                (!onIssueAll && !data?.ready) ||
                !data ||
                (!onIssueAll && data.invoices.some((i) => i.status !== "VOIDED"))
              }
              onClick={() =>
                void run(async () => {
                  if (onIssueAll) { await onIssueAll(); return; }
                  requestKey.current ||= crypto.randomUUID();
                  await api.post(base, { queueTurnId, idempotencyKey: requestKey.current });
                  requestKey.current = null;
                }, !onIssueAll)
              }
            />
          )}
          {onDownloadPair && data?.documentsComplete && data.invoices.some(invoice => invoice.status === "ISSUED") && (
            <ErpButton label="دانلود فاکتور و بارنامه همین بارگیری" icon={FaDownload}
              disabled={pending || Boolean(documentBlockReason)}
              onClick={() => void run(onDownloadPair, false)} />
          )}
          {onPrintAll && data?.invoices.some(invoice => invoice.status === "ISSUED") && (
            <ErpButton label="چاپ فاکتور و بارنامه همین بارگیری" icon={FaPrint} variant="soft" disabled={pending || Boolean(documentBlockReason)}
              onClick={() => void run(onPrintAll)} />
          )}
        </div>
      </div>
      {areaReplacement && areaDraft && (
        <ErpCard className="space-y-3 p-4">
          <p>جایگزین فاکتور <bdi>{areaReplacement.number}</bdi> · طول تأییدشدهٔ بار <bdi>{areaReplacement.length}</bdi> متر</p>
          <p>مساحت فاکتور از طول × عرض محاسبه می‌شود. فاکتور مشتریِ همکار هم در صورت وجود بر همین اساس صادر می‌شود.</p>
          <ErpField label="عرض واقعی سنگ به سانتی‌متر" required>
            <ErpInput value={areaDraft.widthCm} inputMode="decimal" disabled={pending}
              onChange={event => {
                areaRequestKey.current = null;
                setAreaDraft({ ...areaDraft, widthCm: normalizeDigits(event.target.value) });
              }} />
          </ErpField>
          <ErpField label="دلیل اصلاح فاکتور" required>
            <ErpTextarea value={areaDraft.reason} maxLength={2000} disabled={pending}
              onChange={event => {
                areaRequestKey.current = null;
                setAreaDraft({ ...areaDraft, reason: event.target.value });
              }} />
          </ErpField>
          <div className="flex flex-wrap gap-2">
            <ErpButton label="انصراف" variant="ghost" disabled={pending} onClick={() => setAreaDraft(null)} />
            <ErpButton label="تأیید و صدور جایگزین" icon={FaFileInvoice}
              disabled={pending || issueBlocked || !/^\d{1,2}(?:\.\d{1,6})?$/.test(areaDraft.widthCm) ||
                Number(areaDraft.widthCm) <= 0 || areaDraft.reason.trim().length < 3}
              onClick={() => void run(async () => {
                areaRequestKey.current ||= crypto.randomUUID();
                await api.post(`${base}/${encodeURIComponent(areaReplacement.invoiceId)}/area-replacement`, {
                  ...areaDraft, queueTurnId, reason: areaDraft.reason.trim(), idempotencyKey: areaRequestKey.current,
                });
                areaRequestKey.current = null;
                setAreaDraft(null);
                await onVoided?.();
              })} />
          </div>
        </ErpCard>
      )}
      {recovery && recoveryDraft?.waybillId === recovery.waybillId && (
        <div className="space-y-3">
          <p>اسناد جدید برای همین بارگیری صادر می‌شوند. بارنامه <bdi>{recovery.waybillNumber}</bdi> و فاکتور <bdi>{recovery.invoiceNumber}</bdi> در سوابق ابطال می‌مانند.</p>
          <ErpField label="دلیل صدور مجدد" required>
            <ErpTextarea autoFocus value={recoveryDraft.reason} maxLength={2000} disabled={pending}
              onChange={event => setRecoveryDraft({ waybillId: recovery.waybillId, reason: event.target.value })} />
          </ErpField>
          <div className="flex flex-wrap gap-2">
            <ErpButton label="تأیید و صدور مجدد" disabled={pending || issueBlocked || recoveryDraft.reason.trim().length < 3}
              onClick={() => void run(async () => {
                await onIssueAll?.({ waybillId: recovery.waybillId, invoiceId: recovery.invoiceId, reason: recoveryDraft.reason.trim() });
                setRecoveryDraft(null);
              }, false)} />
            <ErpButton label="انصراف" variant="ghost" disabled={pending} onClick={() => setRecoveryDraft(null)} />
          </div>
        </div>
      )}
      {error && <ErpInlineState kind="error" title={error} />}
      {!recovery && documentBlockReason && <ErpInlineState kind="stale" title={documentBlockReason} />}
      {!data && !error && <ErpLoading />}
      {!recovery && data?.blockedReason && (
        <ErpInlineState kind="stale" title={data.blockedReason} />
      )}
      {data?.invoices.length === 0 && (
        <p className="text-sm sds-text-secondary">فاکتور فروش صادر نشده است.</p>
      )}
      {data?.invoices.map((invoice) => (
        <div
          key={invoice.id}
          className="space-y-2 border-t border-[var(--sds-border-subtle)] pt-3"
        >
          <p>
            فاکتور{" "}
            {invoice.number.replace(/\d/g, (n) => "۰۱۲۳۴۵۶۷۸۹"[Number(n)])} ·{" "}
            {invoice.status === "ISSUED"
              ? "صادرشده"
              : invoice.status === "VOIDED"
                ? "باطل‌شده"
                : "نامعتبر؛ ابطال ثبت نشده است"}
            <DispatchIssueTime issuedAt={invoice.issuedAt} />
          </p>
          {invoice.status !== "ISSUED" && (
            <p className="text-sm sds-text-secondary">
              {invoice.voidReason || invoice.invalidReason}
            </p>
          )}
          {invoice.buyerConfirmation && (
            <div className="space-y-1 text-sm sds-text-secondary">
              <p>{buyerConfirmationPresentation({
                ...invoice.buyerConfirmation, hasDiscrepancy: Boolean(invoice.buyerConfirmation.discrepancy),
              }).label}</p>
              {invoice.buyerConfirmation.discrepancy && <p className="break-words">{invoice.buyerConfirmation.discrepancy}</p>}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <ErpButton
              label="مشاهده فاکتور" icon={FaEye}
              variant="outline"
              disabled={pending}
              onClick={() => void file(invoice, false)}
            />
            <ErpButton
              label="دانلود فاکتور" icon={FaDownload}
              variant="soft"
              disabled={pending}
              onClick={() => void file(invoice, true)}
            />
            {canManage && workspace === "accounting" && invoice.queueTurnId &&
              <TripReservation url={`${base}/${invoice.id}/reservation`} number={invoice.number} />}
            {canManage && workspace === "accounting" && invoice.status === "ISSUED" && invoice.buyerConfirmation &&
              !invoice.buyerConfirmation.decidedAt && !invoice.buyerConfirmation.linkRetired && Date.parse(invoice.buyerConfirmation.linkExpiresAt) > Date.now() && (
                <ErpButton label="ارسال دوبارهٔ کد خریدار" variant="outline" disabled={pending}
                  onClick={() => void run(async () => { await api.post(`${base}/${invoice.id}/buyer-code/resend`); })} />
              )}
            {canManage && workspace === "accounting" && invoice.status === "INVALIDATED" &&
              invalidInvoiceVoid?.invoiceId !== invoice.id && (
                <ErpButton label="ابطال فاکتور نامعتبر" icon={FaBan} variant="outline" tone="danger" disabled={pending}
                  onClick={() => setInvalidInvoiceVoid({ invoiceId: invoice.id, reason: "" })} />
              )}
          </div>
          {canManage && workspace === "accounting" && invoice.status === "INVALIDATED" &&
            invalidInvoiceVoid?.invoiceId === invoice.id && (
              <div className="space-y-3">
                <p>ابطال فقط برای همین فاکتور ثبت می‌شود. بارنامه و مجوز خروج آن حفظ می‌شوند.</p>
                <ErpField label="دلیل ابطال" required>
                  <ErpTextarea autoFocus value={invalidInvoiceVoid.reason} maxLength={2000} disabled={pending}
                    onChange={event => setInvalidInvoiceVoid({ invoiceId: invoice.id, reason: event.target.value })} />
                </ErpField>
                <div className="flex flex-wrap gap-2">
                  <ErpButton label="ثبت ابطال فاکتور فروش" tone="danger" disabled={pending || invalidInvoiceVoid.reason.trim().length < 3}
                    onClick={() => void run(async () => {
                      await api.post(`${base}/${invoice.id}/void`, { reason: invalidInvoiceVoid.reason.trim(), onlyIfInvalidated: true });
                      setInvalidInvoiceVoid(null);
                      await onVoided?.();
                    })} />
                  <ErpButton label="انصراف" variant="ghost" disabled={pending} onClick={() => setInvalidInvoiceVoid(null)} />
                </div>
              </div>
            )}
        </div>
      ))}
    </ErpCard>
  );
}
