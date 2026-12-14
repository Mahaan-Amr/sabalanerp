import Link from "next/link";
import { Download, FileSpreadsheet } from "lucide-react";
import { AdminShell } from "../AdminShell";
import { ImportForm } from "./ImportForm";

export default function ImportPage() {
  return (
    <AdminShell>
      <section className="mx-auto grid max-w-3xl gap-5">
        <div>
          <h2 className="text-xl font-bold text-[var(--inquiry-text-primary)]">ورود و خروج اطلاعات محصولات</h2>
          <p className="mt-2 text-sm leading-7 text-[var(--inquiry-text-secondary)]">
            فایل اکسل با قالب سبلان روش اصلی ورود اطلاعات است. CSV هم با ستون‌های انگلیسی پشتیبانی می‌شود.
          </p>
        </div>
        <p className="text-sm leading-7 text-[var(--inquiry-text-muted)]">
          ورود اطلاعات فقط محصول‌ها را ایجاد یا بروزرسانی می‌کند و هیچ محصولی را حذف نمی‌کند. بروزرسانی بر اساس ستون «ردیف» انجام می‌شود.
        </p>
        <div className="inquiry-card p-4">
          <h3 className="font-semibold text-[var(--inquiry-text-primary)]">خروجی و قالب</h3>
          <p className="mt-2 text-sm leading-7 text-[var(--inquiry-text-secondary)]">
            برای ورود اطلاعات بهتر است از قالب اکسل استفاده کنید. خروجی اکسل با همان ستون‌های فارسی قالب ساخته می‌شود.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link
              href="/admin/import/template"
              className="inquiry-action inquiry-action-outline gap-2"
            >
              <FileSpreadsheet className="size-4" />
              دانلود قالب اکسل
            </Link>
            <Link
              href="/admin/import/export/xlsx"
              className="inquiry-action inquiry-action-outline gap-2"
            >
              <Download className="size-4" />
              خروجی اکسل
            </Link>
            <Link
              href="/admin/import/export"
              className="inquiry-action inquiry-action-outline gap-2"
            >
              <Download className="size-4" />
              خروجی CSV
            </Link>
          </div>
        </div>
        <div>
          <h3 className="mb-3 font-semibold text-[var(--inquiry-text-primary)]">وارد کردن</h3>
          <ImportForm />
        </div>
      </section>
    </AdminShell>
  );
}
