"use client";

import { InquiryButton, InquiryInput } from "@/app/components/design";
import { Search } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { FormEvent, useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { PriceInput } from "./PriceInput";

type PublicSearchFormProps = {
  query: string;
  minPrice?: number;
  maxPrice?: number;
};

const inputClass =
  "w-full px-3 text-[var(--inquiry-text-primary)] outline-none transition placeholder:text-[var(--inquiry-text-muted)] focus:border-[var(--inquiry-focus-ring)]";

export function PublicSearchForm({ query, minPrice, maxPrice }: PublicSearchFormProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();
  const [queryValue, setQueryValue] = useState(query);
  const [minValue, setMinValue] = useState(String(minPrice ?? ""));
  const [maxValue, setMaxValue] = useState(String(maxPrice ?? ""));

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setQueryValue(query);
      setMinValue(String(minPrice ?? ""));
      setMaxValue(String(maxPrice ?? ""));
    }, 0);

    return () => window.clearTimeout(timeout);
  }, [query, minPrice, maxPrice]);

  const targetUrl = useMemo(() => {
    const params = new URLSearchParams();
    const trimmedQuery = queryValue.trim();
    const trimmedMin = minValue.trim();
    const trimmedMax = maxValue.trim();

    if (trimmedQuery) {
      params.set("q", trimmedQuery);
    }
    if (trimmedMin) {
      params.set("min", trimmedMin);
    }
    if (trimmedMax) {
      params.set("max", trimmedMax);
    }

    const queryString = params.toString();
    return queryString ? `${pathname}?${queryString}` : pathname;
  }, [maxValue, minValue, pathname, queryValue]);

  const applySearch = useCallback(() => {
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (currentUrl === targetUrl) {
      return;
    }

    startTransition(() => {
      router.replace(targetUrl, { scroll: false });
    });
  }, [router, targetUrl]);

  useEffect(() => {
    const timeout = window.setTimeout(applySearch, 300);
    return () => window.clearTimeout(timeout);
  }, [applySearch]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    applySearch();
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-2 sm:grid-cols-[1fr_9rem_9rem_auto]">
      <label className="relative block">
        <span className="sr-only">جستجوی محصول</span>
        <Search className="pointer-events-none absolute right-3 top-1/2 size-5 -translate-y-1/2 text-[var(--inquiry-text-muted)]" />
        <InquiryInput
          name="q"
          value={queryValue}
          onChange={(event) => setQueryValue(event.target.value)}
          placeholder="ردیف، نام یا توضیحات محصول را جستجو کنید..."
          className="w-full pr-10 pl-3 text-[var(--inquiry-text-primary)] outline-none transition placeholder:text-[var(--inquiry-text-muted)] focus:border-[var(--inquiry-focus-ring)]"
        />
      </label>
      <PriceInput
        name="min"
        defaultValue={minPrice}
        onValueChange={setMinValue}
        placeholder="حداقل تومان"
        className={inputClass}
      />
      <PriceInput
        name="max"
        defaultValue={maxPrice}
        onValueChange={setMaxValue}
        placeholder="حداکثر تومان"
        className={inputClass}
      />
      <InquiryButton
        disabled={isPending}
        variant="solid"
      >
        جستجو
      </InquiryButton>
    </form>
  );
}
