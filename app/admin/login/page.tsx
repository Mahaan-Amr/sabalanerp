import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { LoginForm } from "./LoginForm";

export default async function LoginPage() {
  const session = await getSession();
  if (session) {
    redirect("/admin");
  }

  return (
    <main className="mx-auto grid min-h-[calc(100svh-4rem)] w-full max-w-md place-items-center px-4 py-8">
      <section className="inquiry-card w-full p-5">
        <p className="text-sm text-[var(--inquiry-accent)]">استعلام قیمت سبلان</p>
        <h1 className="mt-2 text-2xl font-bold text-[var(--inquiry-text-primary)]">ورود مدیر</h1>
        <p className="mt-2 text-sm leading-7 text-[var(--inquiry-text-secondary)]">
          برای مدیریت محصولات، اطلاعات مدیر را وارد کنید.
        </p>
        <div className="mt-6">
          <LoginForm />
        </div>
      </section>
    </main>
  );
}
