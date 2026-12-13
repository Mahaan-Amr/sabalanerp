import type { ErpTone } from "@/components/erp";

export type BuyerConfirmationSummary = {
  decidedAt: string | null;
  hasDiscrepancy: boolean;
  linkExpiresAt: string;
  linkRetired?: boolean;
  smsStatus: string;
};

export function buyerConfirmationPresentation(confirmation: BuyerConfirmationSummary, now = Date.now()): {
  label: string;
  tone: ErpTone;
} {
  if (confirmation.decidedAt) return confirmation.hasDiscrepancy
    ? { label: "مغایرت اعلام شده است", tone: "danger" }
    : { label: "خریدار تأیید کرده است", tone: "success" };
  if (confirmation.linkRetired) return { label: "لینک تأیید بسته شده است", tone: "neutral" };
  if (Date.parse(confirmation.linkExpiresAt) <= now) return { label: "مهلت تأیید پایان یافته است", tone: "neutral" };
  if (["UNKNOWN", "NEEDS_ATTENTION"].includes(confirmation.smsStatus)) {
    return { label: "ارسال پیامک نیاز به پیگیری دارد", tone: "warning" };
  }
  return confirmation.smsStatus === "SENT"
    ? { label: "در انتظار تأیید خریدار", tone: "info" }
    : { label: "در انتظار ارسال پیامک", tone: "neutral" };
}
