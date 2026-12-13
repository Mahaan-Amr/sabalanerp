"use client";

import { useEffect, useState } from "react";
import { FaCheck } from "react-icons/fa";
import { ErpButton, ErpEmptyState, ErpInlineState, ErpListContent, type ErpColumn } from "@/components/erp";
import type { useActorScopedHttp } from "@/hooks/useActorScopedHttp";

type Departure = {
  id: string;
  driverName: string | null;
  customerName: string | null;
  projectName: string | null;
  occurredAt: string;
  salesInvoiceNumber: string | null;
  buyerConfirmed: boolean;
  returned: boolean;
};

type DistributionPage = { rows: Departure[]; nextCursor: string | null };
type ReadState = { data: DistributionPage; error?: never } | { data?: never; error: string };

const exitTime = new Intl.DateTimeFormat("fa-IR", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Tehran" });
const placeholder = "—";

function ResultMark({ marked, label }: { marked: boolean; label: string }) {
  return marked
    ? <span role="img" aria-label={label} className="inline-flex text-[var(--sds-success)]"><FaCheck aria-hidden="true" /></span>
    : <span className="sr-only">ثبت نشده</span>;
}

const columns: ErpColumn<Departure>[] = [
  { id: "driver", header: "راننده", cell: row => row.driverName ?? placeholder, mobilePlacement: "header" },
  { id: "customer", header: "مشتری", cell: row => row.customerName ?? placeholder },
  { id: "project", header: "پروژه", cell: row => row.projectName ?? placeholder },
  { id: "occurredAt", header: "زمان خروج", cell: row =>
    <time dateTime={row.occurredAt}>{exitTime.format(new Date(row.occurredAt))}</time> },
  { id: "invoice", header: "شماره فاکتور فروش", cell: row => row.salesInvoiceNumber ?? placeholder },
  { id: "confirmed", header: "تأیید خریدار", align: "center", cell: row =>
    <ResultMark marked={row.buyerConfirmed} label="تأیید خریدار" /> },
  { id: "returned", header: "برگشت خورده", align: "center", cell: row =>
    <ResultMark marked={row.returned} label="برگشت خورده" /> },
];

export default function DriverDistribution({ api }: { api: ReturnType<typeof useActorScopedHttp> }) {
  const [cursors, setCursors] = useState<string[]>([]);
  const [read, setRead] = useState<ReadState>();
  const before = cursors[cursors.length - 1];
  useEffect(() => {
    const request = new AbortController();
    setRead(undefined);
    api.get<{ data: DistributionPage }>("/accounting/driver-distribution", {
      params: before ? { before } : undefined,
      signal: request.signal,
    }).then(({ data }) => {
      if (!request.signal.aborted) setRead({ data: data.data });
    }).catch((error: unknown) => {
      if (request.signal.aborted) return;
      const status = (error as { response?: { status?: number } })?.response?.status;
      setRead({ error: status === 401 || status === 403
        ? "دسترسی به اطلاعات ارسال مجاز نیست."
        : "فهرست توزیع رانندگان دریافت نشد." });
    });
    return () => request.abort();
  }, [api, before]);

  if (read?.error) return <ErpInlineState kind="error" title={read.error} />;

  const data = read?.data;
  const next = data?.nextCursor;
  return <ErpListContent
    columns={columns}
    rowKey={row => row.id}
    rows={data?.rows ?? []}
    isLoading={!data}
    density="compact"
    emptyState={<ErpEmptyState title="خروجی برای نمایش وجود ندارد." />}
    footer={data && (cursors.length > 0 || next) ? <div className="flex flex-wrap gap-2">
      <ErpButton label="صفحهٔ قبل" variant="outline" disabled={!before}
        onClick={() => setCursors(current => current.slice(0, -1))} />
      <ErpButton label="صفحهٔ بعد" variant="outline" disabled={!next}
        onClick={() => { if (next) setCursors(current => [...current, next]); }} />
    </div> : undefined}
  />;
}
