import { InquiryButton } from "@/app/components/design";
import Link from "next/link";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { formatPersianDateTime } from "@/lib/format";
import { AdminShell } from "../AdminShell";
import { deleteUserAction } from "../actions";

export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const users = await prisma.user.findMany({
    orderBy: [{ updatedAt: "desc" }, { username: "asc" }],
  });

  return (
    <AdminShell>
      <section className="grid gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-xl font-bold text-[var(--inquiry-text-primary)]">کاربران استعلام</h2>
            <p className="mt-1 text-sm text-[var(--inquiry-text-muted)]">
              حساب‌های کاربری مجاز برای دسترسی به صفحه استعلام محصولات را مدیریت کنید.
            </p>
          </div>
          <Link
            href="/admin/users/new"
            className="inquiry-action inquiry-action-solid gap-2"
          >
            <Plus className="size-4" />
            کاربر جدید
          </Link>
        </div>

        <div className="overflow-hidden inquiry-card">
          <div className="hidden grid-cols-[1fr_1fr_auto] gap-4 border-b border-[var(--inquiry-border-default)] px-4 py-3 text-sm text-[var(--inquiry-text-muted)] md:grid">
            <span>نام کاربری</span>
            <span>آخرین ویرایش</span>
            <span>عملیات</span>
          </div>
          {users.length ? (
            <div className="divide-y divide-[var(--inquiry-border-default)]">
              {users.map((user) => (
                <article
                  key={user.id}
                  className="grid gap-3 px-4 py-4 md:grid-cols-[1fr_1fr_auto] md:items-center"
                >
                  <div>
                    <h3 className="font-semibold text-[var(--inquiry-text-primary)]">{user.username}</h3>
                    <time
                      dateTime={user.createdAt.toISOString()}
                      className="mt-1 block text-xs text-[var(--inquiry-text-muted)] md:hidden"
                    >
                      ایجاد: {formatPersianDateTime(user.createdAt)}
                    </time>
                  </div>
                  <time
                    dateTime={user.updatedAt.toISOString()}
                    className="text-sm text-[var(--inquiry-text-secondary)]"
                  >
                    {formatPersianDateTime(user.updatedAt)}
                  </time>
                  <div className="flex items-center gap-2">
                    <Link
                      aria-label="ویرایش کاربر"
                      href={`/admin/users/${user.id}/edit`}
                      className="inquiry-action inquiry-action-outline"
                    >
                      <Pencil className="size-4" />
                    </Link>
                    <form action={deleteUserAction}>
                      <input type="hidden" name="id" value={user.id} />
                      <InquiryButton
                        aria-label="حذف کاربر"
                        variant="danger"
                      >
                        <Trash2 className="size-4" />
                      </InquiryButton>
                    </form>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="p-8 text-center text-[var(--inquiry-text-secondary)]">هنوز کاربری برای استعلام ایجاد نشده است.</div>
          )}
        </div>
      </section>
    </AdminShell>
  );
}
