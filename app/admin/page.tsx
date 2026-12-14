import { InquiryButton, InquiryInput } from "@/app/components/design";
import Link from "next/link";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { readProductPage } from "@/lib/productSearch";
import {
  displayDiscountAvailability,
  displayText,
  formatDiscountPercent,
  formatOptionalToman,
  formatPersianDateTime,
} from "@/lib/format";
import { deleteProductAction } from "./actions";
import { AdminShell } from "./AdminShell";

export const dynamic = "force-dynamic";

type AdminPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function AdminPage({ searchParams }: AdminPageProps) {
  const params = await searchParams;
  const qValue = params.q;
  const query = (Array.isArray(qValue) ? qValue[0] : qValue)?.trim() ?? "";

  const { products, next, previous } = await readProductPage(prisma, {
    audience: "admin", query,
    before: typeof params.before === "string" ? params.before : undefined,
    after: typeof params.after === "string" ? params.after : undefined,
  });

  return (
    <AdminShell>
      <section className="grid gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <form className="flex flex-1 gap-2">
            <InquiryInput
              name="q"
              defaultValue={query}
              placeholder="جستجو بر اساس ردیف، نام یا توضیحات..."
              className="w-full px-3 text-[var(--inquiry-text-primary)] outline-none focus:border-[var(--inquiry-focus-ring)]"
            />
            <InquiryButton>
              جستجو
            </InquiryButton>
          </form>
          <Link
            href="/admin/products/new"
            className="inquiry-action inquiry-action-solid gap-2"
          >
            <Plus className="size-4" />
            محصول جدید
          </Link>
        </div>

        <div className="overflow-hidden inquiry-card">
          <div className="hidden grid-cols-[7rem_1.2fr_1fr_1fr_1fr_auto] gap-4 border-b border-[var(--inquiry-border-default)] px-4 py-3 text-sm text-[var(--inquiry-text-muted)] xl:grid">
            <span>ردیف</span>
            <span>محصول</span>
            <span>قیمت اعلامی</span>
            <span>قیمت کف</span>
            <span>تخفیف</span>
            <span>عملیات</span>
          </div>
          {products.length ? (
            <div className="divide-y divide-[var(--inquiry-border-default)]">
              {products.map((product) => (
                <article
                  key={product.id}
                  className="grid gap-3 px-4 py-4 xl:grid-cols-[7rem_1.2fr_1fr_1fr_1fr_auto] xl:items-center"
                >
                  <div className="text-sm font-semibold text-[var(--inquiry-accent)]">{product.rowNumber}</div>
                  <div>
                    <h2 className="font-semibold text-[var(--inquiry-text-primary)]">{product.name}</h2>
                    <p className="mt-1 line-clamp-2 text-sm leading-6 text-[var(--inquiry-text-muted)]">
                      {displayText(product.description)}
                    </p>
                    <div className="mt-2 grid gap-1 text-xs text-[var(--inquiry-text-muted)] xl:hidden">
                      <span>قیمت اعلامی: {formatOptionalToman(product.finalPrice)}</span>
                      <span>قیمت کف: {formatOptionalToman(product.listPrice)}</span>
                      <span>
                        امکان تخفیف: {displayDiscountAvailability(product.discountAvailability)} / اخرین درصد:{" "}
                        {formatDiscountPercent(product.lastDiscountPercent)}
                      </span>
                      <time dateTime={product.updatedAt.toISOString()}>
                        ویرایش: {formatPersianDateTime(product.updatedAt)}
                      </time>
                    </div>
                  </div>
                  <div className="hidden text-sm font-semibold text-[var(--inquiry-accent)] xl:block">
                    {formatOptionalToman(product.finalPrice)}
                  </div>
                  <div className="hidden text-sm text-[var(--inquiry-text-secondary)] xl:block">
                    {formatOptionalToman(product.listPrice)}
                  </div>
                  <div className="hidden grid gap-1 text-xs text-[var(--inquiry-text-muted)] xl:grid">
                    <span>امکان: {displayDiscountAvailability(product.discountAvailability)}</span>
                    <span>درصد: {formatDiscountPercent(product.lastDiscountPercent)}</span>
                    <time dateTime={product.updatedAt.toISOString()}>
                      ویرایش: {formatPersianDateTime(product.updatedAt)}
                    </time>
                  </div>
                  <div className="flex items-center gap-2">
                    <Link
                      aria-label="ویرایش"
                      href={`/admin/products/${product.id}/edit`}
                      className="inquiry-action inquiry-action-outline"
                    >
                      <Pencil className="size-4" />
                    </Link>
                    <form action={deleteProductAction}>
                      <input type="hidden" name="id" value={product.id} />
                      <InquiryButton
                        aria-label="حذف"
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
            <div className="p-8 text-center text-[var(--inquiry-text-secondary)]">محصولی ثبت نشده است.</div>
          )}
        </div>
        {(previous || next || params.after || params.before) && (
          <nav aria-label="صفحه‌های فهرست محصولات" className="flex items-center gap-4 text-sm text-[var(--inquiry-accent)]">
            {previous && <Link href={{ pathname: "/admin", query: { q: query, before: previous } }}>صفحه قبل</Link>}
            {next && <Link href={{ pathname: "/admin", query: { q: query, after: next } }}>صفحه بعد</Link>}
            {!products.length && <Link href={{ pathname: "/admin", query: { q: query } }}>صفحه اول</Link>}
          </nav>
        )}
      </section>
    </AdminShell>
  );
}
