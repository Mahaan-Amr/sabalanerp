"use client";

import { useEffect, useState } from "react";
import { ErpBadge, ErpButton, ErpField, ErpFieldView, ErpTextarea, ErpInlineState, ErpInput, ErpSheet } from "@/components/erp";
import { userFacingError } from "@/features/dispatch/userFacingError";
import { toPersianDigits } from "@/lib/numberFormat";
import type { createSecurityAPI } from "@/lib/api";

function ReceiptDocuments({ receipt }: { receipt: GuardDeliveryReceipt }) {
  if (!receipt.waybillNumber) return null;
  return <strong className="block w-full text-sm">
    بارنامه {toPersianDigits(receipt.waybillNumber)}
    {receipt.salesInvoiceNumber && ` · فاکتور فروش ${toPersianDigits(receipt.salesInvoiceNumber)}`}
  </strong>;
}

export type GuardDeliveryReceipt = {
  waybillNumber?: string;
  salesInvoiceNumber?: string;
  receiptId: string;
  exitId: string;
  source: "PHYSICAL" | "MANUAL_OUTAGE";
  occurredAt: string;
  status: "PENDING" | "CONFIRMED" | "RETURNED";
  outcomeVersion: number;
  paperConfirmed?: boolean;
  canCancelPaper?: boolean;
  paperDetails?: {
    driverName: string | null; plate: string | null; customerName: string | null;
    projectName: string | null; invoiceNumber: string | null;
  };
  canViewSentCode?: boolean;
  canReturn: boolean;
  canRecover: boolean;
  canResend?: boolean;
  canReopen: boolean;
  canOverrideAdmission: boolean;
  admissionOverridden: boolean;
};

const outcomes = {
  PENDING: { label: "در انتظار تعیین تکلیف", tone: "warning" },
  CONFIRMED: { label: "تأیید خریدار", tone: "success" },
  RETURNED: { label: "برگشت خورده", tone: "info" },
} as const;

const actions = {
  view: {
    title: "کد ارسال‌شده به خریدار",
    label: "نمایش کد",
    description: "مشاهدهٔ کد با نام شما در رویدادهای نوبت ثبت می‌شود. برای ثبت تحویل، تأیید خریدار را بگیرید.",
  },
  "confirm-paper": {
    title: "تأیید رسید کاغذی",
    label: "رسید کاغذی را دریافت و بررسی کردم",
    description: "مشخصات خروج را با رسید تطبیق دهید. در برگشت جزئی، تأیید فقط برای بخش تحویل‌شده است.",
  },
  "cancel-paper": {
    title: "لغو تأیید رسید کاغذی",
    label: "لغو تأیید و بازگشایی خروج",
    description: "خروج دوباره در انتظار تأیید قرار می‌گیرد. کد قبلی تا پایان مهلت اصلی قابل استفاده است.",
  },
  verify: {
    title: "ثبت کد تحویل",
    label: "ثبت رسید",
    description: "",
  },
  resend: {
    title: "ارسال کد تازه",
    label: "ارسال کد",
    description: "شماره را با خریدار بررسی کنید. تغییر شماره فقط برای همین خروج است و با صدور کد تازه، کد قبلی باطل می‌شود.",
  },
  return: {
    title: "ثبت برگشت کامل بار",
    label: "برگشت بار",
    description: "فقط اگر همهٔ بار این خروج برگشته است تأیید کنید. برای پذیرش راننده یا رسیدگی به برگشت جزئی از گردش مرجوعی پروژه استفاده کنید.",
  },
  "override-admission": {
    title: "رفع قفل پذیرش",
    label: "رفع قفل پذیرش",
    description: "مانع پذیرش از همین خروج به‌طور دائمی برداشته می‌شود. نتیجهٔ تحویل همچنان در انتظار تعیین تکلیف می‌ماند.",
  },
  reopen: {
    title: "اصلاح برگشت بار",
    label: "بازگشایی خروج",
    description: "خروج دوباره در انتظار تعیین تکلیف قرار می‌گیرد. پذیرش‌های قبلی و سابقهٔ برگشت حفظ می‌شوند.",
  },
} as const;

const formatTime = (value: string) => new Intl.DateTimeFormat("fa-IR", { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Tehran" }).format(new Date(value));

export default function GuardDeliveryReceipts({ receipts, securityAPI, onChanged }: {
  receipts: GuardDeliveryReceipt[];
  securityAPI: Pick<ReturnType<typeof createSecurityAPI>, "viewSentDeliveryCode" | "changeDeliveryReceipt" | "verifyDeliveryReceipt" | "getDeliveryDestination" | "resendDeliveryReceiptCode">;
  onChanged: () => void;
}) {
  const [selected, setSelected] = useState<{ receipt: GuardDeliveryReceipt; action: keyof typeof actions } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [codeError, setCodeError] = useState("");
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const [revealed, setRevealed] = useState<{ code: string; expiresAt: string } | null>(null);
  useEffect(() => {
    if (!revealed) return;
    const hide = () => setRevealed(null);
    const timer = window.setTimeout(hide, Math.min(30_000, Math.max(0, Date.parse(revealed.expiresAt) - Date.now())));
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [revealed]);
  const [destination, setDestination] = useState<{
    confirmationPhone: string | null; deliveryGeneration: number; outcomeVersion: number;
  } | null>(null);
  const [phone, setPhone] = useState("");
  const normalizedPhone = phone.replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) & 15))
    .replace(/[\s()-]/g, "").replace(/^(?:\+98|0098|98)(?=9\d{9}$)/, "0");
  const validPhone = /^09\d{9}$/.test(normalizedPhone);
  const changed = destination && normalizedPhone !== destination.confirmationPhone;
  const [sent, setSent] = useState(false);
  const [stale, setStale] = useState(false);
  const details = selected ? actions[selected.action] : null;

  const start = async (receipt: GuardDeliveryReceipt, action: keyof typeof actions) => {
    setError("");
    setCodeError("");
    setStale(false);
    setCode("");
    setReason("");
    setRevealed(null);
    setSent(false);
    setDestination(null);
    setPhone("");
    setSelected({ receipt, action });
    if (action !== "resend") return;
    setPending(true);
    try {
      const { data } = await securityAPI.getDeliveryDestination(receipt.receiptId);
      setDestination(data.data);
      setPhone(data.data.confirmationPhone ?? "");
    } catch (failure) {
      setError(userFacingError(failure, "دریافت شمارهٔ خریدار انجام نشد. پنجره را دوباره باز کنید."));
      setStale(true);
    } finally {
      setPending(false);
    }
  };

  const submit = async () => {
    if (!selected || pending || stale) return;
    const { receipt, action } = selected;
    setError("");
    setCodeError("");
    setPending(true);
    try {
      if (action === "view") {
        const { data } = await securityAPI.viewSentDeliveryCode(receipt.receiptId);
        if (!document.hidden) setRevealed(data.data);
        return;
      }
      if (action === "resend") {
        if (!destination || !validPhone || sent) return;
        const { data } = await securityAPI.resendDeliveryReceiptCode(receipt.receiptId, {
          phoneNumber: normalizedPhone, expectedGeneration: destination.deliveryGeneration,
          expectedOutcomeVersion: destination.outcomeVersion,
        });
        setSent(true);
        if (data.data.status === "NEEDS_ATTENTION") setError("ارسال پیامک نیاز به پیگیری دارد.");
        return;
      }
      if (action === "verify") await securityAPI.verifyDeliveryReceipt(receipt.receiptId, code.trim());
      else if (action === "cancel-paper") {
        if (!reason.trim()) return;
        await securityAPI.changeDeliveryReceipt(receipt.receiptId, action, receipt.outcomeVersion, reason.trim());
      } else await securityAPI.changeDeliveryReceipt(receipt.receiptId, action, receipt.outcomeVersion);
      setSelected(null);
      onChanged();
    } catch (failure) {
      const status = (failure as { response?: { status?: number } })?.response?.status;
      const message = userFacingError(failure, action === "view" ? "کد قابل نمایش نیست." : action === "resend" ? "ارسال کد انجام نشد." : "نتیجهٔ خروج ثبت نشد.");
      if (action === "verify" && status === 422) setCodeError(message);
      else setError(message);
      if (status === 409) setStale(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      {receipts.map(receipt => (
        <div key={receipt.receiptId} className="mt-2 flex flex-wrap items-center gap-2">
          <ReceiptDocuments receipt={receipt} />
          <time dateTime={receipt.occurredAt} className="text-sm sds-text-secondary">خروج {formatTime(receipt.occurredAt)}</time>
          <ErpBadge tone={outcomes[receipt.status].tone}>{receipt.paperConfirmed ? "تأیید خریدار با رسید کاغذی" : outcomes[receipt.status].label}</ErpBadge>
          {receipt.canViewSentCode && (
            <ErpButton label="مشاهده کد خریدار" variant="outline" onClick={() => start(receipt, "view")} />
          )}
          {receipt.canRecover && (
            <ErpButton label={actions.verify.title} variant="outline" onClick={() => start(receipt, "verify")} />
          )}
          {receipt.paperDetails && receipt.status === "PENDING" && (
            <ErpButton label={actions["confirm-paper"].title} variant="outline" onClick={() => start(receipt, "confirm-paper")} />
          )}
          {receipt.canCancelPaper && (
            <ErpButton label={actions["cancel-paper"].title} variant="outline" tone="warning" onClick={() => start(receipt, "cancel-paper")} />
          )}
          {(receipt.canResend ?? receipt.canRecover) && (
            <ErpButton label={actions.resend.title} variant="outline" onClick={() => start(receipt, "resend")} />
          )}
          {receipt.canReturn && (
            <ErpButton label={actions.return.label} variant="outline" tone="warning"
              onClick={() => start(receipt, "return")} />
          )}
          {receipt.admissionOverridden && <ErpBadge tone="info">قفل پذیرش رفع شده</ErpBadge>}
          {receipt.canOverrideAdmission && (
            <ErpButton label={actions["override-admission"].label} variant="outline" tone="warning"
              onClick={() => start(receipt, "override-admission")} />
          )}
          {receipt.canReopen && (
            <ErpButton label={actions.reopen.title} variant="outline" tone="warning"
              onClick={() => start(receipt, "reopen")} />
          )}
        </div>
      ))}
      <ErpSheet open={Boolean(selected)} title={details?.title} presentation="modal" pending={pending}
        onClose={() => {
          setRevealed(null);
          setSelected(null);
          setPhone("");
          setDestination(null);
          if (stale || sent) onChanged();
        }}
        footer={details && !sent && !revealed && (
          <ErpButton label={selected?.action === "resend" && changed ? "اصلاح شماره و ارسال کد" : details.label}
            disabled={pending || stale || (selected?.action === "cancel-paper" && !reason.trim()) || (selected?.action === "resend" && (!destination || !validPhone)) || (selected?.action === "verify" && !/^[0-9۰-۹٠-٩]{6}(?:[0-9۰-۹٠-٩]{2})?$/.test(code.trim()))}
            tone={selected?.action === "confirm-paper" || selected?.action === "view" || selected?.action === "verify" || selected?.action === "resend" ? "primary" : "warning"} onClick={submit} />
        )}>
        {selected && details && (
          <div className="space-y-3">
            <ReceiptDocuments receipt={selected.receipt} />
            <time dateTime={selected.receipt.occurredAt} className="text-sm sds-text-secondary">
              خروج {formatTime(selected.receipt.occurredAt)}
            </time>
            {!sent && details.description && <p className="text-sm sds-text-primary">{details.description}</p>}
            {(selected.action === "confirm-paper" || selected.action === "cancel-paper") && selected.receipt.paperDetails && (
              <div data-sensitive="true" data-support-private="true" className="space-y-2">
                <ErpFieldView label="راننده" value={selected.receipt.paperDetails.driverName || "—"} />
                <ErpFieldView label="پلاک" value={<bdi>{selected.receipt.paperDetails.plate || "—"}</bdi>} />
                <ErpFieldView label="خریدار" value={selected.receipt.paperDetails.customerName || "—"} />
                <ErpFieldView label="پروژه" value={selected.receipt.paperDetails.projectName || "—"} />
                <ErpFieldView label="شماره فاکتور فروش" value={toPersianDigits(selected.receipt.paperDetails.invoiceNumber || "—")} />
              </div>
            )}
            {selected.action === "cancel-paper" && (
              <ErpField label="دلیل لغو تأیید" hint={selected.receipt.admissionOverridden
                ? "رفع قفل مدیریتی قبلی حفظ می‌شود." : "قفل این خروج برای پذیرش‌های بعدی برمی‌گردد."}>
                <ErpTextarea required maxLength={500} disabled={pending || stale} value={reason}
                  onChange={event => setReason(event.target.value)} />
              </ErpField>
            )}
            {selected.action === "resend" && (
              <div data-sensitive="true" data-support-private="true" className="space-y-2">
                {!destination && pending && <p role="status">در حال دریافت شمارهٔ خریدار…</p>}
                {destination && !sent && (
                  <ErpField label="شماره همراه خریدار" error={phone && !validPhone ? "شماره را به صورت ۰۹۱۲۱۲۳۴۵۶۷ وارد کنید." : undefined}>
                    <ErpInput dir="ltr" type="tel" inputMode="tel" autoComplete="off" maxLength={40}
                      value={phone} disabled={pending || stale} onChange={event => setPhone(event.target.value)} />
                  </ErpField>
                )}
                {changed && !sent && destination.confirmationPhone && (
                  <p className="text-sm sds-text-secondary">شمارهٔ قبلی <bdi dir="ltr">{destination.confirmationPhone}</bdi></p>
                )}
                {sent && <p>شمارهٔ مقصد <bdi dir="ltr">{normalizedPhone}</bdi></p>}
              </div>
            )}
            {selected.action === "view" && revealed && (
              <div data-sensitive="true" data-support-private="true" className="space-y-2 text-center">
                <p dir="ltr" className="text-2xl font-bold tracking-widest sds-text-primary">{revealed.code}</p>
                <p className="text-sm sds-text-secondary">اعتبار تا {formatTime(revealed.expiresAt)}</p>
                <ErpButton label="پنهان کردن کد" variant="ghost" onClick={() => setRevealed(null)} />
              </div>
            )}
            {selected.action === "verify" && (
              <ErpField label="کد تحویل" error={codeError || undefined}>
                <ErpInput dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={8}
                  value={code} disabled={pending} onChange={event => { setCode(event.target.value); setCodeError(""); }} />
              </ErpField>
            )}
            {sent && !error && <ErpInlineState kind="success" title="پیامک در صف ارسال قرار گرفت." />}
            {error && <ErpInlineState kind="error" title={error} />}
          </div>
        )}
      </ErpSheet>
    </>
  );
}
