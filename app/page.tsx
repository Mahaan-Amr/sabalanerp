import { InquiryButton } from "@/app/components/design";
import Link from "next/link";
import { LogOut } from "lucide-react";
import { userLogoutAction } from "@/app/actions";
import { PublicSearchForm } from "@/app/components/PublicSearchForm";
import { LoginForm } from "@/app/login/LoginForm";
import { prisma } from "@/lib/prisma";
import { getUserSession } from "@/lib/auth";
import { readProductPage } from "@/lib/productSearch";
import {
  displayDiscountAvailability,
  formatDiscountPercent,
  formatOptionalToman,
  formatPersianDateTime,
  toSafeInt,
} from "@/lib/format";

export const dynamic = "force-dynamic";

type HomeProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function getParam(
  params: Record<string, string | string[] | undefined>,
  key: string,
) {
  const value = params[key];
  return Array.isArray(value) ? value[0] : value;
}

export default async function Home({ searchParams }: HomeProps) {
  const session = await getUserSession();
  const activeUser = session
    ? await prisma.user.findUnique({
        where: { id: session.userId },
        select: { id: true },
      })
    : null;

  if (!session || !activeUser) {
    return (
      <main className="mx-auto grid min-h-[calc(100svh-4rem)] w-full max-w-md place-items-center px-4 py-8">
        <section className="inquiry-card w-full p-5">
          <p className="text-sm text-[var(--inquiry-accent)]">سامانه استعلام قیمت سبلان</p>
          <h1 className="mt-2 text-2xl font-bold text-[var(--inquiry-text-primary)]">ورود به سامانه</h1>
          <p className="mt-2 text-sm leading-7 text-[var(--inquiry-text-secondary)]">
            نام کاربری و رمز عبوری را وارد کنید که مدیر برای شما ایجاد کرده است.
          </p>
          <div className="mt-6">
            <LoginForm />
          </div>
          <Link
            href="/admin/login"
            className="mt-4 inline-block text-sm text-[var(--inquiry-accent)] hover:text-[var(--inquiry-accent)]"
          >
            ورود مدیر
          </Link>
        </section>
      </main>
    );
  }

  const params = await searchParams;
  const query = getParam(params, "q")?.trim() ?? "";
  const minPrice = toSafeInt(getParam(params, "min"));
  const maxPrice = toSafeInt(getParam(params, "max"));

  const { products } = await readProductPage(prisma, { audience: "public", query, minPrice, maxPrice });

  const hasFilters = query || minPrice !== undefined || maxPrice !== undefined;

  return (
    <main className="mx-auto flex min-h-[calc(100svh-4rem)] w-full max-w-5xl flex-col px-4 py-5 sm:px-6 lg:px-8">
      <header className="mb-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm text-[var(--inquiry-accent)]">سامانه استعلام قیمت</p>
          <h1 className="mt-1 text-2xl font-bold text-[var(--inquiry-text-primary)] sm:text-3xl">
            استعلام قیمت سبلان
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin"
            className="inquiry-action inquiry-action-outline text-sm text-[var(--inquiry-text-secondary)] transition hover:border-[var(--inquiry-focus-ring)] hover:text-[var(--inquiry-text-primary)]"
          >
            ورود مدیر
          </Link>
          <form action={userLogoutAction}>
            <InquiryButton variant="danger" className="gap-2">
              <span>{session.username}</span>
              <LogOut className="size-4" />
              خروج
            </InquiryButton>
          </form>
        </div>
      </header>

      <section className="inquiry-card mb-4 p-3">
        <PublicSearchForm query={query} minPrice={minPrice} maxPrice={maxPrice} />
      </section>

      <section className="flex-1">
        <div className="mb-3 flex items-center justify-between gap-3 text-sm text-[var(--inquiry-text-secondary)]">
          <span>
            {hasFilters
              ? `${products.length.toLocaleString("fa-IR")} نتیجه پیدا شد`
              : "برای شروع، ردیف، نام محصول یا بازه قیمت را وارد کنید"}
          </span>
          {hasFilters ? (
            <Link href="/" className="text-[var(--inquiry-accent)] hover:text-[var(--inquiry-accent)]">
              پاک کردن فیلترها
            </Link>
          ) : null}
        </div>

        {products.length > 0 ? (
          <div className="grid gap-2">
            {products.map((product) => (
              <article
                key={product.id}
                className="inquiry-card px-4 py-3"
              >
                <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <p className="text-sm font-semibold text-[var(--inquiry-accent)]">ردیف {product.rowNumber}</p>
                    <h2 className="mt-1 text-base font-bold leading-7 text-[var(--inquiry-text-primary)] sm:text-lg">
                      {product.name}
                    </h2>
                  </div>
                </div>

                {product.description ? (
                  <p className="mt-1 whitespace-pre-line text-sm leading-7 text-[var(--inquiry-text-secondary)]">
                    {product.description}
                  </p>
                ) : null}

                <dl className="mt-2 grid gap-1 text-sm leading-7 text-[var(--inquiry-text-secondary)]">
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-[var(--inquiry-text-muted)]">قیمت اعلامی:</dt>
                    <dd className="font-semibold text-[var(--inquiry-accent)]">
                      {formatOptionalToman(product.finalPrice)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-[var(--inquiry-text-muted)]">قیمت کف:</dt>
                    <dd className="font-semibold text-[var(--inquiry-text-primary)]">
                      {formatOptionalToman(product.listPrice)}
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[var(--inquiry-text-secondary)]">
                    <span>
                      <span className="text-[var(--inquiry-text-muted)]">امکان تخفیف: </span>
                      <strong className="text-[var(--inquiry-text-primary)]">
                        {displayDiscountAvailability(product.discountAvailability)}
                      </strong>
                    </span>
                    <span>
                      <span className="text-[var(--inquiry-text-muted)]">درصد تخفیف: </span>
                      <strong className="text-[var(--inquiry-text-primary)]">
                        {formatDiscountPercent(product.lastDiscountPercent)}
                      </strong>
                    </span>
                  </div>
                </dl>

                <p className="mt-2 text-xs text-[var(--inquiry-text-muted)]">
                  <span className="text-[var(--inquiry-text-muted)]">آخرین ویرایش: </span>
                  <time dateTime={product.updatedAt.toISOString()}>
                    {formatPersianDateTime(product.updatedAt)}
                  </time>
                </p>
              </article>
            ))}
          </div>
        ) : hasFilters ? (
          <div className="rounded-lg border border-dashed border-[var(--inquiry-border-default)] p-8 text-center text-[var(--inquiry-text-secondary)]">
            محصولی با این مشخصات پیدا نشد.
          </div>
        ) : null}
      </section>
    </main>
  );
}
