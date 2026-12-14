"use client";

import { useState } from "react";
import { ErpBadge, ErpButton, ErpField, ErpInlineState, ErpInput, ErpSheet } from "@/components/erp";
import { userFacingError } from "@/features/dispatch/userFacingError";
import type { createSecurityAPI } from "@/lib/api";

export type GuardDeliveryReceipt = {
  receiptId: string;
  exitId: string;
  source: "PHYSICAL" | "MANUAL_OUTAGE";
  occurredAt: string;
  status: "PENDING" | "CONFIRMED" | "RETURNED";
  outcomeVersion: number;
  canReturn: boolean;
  canRecover: boolean;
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
  verify: {
    title: "ثبت رسید تحویل",
    label: "ثبت رسید",
    description: "",
  },
  resend: {
    title: "ارسال کد تازه",
    label: "ارسال کد",
    description: "کد تازه به شمارهٔ فعلی خریدار فرستاده می‌شود و کد قبلی این خروج اعتبارش را از دست می‌دهد.",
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
  securityAPI: Pick<ReturnType<typeof createSecurityAPI>, "changeDeliveryReceipt" | "verifyDeliveryReceipt" | "resendDeliveryReceiptCode">;
  onChanged: () => void;
}) {
  const [selected, setSelected] = useState<{ receipt: GuardDeliveryReceipt; action: keyof typeof actions } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [codeError, setCodeError] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [stale, setStale] = useState(false);
  const details = selected ? actions[selected.action] : null;

  const start = (receipt: GuardDeliveryReceipt, action: keyof typeof actions) => {
    setError("");
    setCodeError("");
    setStale(false);
    setCode("");
    setSent(false);
    setSelected({ receipt, action });
  };

  const submit = async () => {
    if (!selected || pending || stale) return;
    const { receipt, action } = selected;
    setError("");
    setCodeError("");
    setPending(true);
    try {
      if (action === "resend") {
        const { data } = await securityAPI.resendDeliveryReceiptCode(receipt.receiptId);
        setSent(true);
        if (data.data.status === "NEEDS_ATTENTION") setError("ارسال پیامک نیاز به پیگیری دارد.");
        return;
      }
      if (action === "verify") await securityAPI.verifyDeliveryReceipt(receipt.receiptId, code.trim());
      else await securityAPI.changeDeliveryReceipt(receipt.receiptId, action, receipt.outcomeVersion);
      setSelected(null);
      onChanged();
    } catch (failure) {
      const status = (failure as { response?: { status?: number } })?.response?.status;
      const message = userFacingError(failure, "نتیجهٔ خروج ثبت نشد.");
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
          <time dateTime={receipt.occurredAt} className="text-sm sds-text-secondary">خروج {formatTime(receipt.occurredAt)}</time>
          <ErpBadge tone={outcomes[receipt.status].tone}>{outcomes[receipt.status].label}</ErpBadge>
          {receipt.canRecover && (
            <>
              <ErpButton label={actions.verify.title} variant="outline" onClick={() => start(receipt, "verify")} />
              <ErpButton label={actions.resend.title} variant="outline" onClick={() => start(receipt, "resend")} />
            </>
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
          setSelected(null);
          if (stale) onChanged();
        }}
        footer={details && !sent && (
          <ErpButton label={details.label} disabled={pending || stale || (selected?.action === "verify" && !/^[0-9۰-۹٠-٩]{6}(?:[0-9۰-۹٠-٩]{2})?$/.test(code.trim()))}
            tone={selected?.action === "verify" || selected?.action === "resend" ? "primary" : "warning"} onClick={submit} />
        )}>
        {selected && details && (
          <div className="space-y-3">
            <time dateTime={selected.receipt.occurredAt} className="text-sm sds-text-secondary">
              خروج {formatTime(selected.receipt.occurredAt)}
            </time>
            {details.description && <p className="text-sm sds-text-primary">{details.description}</p>}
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
