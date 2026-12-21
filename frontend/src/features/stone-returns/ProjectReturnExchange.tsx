import React, { useEffect, useRef, useState } from 'react';
import { ErpButton, ErpField, ErpFieldView, ErpInlineState, ErpInput, ErpSection, ErpSelect, ErpSheet } from '@/components/erp';
import { tomanMoney, tomanRials } from '@/features/accounting/customerAllocationPlan';
import { userFacingError } from '@/features/dispatch/userFacingError';
import { projectReturnReceiptApi, type ProjectReturnReceipt, type ExchangeResult, type ExchangeProposal } from './projectReturnReceiptApi';
import { displayStoneReturnQuantity } from './stoneReturnApi';

type Agreement = { reference: string; rate: string };

export function RedeliveryAgreement({ value, unit, disabled, editable, change }: {
  value?: Agreement; unit: string; disabled: boolean; editable: boolean; change: (next: Agreement) => void;
}) {
  const { reference = '', rate = '' } = value ?? {};
  if (!editable) return <ErpFieldView label="مبنای فاکتور ارسال مجدد"
    value={rate ? `${tomanMoney(tomanRials(rate)!)} / ${unit} · ${reference}` : 'نرخ اصلی قرارداد'} />;
  return <div className="space-y-2 sm:col-span-2">
    <p className="text-sm sds-text-secondary">پس از ثبت قطعی برگشت، برای ارسال مجدد فاکتور فروش جدید صادر کنید. فقط در صورت توافق جدید، هر دو فیلد را تکمیل کنید.</p>
    <ErpField label={`نرخ خالص جدید با خدمات به ازای هر ${unit} (تومان)`}>
      <ErpInput disabled={disabled} numberFormat="persian-money" inputMode="decimal" value={rate}
        placeholder="نرخ اصلی قرارداد" onChange={event => change({ reference, rate: event.target.value })} />
    </ErpField>
    <ErpField label="مرجع توافق جدید">
      <ErpInput disabled={disabled} value={reference} maxLength={200} onChange={event => change({ rate, reference: event.target.value })} />
    </ErpField>
  </div>;
}

export function ExchangeHistory({ exchange }: { exchange: ExchangeResult }) {
  return <ErpSection title="تعویض هم‌ارزش بدون ثبت مالی">
    <p>{new Date(exchange.occurredAt).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' })}</p>
    {exchange.movements.map(m => <div key={m.itemId} className="space-y-1 break-all py-2 text-sm">
      <p>ورود · {displayStoneReturnQuantity(m.incomingQuantity ?? m.quantity, m.incomingUnit ?? m.unit)} · <bdi>{m.incomingEventId}</bdi></p>
      <p>خروج · {m.productName} · {displayStoneReturnQuantity(m.quantity, m.unit)} · <bdi>{m.outgoingEventId}</bdi></p>
    </div>)}
  </ErpSection>;
}

export function ProjectReturnExchange({ receipt, reload }: { receipt: ProjectReturnReceipt; reload: () => void }) {
  const [proposal, propose] = useState<ExchangeProposal>();
  const [result, record] = useState<ExchangeResult>();
  const [chosen, select] = useState<Record<string,string>>({});
  const [confirm, ask] = useState(false);
  const [pending, wait] = useState(false);
  const [error, fail] = useState('');
  const request = useRef('');
  const busy = useRef(false);
  useEffect(() => {
    let current = true;
    void projectReturnReceiptApi.exchangeOptions(receipt.id).then(data => {
      if (current) { propose(data.proposal); record(data.exchange); }
    }).catch(reason => { if (current) fail(userFacingError(reason, 'بررسی امکان تعویض ناموفق بود.')); });
    return () => { current = false; };
  }, [receipt.id]);
  if (result) return <ExchangeHistory exchange={result} />;
  if (error) return <ErpInlineState kind="error" title={error} action={{ label: 'بازخوانی وضعیت', onClick: reload }} />;
  if (!proposal || proposal.expectedVersionId !== receipt.version.id) return null;
  const { rows, ...version } = proposal;
  const selected = (row: ExchangeProposal['rows'][number]) => row.choices.find(c => c.identityId === chosen[row.itemId]);
  const lots = rows.map(row => ({ itemId: row.itemId, identityId: chosen[row.itemId], postingId: selected(row)?.postingId }));
  async function submit() {
    if (busy.current) return;
    busy.current = true;
    wait(true);
    try {
      request.current ||= crypto.randomUUID();
      await projectReturnReceiptApi.exchange(receipt.id, { ...version, lots, confirmed: true, requestId: request.current });
      reload();
    } catch (reason) {
      fail(userFacingError(reason, 'نتیجهٔ تعویض را دوباره بررسی کنید.'));
    } finally { wait(false); busy.current = false; }
  }
  return <ErpSection title="تعویض هم‌ارزش در همین مراجعه" className="space-y-2">
    {rows.map(row => <ErpField key={row.itemId}
      label={`${receipt.version.items.find(i => i.id === row.itemId)?.productName} · ${displayStoneReturnQuantity(row.quantity, row.unit)}`}>
      <ErpSelect value={chosen[row.itemId] ?? ''} disabled={pending || !row.choices.length}
        onChange={event => select({ ...chosen, [row.itemId]: event.target.value })}>
        <option value="">{row.choices.length ? 'انتخاب موجودی جایگزین' : 'موجودی آزاد هم‌ارزش یافت نشد'}</option>
        {row.choices.map(c => <option key={c.identityId} value={c.identityId}>
          {c.productName} · {displayStoneReturnQuantity(c.quantity, c.unit)} · {c.locationId} · {c.identityId}
        </option>)}
      </ErpSelect>
    </ErpField>)}
    <ErpButton label="بررسی تعویض" disabled={pending || lots.some(lot => !lot.identityId)} onClick={() => ask(true)} />
    <ErpSheet open={confirm} pending={pending} onClose={() => ask(false)} presentation="modal" title="تأیید خروج جایگزین"
      footer={<ErpButton label="ثبت تعویض بدون سند مالی" disabled={pending} onClick={() => void submit()} />}>
      <p>خروج کالای جایگزین ثبت می‌شود و دیگر نمی‌توانید این رسید را به برگشت مالی تبدیل کنید.</p>
      {rows.map(row => <p key={row.itemId} className="break-all">
        {selected(row)?.productName} · {displayStoneReturnQuantity(selected(row)?.quantity ?? '0', selected(row)?.unit ?? row.unit)} · <bdi>{chosen[row.itemId]}</bdi>
      </p>)}
    </ErpSheet>
  </ErpSection>;
}
