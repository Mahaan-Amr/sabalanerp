"use client";
import { useEffect, useState } from "react";
import { ErpButton, ErpInlineState, ErpSection } from "@/components/erp";
import { logisticsAPI } from "@/lib/api";
import { dispatchCaseReference } from "@/features/dispatch-case/dispatchCasePresentation";
import { unitLabels } from "@/app/dashboard/logistics/logistics-ui";
import { loadingQuantityLabel } from "./partnerLoadingWizard";
import { sumLoadingQuantities } from "./loadingQuantity";

export type Visit = {
  id: string; version: number; adding: boolean; open: boolean; confirmed: boolean; manager: boolean;
  discrepancy?: string; bills: string[]; driver: string;
  rows: Array<{ updatedAt: string; id: string; loadingNumber: string; status: string; partnerCaseId: string | null;
    customer: { firstName?: string; lastName?: string; companyName?: string };
    project?: { projectName?: string; address?: string };
    lines: Array<{ name?: string; contract?: string; sourceContractItemId?: string; productRowId: string; quantity: string; unit: string }> }>;
};
export function reviewOf(visit: Visit | null, current?: {id:string; updatedAt:string}) {
  if (!visit) return undefined;
  return { version: visit.version, drafts: Object.fromEntries(visit.rows.filter(row => row.status === "DRAFT")
    .map(row => [row.id, current && row.id === current.id ? current.updatedAt : row.updatedAt])) };
}
export function useLoadingVisit(id?: string, refresh?: unknown) {
  const [visit, setVisit] = useState<Visit | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setVisit(null);
    setFailed(false);
    if (id) logisticsAPI.loadingVisit(id).then(r => {
      if (active) setVisit(r.data.data);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [id, refresh]);
  return { visit, failed };
}
export const addLoadingLabel = "افزودن بارگیری برای همین راننده";
const base = "/dashboard/logistics/loadings";
export function LoadingVisitPanel({ id, review, beforeAdd, readOnly }: {
  id: string; review?: boolean; beforeAdd?: () => Promise<boolean>; readOnly?: boolean;
}) {
  const [refresh, setRefresh] = useState(0);
  const { visit, failed } = useLoadingVisit(id, refresh);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [drivers,setDrivers] = useState<{id:string;firstName:string;lastName:string;vehiclePlate:string}[]>([]);
  const [confirm, setConfirm] = useState("");
  if (failed) return <ErpInlineState kind="error" title="بارگیری‌های مرتبط دریافت نشد." action={{ label: "تلاش دوباره", onClick: () => setRefresh(x => x + 1) }} />;
  if (!visit) return null;
  const { rows, version, adding, manager, confirmed, open } = visit;
  const multiple = rows.length > 1;
  const edit = open && !readOnly;
  const act = async (action: string, targetId?: string, order?: string[]) => {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      if (action === "begin" && beforeAdd && !await beforeAdd()) return;
      const { data } = await logisticsAPI.changeLoadingVisit(id, { action, version, targetId, order });
      if (action === "replace" || action === "order") location.reload();
      else if (action === "begin" || action === "reopen") location.assign(base + "/new?addTo=" + encodeURIComponent(id));
      else if (action === "discard") location.assign(data.data.primary ? base + "/" + data.data.primary : base);
      else { setConfirm(""); setRefresh(x => x + 1); }
    } catch (e: any) { setError(e.response?.data?.error || "تغییر ثبت نشد. بارگیری‌ها را دوباره بررسی کنید."); }
    finally { setPending(false); }
  };
  if (!multiple && !edit) return null;
  const units = new Map<string,string[]>();
  for (const row of rows) for (const line of row.lines) units.set(line.unit, [...(units.get(line.unit) ?? []),line.quantity]);
  return <ErpSection title={multiple ? "بارگیری‌های مرتبط این مراجعه" : "بارگیری راننده"}>
    {visit.discrepancy && <ErpInlineState kind="error" title={visit.discrepancy} />}
    {review && <p>{visit.driver}</p>}
    {error && <ErpInlineState kind="error" title={error} />}
    {multiple && rows.map((row, i) => <details key={row.id} className="py-2">
      <summary className="cursor-pointer">{[dispatchCaseReference(row.loadingNumber), row.customer.companyName ||
        [row.customer.firstName,row.customer.lastName].join(" "), row.project?.projectName || row.project?.address,
        row.status === "DRAFT" ? "پیش‌نویس" : "نهایی‌شده"].filter(Boolean).join(" · ")}</summary>
      {row.lines.map((l,j) => <p key={j}>{[l.contract,l.name,loadingQuantityLabel(l.quantity),unitLabels[l.unit] || l.unit].filter(Boolean).join(" · ")}</p>)}
      <div className="flex flex-wrap gap-2">
        {row.id !== id && <ErpButton label="مشاهده" variant="outline" href={base + "/" + row.id} />}
        {edit && row.status === "DRAFT" && <>
          <ErpButton label="ویرایش" variant="outline" href={base + "/new?draftId=" + row.id} />
          <ErpButton label={confirm === row.id ? "تأیید حذف این پیش‌نویس" : "حذف از بارگیری‌ها"} disabled={pending}
            variant="outline" onClick={() => confirm === row.id ? void act("discard",row.id) : setConfirm(row.id)} />
        </>}
        {edit && !confirmed && i > 0 && <ErpButton label="تحویل زودتر" disabled={pending} variant="outline" onClick={() => {
          const order = rows.map(r => r.id);
          [order[i-1],order[i]] = [order[i],order[i-1]];
          void act("order", undefined, order);
        }} />}
      </div>
    </details>)}
    {review && <p className="py-2">{Array.from(units, ([unit,values]) => loadingQuantityLabel(sumLoadingQuantities(values)) + " " + (unitLabels[unit] || unit)).join(" · ")}</p>}
    {edit && <div className="flex flex-wrap items-center gap-2">
      {!adding && rows.every(r => r.status === "DRAFT") && <>
        <ErpButton label="تغییر رانندهٔ کل بارگیری‌ها" variant="outline" disabled={pending} onClick={async () => {
          try {
            const response = await logisticsAPI.getDrivers();
            setDrivers(response.data.data);
            setConfirm("replace");
          } catch { setError("فهرست رانندگان آماده دریافت نشد."); }
        }} />
        {confirm === "replace" && <div className="flex flex-wrap gap-2">
          {!drivers.length && <span>رانندهٔ جایگزین در صف آماده نیست.</span>}
          {drivers.map(d => <ErpButton key={d.id} disabled={pending} variant="outline"
            label={[d.firstName,d.lastName,d.vehiclePlate].join(" ")} onClick={() => void act("replace",d.id)} />)}
          <ErpButton variant="ghost" label="انصراف" onClick={() => setConfirm("")} />
        </div>}
      </>}
      {adding ? <>
        <ErpInlineState kind="stale" title="در حال افزودن بارگیری" />
        <ErpButton label="ادامه ثبت بارگیری جدید" href={base + "/new?addTo=" + id} />
        <ErpButton label="انصراف از بارگیری جدید" disabled={pending} variant="outline" onClick={() => void act("abort")} />
      </> : !confirmed ? <ErpButton label={addLoadingLabel} disabled={pending} onClick={() => void act("begin")} /> :
        manager && (confirm === "reopen" ? <>
          <ErpInlineState kind="stale" title={`مجوز خروج بارنامه‌های ${visit.bills.join("، ")} باطل می‌شود. اسناد معتبر باقی می‌مانند. حتی در صورت انصراف، تأیید مجدد راننده لازم است.`} />
          <ErpButton label="تأیید و بازگشایی" disabled={pending} onClick={() => void act("reopen")} />
          <ErpButton label="انصراف" variant="outline" onClick={() => setConfirm("")} />
        </> : <ErpButton label="بازگشایی برای افزودن بارگیری" onClick={() => setConfirm("reopen")} />)}
    </div>}
  </ErpSection>;
}
