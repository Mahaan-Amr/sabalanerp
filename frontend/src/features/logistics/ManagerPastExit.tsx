"use client";

import { useEffect, useRef, useState } from "react";
import { ErpAdaptiveSelect, ErpButton, ErpCheckbox, ErpField, ErpGlassDropdowns, ErpInlineState, ErpInput, ErpLoading,
  ErpPersianDateField, ErpSheet, ErpTextarea } from "@/components/erp";
import { useActorScopedHttp } from "@/hooks/useActorScopedHttp";
import { userFacingError } from "@/features/dispatch/userFacingError";
import { normalizeDigits } from "@/lib/numberFormat";

type CurrentExitAuthorization = { id: string; dispatchNumber: string };

type Waybill = { id: string; number: string; issuedAt: string; voidedAt: string | null; driverName: string;
  pickup?: boolean; deliveryReceiptsEffectiveAt?: string | null };
const displayTime = (time: string) => new Intl.DateTimeFormat("fa-IR", {
  timeZone: "Asia/Tehran", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
}).format(new Date(time));

export default function ManagerPastExit({ actorId, loadingId, finalized, onRecorded }: {
  actorId: string; loadingId: string; finalized: boolean; onRecorded: () => void;
}) {
  const api = useActorScopedHttp(actorId);
  const requestInProgress = useRef(false);
  const [current, setCurrent] = useState<CurrentExitAuthorization[]>([]);
  const [currentExit, setCurrentExit] = useState<CurrentExitAuthorization | null>(null);
  const [currentError, setCurrentError] = useState("");
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [waybills, setWaybills] = useState<Waybill[]>([]);
  const [waybillId, setWaybillId] = useState("");
  const [time, setTime] = useState("");
  const [seconds, setSeconds] = useState("");
  const [explanation, setExplanation] = useState("");
  const [notifyBuyer, setNotifyBuyer] = useState(false);
  const loadingPath = `/logistics/loadings/${encodeURIComponent(loadingId)}`;
  const path = `${loadingPath}/past-exit`;
  useEffect(() => {
    if (!finalized) return;
    const controller = new AbortController();
    api.get<{ data: CurrentExitAuthorization[] }>(`${loadingPath}/current-exit-authorizations`, { signal: controller.signal })
      .then(({ data }) => setCurrent(data.data))
      .catch(() => { if (!controller.signal.aborted) setCurrent([]); });
    return () => controller.abort();
  }, [api, finalized, loadingPath]);
  const [wholeSeconds, fraction] = seconds.split(".");
  const timestampSeconds = `${wholeSeconds.padStart(2, "0")}.${(fraction ?? "").padEnd(3, "0")}`;
  const occurredAt = new Date(`${time}:${timestampSeconds}+03:30`);
  const options = time ? waybills.filter(waybill =>
    occurredAt.getTime() >= Date.parse(waybill.issuedAt) && (!waybill.voidedAt || occurredAt.getTime() < Date.parse(waybill.voidedAt))) : [];

  const selectedWaybill = options.find(waybill => waybill.id === waybillId);
  const effectiveAt = waybills[0]?.deliveryReceiptsEffectiveAt;
  const cutoff = effectiveAt ? Date.parse(effectiveAt) : Infinity;
  const buyerLinksRetired = Date.now() >= cutoff;
  const sendDeliveryCode = !selectedWaybill?.pickup && occurredAt.getTime() >= cutoff;
  const canNotify = !buyerLinksRetired || Boolean(selectedWaybill && (selectedWaybill.pickup || sendDeliveryCode));

  async function begin() {
    setOpen(true);
    setPending(true);
    setError("");
    setTime("");
    setSeconds("");
    setWaybillId("");
    setExplanation("");
    setNotifyBuyer(false);
    setWaybills([]);
    try {
      const response = await api.get<{ data: Waybill[] }>(path);
      setWaybills(response.data.data);
    } catch (error) {
      setError(userFacingError(error, "بارنامه‌های این بارگیری دریافت نشد."));
    } finally {
      setPending(false);
    }
  }

  async function submit() {
    if (requestInProgress.current || !selectedWaybill) return;
    requestInProgress.current = true;
    setSaving(true);
    setError("");
    try {
      await api.post(path, { waybillId, occurredAt: occurredAt.toISOString(), explanation, notifyBuyer: canNotify && notifyBuyer });
      setOpen(false);
      onRecorded();
    } catch (error) {
      setError(userFacingError(error, "ثبت خروج انجام نشد."));
    } finally {
      requestInProgress.current = false;
      setSaving(false);
    }
  }

  async function submitCurrent() {
    if (!currentExit || requestInProgress.current) return;
    requestInProgress.current = true;
    setSaving(true);
    setCurrentError("");
    try {
      const intent = crypto.randomUUID();
      await api.post(`/security/exit-desk/authorizations/${encodeURIComponent(currentExit.id)}/exit`, {}, {
        headers: { "Idempotency-Key": intent, "X-Correlation-ID": intent },
      });
      setCurrentExit(null);
      onRecorded();
    } catch (error) {
      setCurrentError(userFacingError(error, "ثبت خروج خودرو انجام نشد."));
    } finally {
      requestInProgress.current = false;
      setSaving(false);
    }
  }

  return <>
    {current.map(item => <ErpButton key={item.id} label={`ثبت خروج بارنامهٔ ${item.dispatchNumber}`} tone="success"
      onClick={() => { setCurrentExit(item); setCurrentError(""); }} />)}
    <ErpSheet open={Boolean(currentExit)} onClose={() => setCurrentExit(null)} pending={saving} appearance="form" presentation="modal"
      title="ثبت خروج خودرو" footer={<div className="flex flex-wrap justify-end gap-2">
        <ErpButton label="انصراف" variant="ghost" disabled={saving} onClick={() => setCurrentExit(null)} />
        <ErpButton label="تأیید خروج" tone="success" disabled={saving} onClick={() => void submitCurrent()} />
      </div>}>
      {currentError && <ErpInlineState kind="error" title={currentError} />}
      <p className="text-sm">خروج بارنامهٔ {currentExit?.dispatchNumber} با زمان فعلی ثبت می‌شود.</p>
    </ErpSheet>
    <ErpButton label="ثبت خروج انجام‌شده" variant="outline" onClick={() => void begin()} />
    <ErpSheet open={open} onClose={() => setOpen(false)} pending={pending || saving} appearance="form" presentation="modal"
      title="ثبت خروج انجام‌شده" footer={<div className="flex flex-wrap justify-end gap-2">
        <ErpButton label="انصراف" variant="ghost" disabled={saving} onClick={() => setOpen(false)} />
        <ErpButton label="ثبت خروج" tone="success" disabled={pending || saving || !options.some(item => item.id === waybillId)}
          onClick={() => void submit()} />
      </div>}>
      <ErpGlassDropdowns>
        <div className="space-y-4">
          {error && <ErpInlineState kind="error" title={error} />}
          {pending ? <ErpLoading /> : waybills.length ? <>
            <ErpPersianDateField label="تاریخ و ساعت واقعی خروج (تهران)" valueFormat="local-datetime" value={time} required
              disableFutureDates onChange={value => { setTime(value); setWaybillId(""); }} />
            {time && <ErpField label="ثانیه (اختیاری)" hint="می‌توانید تا سه رقم اعشار وارد کنید.">
              <ErpInput inputMode="decimal" value={seconds} onChange={(event) => {
                const next = normalizeDigits(event.target.value).replace("٫", ".");
                if (/^(?:\d{0,2}|\d{1,2}\.\d{0,3})$/.test(next) && Number(next) < 60) { setSeconds(next); setWaybillId(""); }
              }} />
            </ErpField>}
            {time && (options.length ? <ErpField label="بارنامهٔ معتبر در زمان خروج" required>
              <ErpAdaptiveSelect label="بارنامهٔ معتبر در زمان خروج" value={waybillId} onValueChange={setWaybillId}>
                <option value="">انتخاب بارنامه</option>
                {options.map(item => <option key={item.id} value={item.id}>
                  {`${item.number} · ${item.driverName} · صدور ${displayTime(item.issuedAt)}`}
                </option>)}
              </ErpAdaptiveSelect>
            </ErpField> : <ErpInlineState kind="stale" title="در زمان واردشده بارنامهٔ معتبری پیدا نشد." />)}
            <ErpField label="توضیح (اختیاری)">
              <ErpTextarea rows={2} maxLength={2000} value={explanation} onChange={event => setExplanation(event.target.value)} />
            </ErpField>
            {canNotify && <ErpCheckbox label={sendDeliveryCode ? "ارسال کد تحویل به خریدار"
              : buyerLinksRetired ? "ارسال پیامک خروج به خریدار" : "ارسال پیامک تأیید دریافت به خریدار"}
              checked={notifyBuyer} onChange={event => setNotifyBuyer(event.target.checked)} />}
          </> : !error && <ErpInlineState kind="stale" title="بارنامه‌ای برای ثبت خروج انجام‌شده پیدا نشد." guidance="صدور بارنامه برای همین بارگیری را بررسی کنید و فهرست را دوباره بخوانید." action={{label:"به‌روزرسانی بارنامه‌ها",onClick:()=>void begin()}} />}
        </div>
      </ErpGlassDropdowns>
    </ErpSheet>
  </>;
}
