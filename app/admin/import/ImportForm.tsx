"use client";

import { InquiryButton, InquiryInput } from "@/app/components/design";
import { useActionState } from "react";
import { importProductsAction } from "@/app/admin/actions";

export function ImportForm() {
  const [state, formAction, pending] = useActionState(importProductsAction, {});

  return (
    <form action={formAction} className="inquiry-card grid gap-4 p-4">
      <label className="grid gap-2 text-sm text-[var(--inquiry-text-secondary)]">
        فایل اکسل یا CSV
        <InquiryInput
          name="file"
          type="file"
          accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
          required
          className="w-full py-3"
        />
      </label>
      {state.message ? (
        <p
          className={
            state.ok
              ? "whitespace-pre-line inquiry-message inquiry-message-success p-3 text-sm leading-7 text-[var(--inquiry-accent)]"
              : "whitespace-pre-line inquiry-message inquiry-message-danger p-3 text-sm leading-7 text-[var(--inquiry-danger)]"
          }
        >
          {state.message}
        </p>
      ) : null}
      <InquiryButton
        disabled={pending}
        variant="solid"
      >
        {pending ? "در حال وارد کردن..." : "وارد کردن محصولات"}
      </InquiryButton>
    </form>
  );
}
