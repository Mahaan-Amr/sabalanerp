import { InquiryButton } from "@/app/components/design";
import Link from "next/link";
import { LogOut } from "lucide-react";
import { logoutAction } from "./actions";
import { requireAdmin } from "@/lib/auth";

export async function AdminShell({ children }: { children: React.ReactNode }) {
  const session = await requireAdmin();

  return (
    <main className="mx-auto min-h-[calc(100svh-4rem)] w-full max-w-6xl px-4 py-5 sm:px-6 lg:px-8">
      <header className="mb-6 flex flex-col gap-4 border-b border-[var(--inquiry-border-default)] pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm text-[var(--inquiry-accent)]">پنل مدیریت</p>
          <h1 className="mt-1 text-2xl font-bold text-[var(--inquiry-text-primary)]">استعلام قیمت سبلان</h1>
          <p className="mt-1 text-xs text-[var(--inquiry-text-muted)]">{session.email}</p>
        </div>
        <nav className="flex flex-wrap items-center gap-2 text-sm">
          <Link
            className="inquiry-action inquiry-action-outline"
            href="/"
          >
            صفحه استعلام
          </Link>
          <Link
            className="inquiry-action inquiry-action-outline"
            href="/admin"
          >
            محصولات
          </Link>
          <Link
            className="inquiry-action inquiry-action-outline"
            href="/admin/users"
          >
            کاربران
          </Link>
          <Link
            className="inquiry-action inquiry-action-outline"
            href="/admin/import"
          >
            اکسل/CSV
          </Link>
          <form action={logoutAction}>
            <InquiryButton variant="danger" className="gap-2">
              <LogOut className="size-4" />
              خروج
            </InquiryButton>
          </form>
        </nav>
      </header>
      {children}
    </main>
  );
}
