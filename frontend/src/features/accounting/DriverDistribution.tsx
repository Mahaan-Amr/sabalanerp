"use client";

import { useEffect, useState } from "react";
import { toPersianDigits } from "@/lib/numberFormat";
import { FaCheck } from "react-icons/fa";
import { ErpButton, ErpEmptyState, ErpField, ErpFieldView, ErpFilters, ErpInlineState, ErpInput, ErpListContent, ErpLoading, ErpSheet,
  type ErpColumn } from "@/components/erp";
import { userFacingError } from "@/features/dispatch/userFacingError";
import type { useActorScopedHttp } from "@/hooks/useActorScopedHttp";

const confirmationLabels = {
  HISTORICAL_MANAGEMENT: "تأیید تاریخی به اعلام مدیریت",
  EXIT_AUTHORIZATION: "مجوز خروج",
  PAPER: "رسید کاغذی",
  SMS: "کد پیامکی",
} as const;

type Departure = {
  id: string;
  visitKey: string; loadingId: string;
  driverName: string | null;
  customerName: string | null;
  projectName: string | null;
  occurredAt: string;
  salesInvoiceNumber: string | null;
  buyerConfirmed: boolean;
  buyerConfirmationSource?: keyof typeof confirmationLabels | null;
  returned: boolean;
  receiptId: string | null;
};

type DistributionPage = { rows: Departure[]; nextCursor: string | null };
type ReadState = { data: DistributionPage; error?: never } | { data?: never; error: string };

const exitTime = new Intl.DateTimeFormat("fa-IR", { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Tehran" });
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
  { id: "invoice", header: "شماره فاکتور فروش", cell: row => row.salesInvoiceNumber ? toPersianDigits(row.salesInvoiceNumber) : placeholder },
  { id: "confirmed", header: "تأیید خریدار", align: "center", cell: row =>
    row.buyerConfirmed ? <span className="inline-flex items-center gap-1">
      <ResultMark marked label="تأیید خریدار" />
      {row.buyerConfirmationSource && confirmationLabels[row.buyerConfirmationSource]}
    </span> : row.returned ? placeholder : "در انتظار تأیید" },
  { id: "returned", header: "برگشت خورده", align: "center", cell: row =>
    <ResultMark marked={row.returned} label="برگشت خورده" /> },
];

const deliveryLabels = {
  PENDING: "در صف ارسال",
  SENDING: "در حال ارسال",
  SENT: "ارسال شده",
  RETRY: "در انتظار تلاش دوباره",
  UNKNOWN: "نتیجهٔ ارسال نامشخص",
  NEEDS_ATTENTION: "نیازمند پیگیری",
  EXPIRED: "کد منقضی شده",
} as const;

type RecoveryDetail = {
  confirmationSource: keyof typeof confirmationLabels | null;
  confirmedAt: string | null;
  confirmedByName: string | null;
  status: "PENDING" | "CONFIRMED" | "RETURNED";
  confirmationPhone: string | null;
  deliveryStatus: keyof typeof deliveryLabels | null;
  recoveries: {
    generation: number;
    action: "RESEND" | "CORRECT_PHONE";
    previousPhone: string | null;
    phoneNumber: string | null;
    createdAt: string;
  }[];
};

function DeliveryRecovery({ api, receiptId, departure, onClose }: {
  api: ReturnType<typeof useActorScopedHttp>;
  receiptId: string;
  departure: Departure;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<RecoveryDetail>();
  const [refresh, setRefresh] = useState(0);
  const [phone, setPhone] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [phoneError, setPhoneError] = useState("");
  const [notice, setNotice] = useState("");
  const path = `/accounting/driver-distribution/${encodeURIComponent(receiptId)}`;

  useEffect(() => {
    const request = new AbortController();
    api.get<{ data: RecoveryDetail }>(path, { signal: request.signal }).then(({ data }) => {
      if (!request.signal.aborted) setDetail(data.data);
    }).catch((failure: unknown) => {
      if (request.signal.aborted) return;
      setDetail(undefined);
      setError(userFacingError(failure, "جزئیات رسید در دسترس نیست."));
    });
    return () => request.abort();
  }, [api, path, refresh]);

  const submit = async (action: "resend" | "correct-phone") => {
    if (pending || detail?.status !== "PENDING") return;
    setError("");
    setPhoneError("");
    setNotice("");
    setPending(true);
    try {
      const { data } = await api.post<{ data: { status: "PENDING" | "NEEDS_ATTENTION" } }>(
        `${path}/${action}`, action === "correct-phone" ? { phoneNumber: phone.trim() } : {},
      );
      setPhone("");
      setDetail(undefined);
      setRefresh(current => current + 1);
      if (data.data.status === "PENDING") setNotice("پیامک در صف ارسال قرار گرفت.");
      else setError("ارسال پیامک نیاز به پیگیری دارد.");
    } catch (failure) {
      const status = (failure as { response?: { status?: number } })?.response?.status;
      const message = userFacingError(failure, "ارسال کد انجام نشد.");
      if (action === "correct-phone" && status === 400) setPhoneError(message);
      else setError(message);
      if (status === 401 || status === 403 || status === 404 || status === 409) {
        setDetail(undefined);
        setRefresh(current => current + 1);
      }
    } finally {
      setPending(false);
    }
  };

  return <ErpSheet open title="جزئیات رسید تحویل" presentation="modal" pending={pending} onClose={onClose}>
    <div className="space-y-4">
      <ErpFieldView label="راننده" value={departure.driverName ?? placeholder} />
      <ErpFieldView label="زمان خروج" value={exitTime.format(new Date(departure.occurredAt))} />
      {error && <ErpInlineState kind="error" title={error} />}
      {notice && <ErpInlineState kind="success" title={notice} />}
      {!detail && !error && <ErpLoading />}
      {detail && <>
        {detail.status === "CONFIRMED" && detail.confirmationSource && <>
          <ErpFieldView label="روش تأیید" value={confirmationLabels[detail.confirmationSource]} />
          <ErpFieldView label="ثبت‌کننده" value={detail.confirmedByName || (detail.confirmationSource === "SMS" ? "صفحهٔ عمومی راننده" : placeholder)} />
          <ErpFieldView label="زمان تأیید" value={detail.confirmedAt ? exitTime.format(new Date(detail.confirmedAt)) : placeholder} />
        </>}
        <ErpFieldView label="شمارهٔ فعلی خریدار" value={<bdi>{detail.confirmationPhone ?? placeholder}</bdi>} />
        {detail.status === "PENDING" ? <>
          <ErpFieldView label="وضعیت کد" value={detail.deliveryStatus ? deliveryLabels[detail.deliveryStatus] : "بدون کد فعال"} />
          <ErpButton label="ارسال کد تازه" variant="outline" disabled={pending || !detail.confirmationPhone}
            onClick={() => submit("resend")} />
          <ErpField label="شمارهٔ تازهٔ خریدار" error={phoneError || undefined} hint="شماره را پیش از ارسال کد با خریدار بررسی کنید.">
            <ErpInput dir="ltr" type="tel" maxLength={40} value={phone} disabled={pending}
              onChange={event => { setPhone(event.target.value); setPhoneError(""); }} />
          </ErpField>
          <ErpButton label="اصلاح شماره و ارسال کد" disabled={pending || !phone.trim()}
            onClick={() => submit("correct-phone")} />
        </> : <ErpFieldView label="نتیجهٔ خروج" value={detail.status === "CONFIRMED" ? "تأیید خریدار" : "برگشت خورده"} />}
        {detail.recoveries.filter(entry => entry.action === "CORRECT_PHONE").map(entry => (
          <ErpFieldView key={entry.generation} label={`اصلاح شماره · ${exitTime.format(new Date(entry.createdAt))}`}
            value={<><bdi>{entry.previousPhone ?? placeholder}</bdi>{" ← "}<bdi>{entry.phoneNumber ?? placeholder}</bdi></>} />
        ))}
      </>}
    </div>
  </ErpSheet>;
}

export default function DriverDistribution({ api, refreshKey }: {
  api: ReturnType<typeof useActorScopedHttp>;
  refreshKey: number;
}) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const [read, setRead] = useState<ReadState>();
  const searchPending = search.trim() !== query;
  const [performance, setPerformance] = useState(false);
  const [totals, setTotals] = useState<Array<{name:string;visits:number;loadings:number}> | null>();
  useEffect(() => {
    setTotals(undefined);
    if (!performance || searchPending) return;
    const request = new AbortController();
    api.get("/accounting/driver-distribution", {
      params: { performance: "1", q: query || undefined, status: status || undefined }, signal: request.signal,
    }).then(({ data }) => {
      if (!request.signal.aborted) setTotals(data.data.performance);
    }).catch(() => { if (!request.signal.aborted) setTotals(null); });
    return () => request.abort();
  }, [api, performance, query, refreshKey, status, searchPending]);
  const [selected, setSelected] = useState<Departure | null>(null);
  const before = cursors[cursors.length - 1];

  useEffect(() => {
    if (!searchPending) return;
    const timer = setTimeout(() => {
      setQuery(search.trim());
      setCursors([]);
    }, 250);
    return () => clearTimeout(timer);
  }, [search, searchPending]);

  useEffect(() => {
    const request = new AbortController();
    setRead(undefined);
    api.get<{ data: DistributionPage }>("/accounting/driver-distribution", {
      params: { before, q: query || undefined, status: status || undefined },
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
  }, [api, before, query, refreshKey, status]);

  const data = searchPending ? undefined : read?.data;
  const next = data?.nextCursor;
  return <>
  <ErpFilters layout="compact" showLabels filters={[
    { id: "departure-search", type: "search", label: "جست‌وجو در توزیع رانندگان", value: search,
      placeholder: "راننده، مشتری، پروژه یا شماره فاکتور", onChange: value => setSearch(value.slice(0, 120)) },
    { id: "departure-status", type: "select", label: "وضعیت تحویل", value: status,
      onChange: value => { setStatus(value); setCursors([]); },
      options: [
        { value: "", label: "همه وضعیت‌ها" },
        { value: "CONFIRMED", label: "تأیید شده" },
        { value: "UNCONFIRMED", label: "تأیید نشده" },
        { value: "RETURNED", label: "برگشت خورده" },
      ] },
  ]} />
  <ErpButton label={performance ? "بستن عملکرد رانندگان" : "عملکرد رانندگان در همهٔ نتایج"} variant="outline"
    onClick={() => setPerformance(current => !current)} />
  {performance && !searchPending && (totals === null ? <ErpInlineState kind="error" title="عملکرد رانندگان دریافت نشد." /> :
    !totals ? <ErpLoading /> : <ErpListContent rows={totals.map((entry,id) => ({...entry,id:String(id)}))}
      rowKey={row => row.id} density="compact" columns={[
        { id:"name",header:"راننده",cell:row => row.name },
        { id:"visits",header:"تعداد مراجعه",cell:row => row.visits.toLocaleString("fa-IR") },
        { id:"loadings",header:"تعداد بارگیری",cell:row => row.loadings.toLocaleString("fa-IR") },
      ]} emptyState={<ErpEmptyState title="عملکردی برای نمایش وجود ندارد." />} />)}
  {data && !searchPending && <p>در این صفحه {new Set(data.rows.map(row => row.visitKey)).size.toLocaleString("fa-IR")} مراجعه و {new Set(data.rows.map(row => row.loadingId)).size.toLocaleString("fa-IR")} بارگیری</p>}
  {!searchPending && read?.error ? <ErpInlineState kind="error" title={read.error} /> : <ErpListContent
    columns={columns}
    rowActionMode="menu"
    rowActions={data?.rows.some(row => row.receiptId) ? row => row.receiptId
      ? [{ label: "جزئیات رسید", onClick: () => setSelected(row) }] : [] : undefined}
    rowKey={row => row.id}
    rows={data?.rows ?? []}
    isLoading={!data}
    density="compact"
    emptyState={<ErpEmptyState title={query || status ? "خروجی مطابق جست‌وجو یا فیلتر پیدا نشد." : "خروجی برای نمایش وجود ندارد."} />}
    footer={data && (cursors.length > 0 || next) ? <div className="flex flex-wrap gap-2">
      <ErpButton label="صفحهٔ قبل" variant="outline" disabled={!before}
        onClick={() => setCursors(current => current.slice(0, -1))} />
      <ErpButton label="صفحهٔ بعد" variant="outline" disabled={!next}
        onClick={() => { if (next) setCursors(current => [...current, next]); }} />
    </div> : undefined}
  />}
  {selected?.receiptId && <DeliveryRecovery key={selected.receiptId} api={api} receiptId={selected.receiptId}
    departure={selected} onClose={() => setSelected(null)} />}
  </>;
}
