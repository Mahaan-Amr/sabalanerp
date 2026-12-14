"use client";

import { InquiryButton, InquiryInput } from "@/app/components/design";
import { useActionState } from "react";
import { loginAction } from "@/app/admin/actions";

export function LoginForm() {
  const [state, formAction, pending] = useActionState(loginAction, {});

  return (
    <form action={formAction} className="grid gap-4">
      <label className="grid gap-2 text-sm text-[var(--inquiry-text-secondary)]">
        ایمیل
        <InquiryInput
          name="email"
          type="email"
          required
          className="w-full"
        />
      </label>
      <label className="grid gap-2 text-sm text-[var(--inquiry-text-secondary)]">
        رمز عبور
        <InquiryInput
          name="password"
          type="password"
          required
          className="w-full"
        />
      </label>
      {state.message ? (
        <p className="inquiry-message inquiry-message-danger p-3 text-sm">
          {state.message}
        </p>
      ) : null}
      <InquiryButton
        disabled={pending}
        variant="solid"
      >
        {pending ? "در حال ورود..." : "ورود به پنل"}
      </InquiryButton>
    </form>
  );
}
