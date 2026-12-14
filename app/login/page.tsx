import Link from "next/link";
import { redirect } from "next/navigation";
import { getUserSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { LoginForm } from "./LoginForm";

export default async function LoginPage() {
  const session = await getUserSession();
  if (session) {
    const activeUser = await prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true },
    });
    if (activeUser) {
      redirect("/");
    }
  }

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
