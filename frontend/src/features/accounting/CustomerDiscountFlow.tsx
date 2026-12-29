'use client';

import { useRef, useState } from 'react';
import { ErpButton, ErpCheckbox, ErpField, ErpInlineState, ErpInput, ErpSelect, ErpSheet, ErpTextarea } from '@/components/erp';
import { accountingAPI } from '@/lib/api';
import { useUnarchivedDraftGuard } from '@/lib/useUnarchivedDraftGuard';
import { accountingFailureMessage, dateFa } from './accountingUi';
import type { CustomerAccount } from './customerAccountModel';
import type { CustomerFinanceContext } from './CustomerReceiptPartsFields';
import { discountRials } from './customerDiscount';

const money = (value:string) => BigInt(value).toLocaleString('fa-IR') + ' ریال';

export default function CustomerDiscountFlow({accountId, account, onClose, onSaved}: {
  accountId:string; account:CustomerAccount; onClose:()=>void; onSaved:()=>void;
}) {
  const [creditId, setCreditId] = useState('');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const request = useRef<{fingerprint:string; payload:Record<string,unknown>}>();
  const lock = useRef(false);
  useUnarchivedDraftGuard('customer-discount', true);
  const grants = account.openItems.filter(row=>row.sourceKind==='DISCOUNT');
  const original = grants.find(row=>row.id===creditId);
  const amount = creditId ? original?.originalRials : discountRials(value);
  const title = creditId ? 'برگشت تخفیف مشتری' : 'ثبت تخفیف مشتری';
  const valid = amount && reason.trim().length >= 8 && (!creditId || original?.freeRials === amount);

  async function save() {
    if (lock.current || !confirmed || !valid) return;
    lock.current = true;
    setPending(true);
    setError(undefined);
    try {
      const kind = creditId ? 'REVERSE_DISCOUNT' : 'DISCOUNT';
      const fingerprint = JSON.stringify([accountId,creditId,amount,reason.trim()]);
      if (request.current?.fingerprint !== fingerprint) {
        const response = await accountingAPI.getCustomerWorkspaceContext(accountId,{operation:kind});
        const context:CustomerFinanceContext = response.data.data;
        const now = new Date();
        const period = context.periods.find((row:CustomerFinanceContext['periods'][number] & {isAdjustment?:boolean}) =>
          !row.isAdjustment && new Date(row.startsAt)<=now && new Date(row.endsAt)>=now);
        const rule = context.rules.find(row=>new Date(row.effectiveFrom)<=now && (!row.effectiveTo || new Date(row.effectiveTo)>=now));
        if (!period || !rule) {
          setError('دوره باز یا قاعده فروش معتبر برای امروز پیدا نشد.');
          return;
        }
        request.current = {fingerprint,payload:{
          kind, periodId:period.id, postingRuleId:rule.id, amountRials:amount, occurredAt:now.toISOString(),
          creditItemId:original?.id, reference:original?.ledgerVoucherId || title, reason:reason.trim(),
          managerApproved:true, confirmed:true, idempotencyKey:crypto.randomUUID(),
        }};
      }
      await accountingAPI.recordCustomerAccountOperation(accountId, request.current.payload);
      onSaved();
    } catch (failure) {
      setError(accountingFailureMessage(failure,'ثبت تخفیف تأیید نشد. برای تلاش مجدد اطلاعات را تغییر ندهید.'));
    } finally { lock.current = false; setPending(false); }
  }

  return <ErpSheet open appearance="form" title={account.displayName + ' · تخفیف مشتری'} presentation="modal" onClose={onClose} pending={pending}>
    <div className="space-y-4">
      {grants.length > 0 && <ErpField label="عملیات"><ErpSelect value={creditId} disabled={pending}
        onChange={event=>{ setCreditId(event.target.value); setConfirmed(false); setReason(''); setError(undefined); }}>
        <option value="">ثبت تخفیف جدید</option>
        {grants.map(row=><option key={row.id} value={row.id} disabled={row.freeRials!==row.originalRials}>
          برگشت · {money(row.originalRials)} · {dateFa(row.postedAt)} · {row.description}
          {row.freeRials!==row.originalRials && ' · ابتدا تخصیص را برگشت دهید'}
        </option>)}
      </ErpSelect></ErpField>}
      {!creditId && <ErpField label="مبلغ تخفیف (ریال)" required error={value && !amount ? 'مبلغ مثبت و بدون اعشار وارد کنید.' : undefined}>
        <ErpInput inputMode="numeric" value={value} disabled={pending} onChange={event=>{ setValue(event.target.value); setConfirmed(false); }} />
      </ErpField>}
      <ErpField label={creditId ? 'دلیل برگشت (حداقل ۸ نویسه)' : 'دلیل تخفیف (حداقل ۸ نویسه)'} required>
        <ErpTextarea value={reason} maxLength={500} disabled={pending} onChange={event=>{setReason(event.target.value);setConfirmed(false);}} />
      </ErpField>
      {!creditId && <p className="text-sm sds-text-secondary">این اعتبار فقط برای تخصیص به فاکتور فروش همین مشتری است و قابل استرداد یا انتقال نیست.</p>}
      <ErpCheckbox label={title + (amount ? ' به مبلغ ' + money(amount) : '') + ' را تأیید می‌کنم.'} checked={confirmed}
        disabled={pending || !valid} onChange={event=>setConfirmed(event.target.checked)} />
      {error && <ErpInlineState kind="error" title={error} />}
      <ErpButton label={title} tone={creditId?'danger':'primary'} disabled={pending || !confirmed || !valid} onClick={()=>void save()} />
    </div>
  </ErpSheet>;
}
