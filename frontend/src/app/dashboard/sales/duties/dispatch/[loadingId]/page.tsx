'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { ErpBadge, ErpButton, ErpDisclosure, ErpField, ErpInlineState, ErpInput, ErpListContent, ErpLoading, ErpPage, ErpSection, ErpSummaryGrid } from '@/components/erp';
import { dispatchCaseReference } from '@/features/dispatch-case/dispatchCasePresentation';
import { userFacingError } from '@/features/dispatch/userFacingError';
import { downloadBlobResponse } from '@/lib/downloadFile';
import { normalizeDigits } from '@/lib/numberFormat';
import api from '@/lib/api';

type DispatchTask = {
  loadingNumber: string;
  canAct: boolean;
  buyerLinksRetired?: boolean;
  contractId: string;
  context: { title: string; customerName: string | null; projectName: string | null; projectAddress: string | null; contractNumbers: string[] };
  invoice: { id: string; number: string; buyer?: { status: 'PENDING' | 'CONFIRMED' | 'DISCREPANCY' | 'EXPIRED' | 'RETIRED'; smsStatus: string;
    resendAvailableAt: string | null } | null } | null;
  parts: Array<{ id: string; queueTurnId?: string; invoice?: DispatchTask['invoice']; source: string; pickupVerified: boolean;
    driverName: string | null; plate: string | null; vehicleType: string | null;
    lines: Array<{ id: string; productName: string | null; contractNumber: string | null; quantity: string; unit: string }>;
    waybills: Array<{ id: string; number: string; exitRecorded: boolean; closed: boolean }> }>;
};

const unitLabels: Record<string, string> = {
  meter: 'متر طول', m: 'متر طول', squareMeter: 'متر مربع', m2: 'متر مربع', sqm: 'متر مربع',
  count: 'عدد', piece: 'عدد', kg: 'کیلوگرم', ton: 'تن',
};
const digitsFa = (value: string) => value.replace(/[0-9]/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
const buyerStatus = { PENDING: 'در انتظار تأیید', CONFIRMED: 'تأیید شده', DISCREPANCY: 'مغایرت ثبت شده', EXPIRED: 'مهلت لینک تمام شده', RETIRED: 'لینک تأیید بسته شده است' };

export default function SellerDispatchTaskPage() {
  const { loadingId } = useParams<{ loadingId: string }>();
  const url = `/accounting/seller-loadings/${encodeURIComponent(loadingId)}`;
  const [task, setTask] = useState<DispatchTask>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pickupSentFor, setPickupSentFor] = useState<string>();
  const [success, setSuccess] = useState('');
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [sessions, setSessions] = useState<Record<string, string>>({});
  const inFlight = useRef(false);
  const load = useCallback(async () => {
    try {
      const { data } = await api.get<{ data: DispatchTask }>(url);
      setTask(data.data);
    } catch (failure: any) {
      setTask(undefined);
      if (failure.response?.status !== 404) throw failure;
    }
  }, [url]);

  useEffect(() => {
    void load().catch(failure => setError(userFacingError(failure, 'وظیفه بارگیری دریافت نشد.'))).finally(() => setLoading(false));
  }, [load]);

  const run = async (work: () => Promise<void>, message?: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(''); setSuccess('');
    try {
      await work();
      if (message) setSuccess(message);
      await load();
    } catch (failure) { setError(userFacingError(failure, 'اقدام بارگیری انجام نشد.')); }
    finally { setBusy(false); inFlight.current = false; }
  };

  const field = (id: string, label = "کد پیامکی راننده") => <ErpField label={label}>
    <ErpInput inputMode="numeric" dir="ltr" autoComplete="one-time-code" disabled={busy}
      value={codes[id] || ''} onChange={event => setCodes(current => ({ ...current,
        [id]: normalizeDigits(event.target.value).replace(/\D/g, '').slice(0, 6) }))} />
  </ErpField>;
  const [selectedTrip, selectTrip] = useState<string>();
  const trip = task?.parts.find(part => part.id === selectedTrip) ?? task?.parts[0];
  const invoice = trip?.invoice ?? task?.invoice;
  const invoiceUrl = invoice && `${url}/invoices/${encodeURIComponent(invoice.id)}`;
  const resendAvailableAt = invoice?.buyer?.resendAvailableAt;
  const resendTime = resendAvailableAt ? Date.parse(resendAvailableAt) : null;
  const [, refreshClock] = useState(0);
  const waitingForResend = resendTime !== null && resendTime > Date.now();
  useEffect(() => {
    if (resendTime === null || resendTime <= Date.now()) return;
    const timer = window.setTimeout(() => refreshClock(Date.now()), resendTime - Date.now() + 50);
    return () => window.clearTimeout(timer);
  }, [resendTime]);
  const openInvoice = (view: boolean) => {
    if (!invoice || !invoiceUrl || inFlight.current) return;
    const tab = view ? window.open('', '_blank') : null;
    if (view && !tab) {
      setError('مرورگر پنجرهٔ فاکتور را مسدود کرد.');
      return;
    }
    if (tab) tab.opener = null;
    void run(async () => {
      try {
        const response = await api.get<Blob>(`${invoiceUrl}/pdf`, { responseType: 'blob' });
        if (tab) {
          const objectUrl = URL.createObjectURL(response.data);
          tab.location.href = objectUrl;
          window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
        } else downloadBlobResponse(response, `dispatch-invoice-${invoice.number}.pdf`);
      } catch (failure) {
        tab?.close();
        throw failure;
      }
    });
  };

  const shipmentContext = task?.context && <ErpSummaryGrid columns={3} items={[
        { label: 'خریدار', value: task.context.customerName || 'ثبت نشده' },
        { label: task.context.projectName ? 'پروژه' : 'پروژه / مقصد تحویل',
          value: task.context.projectName || task.context.projectAddress || 'ثبت نشده',
          hint: task.context.projectName && task.context.projectAddress !== task.context.projectName ? task.context.projectAddress : undefined },
        { label: task.context.contractNumbers.length > 1 ? 'شمارهٔ قراردادها' : 'شمارهٔ قرارداد',
          value: task.context.contractNumbers.map(digitsFa).join('، ') },
      ]} />;

  return <ErpPage appearance="glass" headerDetails={shipmentContext} title={task?.context?.title ?? 'رسیدگی به بارگیری'}
    description={task ? dispatchCaseReference(task.loadingNumber) : undefined}
    actions={task ? [{ label: 'به‌روزرسانی وضعیت', variant: 'outline', disabled: busy, onClick: () => void run(async () => {}) }] : undefined}
    backHref="/dashboard/sales/duties">
    {loading && <ErpLoading />}
    {error && <ErpInlineState kind="error" title={error} />}
    {success && <ErpInlineState kind="success" title={success} />}
    {!loading && !task && !success && !error && <ErpInlineState kind="empty" title="وظیفهٔ فعال برای این بارگیری در دسترس نیست." />}
    {task && task.parts.length > 1 && <div className="flex flex-wrap gap-2">
      {task.parts.map((part, index) => <ErpButton key={part.id} disabled={busy || trip?.id === part.id}
        label={`سفر ${digitsFa(String(index + 1))} · ${part.driverName || part.plate || 'راننده شخصی'}`}
        onClick={() => selectTrip(part.id)} />)}
    </div>}
    {invoice && invoiceUrl && (
      <ErpSection title={`فاکتور فروش ${digitsFa(invoice.number)}`}
        description={invoice.buyer ? 'وضعیت تأیید خریدار' : task?.buyerLinksRetired ? undefined : 'لینک تأیید خریدار پس از ثبت خروج آماده می‌شود.'}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          {invoice.buyer && <ErpBadge tone={invoice.buyer.status === 'CONFIRMED' ? 'success' : 'neutral'}>
            {buyerStatus[invoice.buyer.status]}
          </ErpBadge>}
          <div className="flex flex-wrap gap-2">
            <ErpButton label="مشاهده فاکتور" variant="ghost" disabled={busy} onClick={() => openInvoice(true)} />
            <ErpButton label="دانلود فاکتور" variant="outline" disabled={busy} onClick={() => openInvoice(false)} />
            {invoice.buyer?.status === 'PENDING' && <ErpButton label="ارسال مجدد پیامک تأیید خریدار"
              disabled={busy || resendTime === null || waitingForResend || ['PENDING', 'SENDING'].includes(invoice.buyer.smsStatus)}
              onClick={() => void run(async () => {
                try {
                  await api.post(`${invoiceUrl}/buyer-code/resend`);
                } catch (failure) {
                  await load().catch(() => {});
                  throw failure;
                }
              }, 'پیامک تأیید خریدار در صف ارسال قرار گرفت.')} />}
          </div>
        </div>
        {invoice.buyer?.status === 'PENDING' && waitingForResend && (
          <p className="mt-3 text-sm sds-text-secondary">ارسال مجدد یک دقیقه بعد از آخرین درخواست فعال می‌شود.</p>
        )}
      </ErpSection>
    )}
    {task?.parts.map((part, index) => part.id === trip?.id && <ErpSection key={part.id} title="راننده و بارگیری">
      <div className="space-y-4">
      <ErpSummaryGrid columns={3} items={[
        { label: 'راننده', value: part.source === 'PERSONAL_PICKUP' ? 'راننده شخصی' : part.driverName || `راننده ${digitsFa(String(index + 1))}` },
        ...(part.plate && part.source !== 'PERSONAL_PICKUP' ? [{ label: 'پلاک', value: <bdi>{part.plate}</bdi> }] : []),
        ...(part.vehicleType && part.source !== 'PERSONAL_PICKUP' ? [{ label: 'نوع خودرو', value: part.vehicleType }] : []),
      ]} />
      <ErpDisclosure title="اقلام و مقدار بارگیری" expanded>
        <ErpListContent rows={part.lines} rowKey={line => line.id} columns={[
          { id: 'product', header: 'کالا', cell: line => line.productName || 'قلم بارگیری', priority: 'primary' },
          ...(task.context.contractNumbers.length > 1 ? [{ id: 'contract', header: 'قرارداد',
            cell: (line: typeof part.lines[number]) => line.contractNumber ? <bdi>{digitsFa(line.contractNumber)}</bdi> : '—' }] : []),
          { id: 'quantity', header: 'مقدار بارگیری', cell: line => `${digitsFa(line.quantity.replace('.', '٫'))} ${unitLabels[line.unit] || line.unit}` },
        ]} />
      </ErpDisclosure>
      {invoice && part.waybills.map(waybill => <div key={waybill.id} className="space-y-2">
        <p>بارنامه {waybill.number}</p>
        {waybill.closed ? <ErpInlineState kind="success" title={waybill.exitRecorded ? "خروج خودرو ثبت شده است." : "مجوز خروج صادر شده است."} /> :
          !task.canAct ? null : part.source === 'CUSTOMER_PICKUP' && !part.pickupVerified ? <>
          {field(waybill.id, "کد پیامکی راننده برای خروج")}
          {pickupSentFor === waybill.id && <p role="status">کد ارسال شد. برای صدور مجوز خروج، کد راننده را وارد و تأیید کنید.</p>}
          <div className="flex flex-wrap gap-2">
            <ErpButton label="ارسال کد راننده" disabled={busy}
              onClick={() => void run(async () => {
                setPickupSentFor(undefined);
                await api.post(`${url}/candidates/${part.id}/pickup/send`, { waybillId: waybill.id });
                setCodes(current => ({ ...current, [waybill.id]: '' }));
                setPickupSentFor(waybill.id);
              })} />
            <ErpButton label="تأیید کد و صدور مجوز خروج" disabled={busy || codes[waybill.id]?.length !== 6}
              onClick={() => void run(async () => {
                setPickupSentFor(undefined);
                const { data } = await api.post(`${url}/candidates/${part.id}/pickup/verify`,
                  { waybillId: waybill.id, code: codes[waybill.id] });
                if (!data?.data?.authorizationId) throw new Error('صدور مجوز خروج تأیید نشد. وضعیت بارنامه را بررسی کنید.');
                setCodes(current => ({ ...current, [waybill.id]: '' }));
              }, 'مجوز خروج صادر شد.')} />
          </div>
        </> : sessions[waybill.id] ? <>
          {field(waybill.id)}
          <div className="flex flex-wrap gap-2">
            <ErpButton label="تأیید کد و صدور مجوز خروج" disabled={busy || codes[waybill.id]?.length !== 6}
              onClick={() => void run(async () => {
                await api.post(`/dispatch-confirmation/seller/sessions/${sessions[waybill.id]}/otp/verify`, { code: codes[waybill.id] });
              }, 'مجوز خروج صادر شد.')} />
            <ErpButton label="ارسال دوباره کد" disabled={busy} variant="outline"
              onClick={() => void run(async () => { await api.post(`/dispatch-confirmation/seller/sessions/${sessions[waybill.id]}/otp/resend`); }, 'کد تازه ارسال شد.')} />
            <ErpButton label="شروع نوبت تازه" disabled={busy} variant="ghost"
              onClick={() => setSessions(current => { const next = { ...current }; delete next[waybill.id]; return next; })} />
          </div>
        </> : <ErpButton label={['PERSONAL_PICKUP', 'CUSTOMER_PICKUP'].includes(part.source) ? 'صدور مجوز خروج' : 'ارسال کد راننده'}
          disabled={busy} onClick={() => void run(async () => {
            const { data } = await api.post(`/dispatch-confirmation/seller/waybills/${waybill.id}/sessions`);
            if (data.data.authorization?.id) setSuccess('مجوز خروج صادر شد.');
            else setSessions(current => ({ ...current, [waybill.id]: data.data.id }));
          })} />}
      </div>)}
      </div>
    </ErpSection>)}
    {task?.canAct && trip && !invoice && <ErpButton label="تأیید بارگیری و صدور فاکتور" disabled={busy}
      onClick={() => void run(async () => {
        await api.post(`${url}/issue-dispatch-documents`, { commandId: crypto.randomUUID(), queueTurnId: trip.queueTurnId });
      }, 'فاکتور فروش صادر شد.')} />}
  </ErpPage>;
}
