'use client';

import { useRef, useState } from 'react';
import { ErpButton, ErpCard, ErpField, ErpInlineState, ErpInput, ErpSheet, ErpTextarea } from '@/components/erp';
import { userFacingError } from '@/features/dispatch/userFacingError';
import api from '@/lib/api';
import { toPersianDigits } from '@/lib/numberFormat';
import { accountMoney, editableRials } from './customerAccountModel';
import { parseRials, rialMoney } from './customerAllocationPlan';
import { dateFa } from './accountingUi';

type Selection = { contractId: string; order: string[]; amountRials: string };
type Preview = {
  editable: boolean;
  actorNames?: Record<string, string>;
  version: string;
  portions: { contractId: string; contractNumber: string; amountRials: string }[];
  sources: { originId: string; at: string; serialNumber?: string; receiptId: string | null; creditItemId: string | null; check: boolean;
    currentRials: string; availableRials: string }[];
  defaults: Selection[];
  movements: { id: string; actorId: string; reason: string; at: string; originId: string;
    contractId: string; reference: string; deltaRials: string }[];
  history: { eventHash: string; recordedAt: string; actorId: string;
    payload: { reason: string; plan: (Selection & { shares: string[] })[] } }[];
};

type Draft = Omit<Selection, 'amountRials'> & { amountText: string };
export function reservationDraft(defaults: Selection[], sources: { originId: string; currentRials: string }[], last?: Selection[]) {
  return defaults.map(row => {
    const previous = last?.find(item => item.contractId === row.contractId);
    const order = Array.from(new Set([...(previous?.order ?? []), ...row.order])).filter(id => row.order.includes(id));
    const total = sources.filter(source => order.includes(source.originId))
      .reduce((sum, source) => sum + BigInt(source.currentRials), BigInt(0));
    return { contractId: row.contractId, order, amountText: editableRials(total.toString()) };
  });
}
export function reservationCommand(draft: Draft[]): Selection[] {
  return draft.map(({ amountText, ...selection }) => {
    const rials = parseRials(amountText);
    if (!amountText.trim() || rials === null) throw new Error('مبلغ رزرو معتبر نیست.');
    return { ...selection, amountRials: rials.toString() };
  });
}

export function TripReservation({ url, number }: { url: string; number: string }) {
  const [data, setData] = useState<Preview>();
  const [draft, setDraft] = useState<Draft[]>([]);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const retry = useRef({ body: '', key: '' });
  const busy = useRef(false);
  const statement = useRef<HTMLDivElement>(null);
  function printHistory() {
    const popup = window.open('', '_blank');
    if (!popup || !statement.current) return setError('مرورگر پنجره چاپ را مسدود کرد.');
    popup.opener = null;
    popup.document.dir = 'rtl';
    popup.document.title = 'گردش رزرو فاکتور ' + toPersianDigits(number);
    popup.document.body.appendChild(statement.current.cloneNode(true));
    popup.print();
  }
  async function run(save = false) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      if (save && data) {
        const payload = { version: data.version, reason, selections: reservationCommand(draft) };
        const body = JSON.stringify(payload);
        if (retry.current.body !== body) retry.current = { body, key: crypto.randomUUID() };
        await api.post(url, { ...payload, idempotencyKey: retry.current.key });
      }
      const next: Preview = (await api.get(url)).data.data;
      setData(next);
      setReason('');
      setDraft(reservationDraft(next.defaults, next.sources, next.history[0]?.payload.plan));
    } catch (e) {
      setError(userFacingError(e, 'وضعیت رزرو را تازه کنید.'));
    } finally { busy.current = false; setPending(false); }
  }
  const sourceIds = Array.from(new Set([
    ...(data?.sources.map(source => source.originId) ?? []),
    ...(data?.movements.map(row => row.originId) ?? []),
    ...(data?.history.flatMap(event => event.payload.plan.flatMap(item => item.order)) ?? []),
  ]));
  function sourceLabel(id: string) {
    const source = data?.sources.find(row => row.originId === id);
    const label = source?.check ? 'چک ' + toPersianDigits(source.serialNumber ?? '') :
      source?.receiptId ? 'دریافت وجه' : source?.creditItemId ? 'اعتبار' : 'منبع پیش‌دریافت';
    return label + ' · ردیف ' + toPersianDigits(String(sourceIds.indexOf(id) + 1));
  }
  const invalidRows = draft.map((item,i) => {
    const target = parseRials(item.amountText);
    return !item.amountText.trim() || target === null || target > BigInt(data!.defaults[i].amountRials);
  });
  return <>
    <ErpButton label="رزرو پیش‌دریافت" variant="outline" disabled={pending} onClick={() => void run()} />
    {!data && error && <ErpInlineState kind="error" title={error} />}
    {data && <ErpSheet appearance="form" open presentation="modal" pending={pending} onClose={() => { setData(undefined); setError(''); }}
      title={`رزرو فاکتور ${toPersianDigits(number)}`}>
      <div className="space-y-4">
        {error && <ErpInlineState kind="error" title={error} />}
        <ErpButton variant="ghost" label="تازه‌سازی مانده‌ها" disabled={pending} onClick={() => void run()} />
        {draft.map((item, index) => {
          const contract = data.portions[index];
          const update = (patch: Partial<Draft>) => setDraft(draft.map(row => row === item ? { ...row, ...patch } : row));
          const target = parseRials(item.amountText);
          let remaining = target ?? BigInt(0);
          const maximum = data.defaults[index].amountRials;
          return <ErpCard key={item.contractId}>
            <div className="space-y-3">
              <strong>قرارداد {toPersianDigits(contract.contractNumber)} · {accountMoney(contract.amountRials)}</strong>
              {data.editable && <ErpField label="مبلغ رزرو (ریال)" hint={`حداکثر ${accountMoney(maximum)}`}
                error={invalidRows[index] && 'مبلغ این قرارداد باید بین صفر و حداکثر رزرو باشد.'}>
                <ErpInput numberFormat="persian-money" value={item.amountText} disabled={pending}
                  onChange={event => update({ amountText:event.target.value })} />
              </ErpField>}
              {item.order.map((id,i) => {
                const source = data.sources.find(row => row.originId === id)!;
                const available = BigInt(source.availableRials);
                const share = remaining < available ? remaining : available;
                remaining -= share;
                return <div key={id} className="space-y-1 break-words">
                  <p>{sourceLabel(id)} · {dateFa(source.at)}</p>
                  <p>رزرو فعلی {accountMoney(source.currentRials)} · در دسترس {accountMoney(source.availableRials)}</p>
                  {data.editable && <p>سهم پیشنهادی {rialMoney(share)}</p>}
                  {data.editable && i > 0 && <ErpButton variant="outline" label="یک اولویت بالاتر" disabled={pending}
                    onClick={() => {
                      const order = [...item.order];
                      [order[i-1], order[i]] = [order[i], order[i-1]];
                      update({ order });
                    }} />}
                </div>;
              })}
              {data.editable && target !== null && target <= BigInt(maximum) &&
                <p>مانده پس از خروج {rialMoney(BigInt(contract.amountRials) - target)}</p>}
            </div>
          </ErpCard>;
        })}
        {data.editable && <>
          <ErpButton label="لغو همه رزروها" variant="outline" disabled={pending}
            onClick={() => setDraft(draft.map(row => ({ ...row, amountText:'۰' })))} />
          <ErpField label="دلیل تغییر رزرو" required>
            <ErpTextarea value={reason} maxLength={2000} disabled={pending} onChange={e => setReason(e.target.value)} />
          </ErpField>
          <ErpButton label="تأیید مبلغ و ترتیب منابع" disabled={pending || invalidRows.some(Boolean) || reason.trim().length < 3}
            onClick={() => void run(true)} />
        </>}
        {data.history.length > 0 && <ErpButton label="چاپ سابقه رزرو" variant="outline" onClick={printHistory} />}
        <div ref={statement} className="space-y-3 break-words">
        {data.history.length > 0 && <strong>سابقه رزرو فاکتور {toPersianDigits(number)}</strong>}
        {data.movements.map(row => <div key={row.id}>
          <p>{dateFa(row.at)} · قرارداد {toPersianDigits(data.portions.find(p => p.contractId === row.contractId)?.contractNumber ?? '')} · {accountMoney(row.deltaRials)}</p>
          <p>{row.reason} · ثبت‌کننده {data.actorNames?.[row.actorId] || 'نامشخص'}</p>
          <p>{sourceLabel(row.originId)}</p>
        </div>)}
        {data.history.length > 0 && <strong>ترتیب تخصیص‌ها</strong>}
        {data.history.map(event => <div key={event.eventHash} className="break-words">
          <p>{dateFa(event.recordedAt)} · {event.payload.reason} · ثبت‌کننده {data.actorNames?.[event.actorId] || 'نامشخص'}</p>
          {event.payload.plan.map(item => <div key={item.contractId}>
            قرارداد {toPersianDigits(data.portions.find(p => p.contractId === item.contractId)?.contractNumber ?? '')} · {accountMoney(item.amountRials)}
            {item.order.map((id,i) => <p key={id}>{sourceLabel(id)} · {accountMoney(item.shares[i])}</p>)}
          </div>)}
        </div>)}
        </div>
      </div>
    </ErpSheet>}
  </>;
}
