"use client";

import { useState } from "react";
import { ErpBadge, ErpButton, ErpInlineState, ErpSheet } from "@/components/erp";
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
  canReopen: boolean;
};

const outcomes = {
  PENDING: { label: "در انتظار تعیین تکلیف", tone: "warning" },
  CONFIRMED: { label: "تأیید خریدار", tone: "success" },
  RETURNED: { label: "برگشت خورده", tone: "info" },
} as const;

const actions = {
  return: {
    title: "ثبت برگشت کامل بار",
    label: "برگشت بار",
    description: "فقط اگر همهٔ بار این خروج برگشته است تأیید کنید. برای پذیرش راننده یا رسیدگی به برگشت جزئی از گردش مرجوعی پروژه استفاده کنید.",
  },
  reopen: {
    title: "اصلاح برگشت بار",
    label: "بازگشایی خروج",
    description: "خروج دوباره در انتظار تعیین تکلیف قرار می‌گیرد. پذیرش‌های قبلی و سابقهٔ برگشت حفظ می‌شوند.",
  },
} as const;

const formatTime = (value: string) => new Date(value).toLocaleString("fa-IR");

export default function GuardDeliveryReceipts({ receipts, securityAPI, onChanged }: {
  receipts: GuardDeliveryReceipt[];
  securityAPI: Pick<ReturnType<typeof createSecurityAPI>, "changeDeliveryReceiptReturn">;
  onChanged: () => void;
}) {
  const [selected, setSelected] = useState<{ receipt: GuardDeliveryReceipt; action: keyof typeof actions } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const details = selected ? actions[selected.action] : null;

  const start = (receipt: GuardDeliveryReceipt, action: keyof typeof actions) => {
    setError("");
    setStale(false);
    setSelected({ receipt, action });
  };

  const submit = async () => {
    if (!selected || pending || stale) return;
    const { receipt, action } = selected;
    setError("");
    setPending(true);
    try {
      await securityAPI.changeDeliveryReceiptReturn(receipt.receiptId, action, receipt.outcomeVersion);
      setSelected(null);
      onChanged();
    } catch (failure) {
      setError(userFacingError(failure, "نتیجهٔ خروج ثبت نشد."));
      if ((failure as { response?: { status?: number } })?.response?.status === 409) setStale(true);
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
          {receipt.canReturn && (
            <ErpButton label={actions.return.label} variant="outline" tone="warning"
              onClick={() => start(receipt, "return")} />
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
        footer={details && (
          <ErpButton label={details.label} disabled={pending || stale} tone="warning" onClick={submit} />
        )}>
        {selected && details && (
          <div className="space-y-3">
            <time dateTime={selected.receipt.occurredAt} className="text-sm sds-text-secondary">
              خروج {formatTime(selected.receipt.occurredAt)}
            </time>
            <p className="text-sm sds-text-primary">{details.description}</p>
            {error && <ErpInlineState kind="error" title={error} />}
          </div>
        )}
      </ErpSheet>
    </>
  );
}
