import { InquiryButton, InquiryInput } from "@/app/components/design";
import type { User } from "@prisma/client";

type UserFormProps = {
  user?: User;
  action: (formData: FormData) => Promise<void>;
  error?: string;
};

export function UserForm({ user, action, error }: UserFormProps) {
  return (
    <form action={action} className="inquiry-card grid gap-4 p-4">
      {error ? (
        <p className="inquiry-message inquiry-message-danger p-3 text-sm">
          {error}
        </p>
      ) : null}
      <label className="grid gap-2 text-sm text-[var(--inquiry-text-secondary)]">
        نام کاربری
        <InquiryInput
          name="username"
          required
          minLength={3}
          maxLength={50}
          defaultValue={user?.username}
          autoComplete="username"
          className="w-full"
        />
      </label>
      <label className="grid gap-2 text-sm text-[var(--inquiry-text-secondary)]">
        {user ? "رمز عبور جدید" : "رمز عبور"}
        <InquiryInput
          name="password"
          type="password"
          required={!user}
          minLength={user ? undefined : 8}
          autoComplete="new-password"
          placeholder={user ? "برای حفظ رمز فعلی خالی بگذارید" : undefined}
          className="w-full placeholder:text-[var(--inquiry-text-muted)]"
        />
      </label>
      <InquiryButton variant="solid">
        ذخیره کاربر
      </InquiryButton>
    </form>
  );
}
