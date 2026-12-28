'use client';
import { accountText } from './customerDisplay';
import React, { useState } from 'react';
import { rialsInput } from './customerFinanceDraft';
import { ErpInput, ErpField, ErpTextarea, ErpButton, ErpPersianDateField, ErpCheckbox, ErpBadge, ErpCard, ErpInlineState, ErpSection } from '@/components/erp';
import { accountingFailureMessage, dateFa } from './accountingUi';
import { accountMoney, type CollectionPlan, type CustomerAccount } from './customerAccountModel';

const tehranDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tehran' });
export function collectionDay() { return tehranDay.format(new Date()); }

export function collectionReminder(account: CustomerAccount, today: string) {
  const active = account.collections?.[0];
  if (!active?.reminderDate) return '';
  const labels = [];
  if (active.reminderDate <= today) labels.push(active.reminderDate === today ? 'یادآوری امروز' : 'پیگیری عقب‌افتاده');
  if (active.promiseDate && active.promiseDate <= today) labels.push(active.promiseDate === today ? 'وعده امروز' : 'موعد وعده گذشته');
  return labels.join(' · ');
}

type Props = { account: CustomerAccount; today: string; save: (plan: CollectionPlan & { previousId: string | null }) => Promise<void> };

export default function CustomerCollections({ account, today, save }: Props) {
  const history = account.collections ?? [];
  const reminder = collectionReminder(account, today);
  const debts = account.openItems.filter(row => row.kind === 'RECEIVABLE' && BigInt(row.remainingRials) > BigInt(0));
  const bounced = account.treasuryChecks.flatMap(row => {
    if (!['RECEIVABLE', 'INBOUND'].includes(row.direction)) return [];
    const reported = BigInt(row.unpaidRials ?? '0');
    // Older bounced instruments can predate the separate unpaid amount.
    const unpaid = row.status === 'BOUNCED' && reported === BigInt(0)
      ? BigInt(row.amountRials) - BigInt(row.clearedRials ?? '0') : reported;
    return unpaid > BigInt(0) ? [{ ...row, unpaidRials: unpaid.toString() }] : [];
  });
  return <>
    <ErpSection title="پیگیری وصول">
      {reminder && <ErpInlineState kind="stale" title={reminder} />}
      {!debts.length && !bounced.length && <ErpInlineState kind="empty" title="بدهی باز یا چک برگشتی وجود ندارد." />}
      {bounced.map(row => <div key={row.id} className="flex flex-wrap gap-2">
        <ErpBadge tone="danger">{row.status === 'BOUNCED' ? 'چک برگشتی' : 'بخش پرداخت‌نشدهٔ چک'}</ErpBadge>{row.serialNumber} · {dateFa(row.dueAt)} · {accountMoney(row.unpaidRials)}
      </div>)}
      {debts.map(row => {
        const due = tehranDay.format(new Date(row.dueAt));
        return <div key={row.id} className="flex flex-wrap gap-2">
          <ErpBadge tone={due < today ? 'danger' : due === today ? 'warning' : 'neutral'}>
            {due < today ? 'معوق' : due === today ? 'سررسید امروز' : 'سررسید آینده'}
          </ErpBadge>
          {accountText(row.description || row.invoiceNumber,'قلم مالی')} · {dateFa(row.dueAt)} · {accountMoney(row.remainingRials)}
        </div>;
      })}
    </ErpSection>
    {account.profile && account.capabilities.canManageAccount && <CollectionEditor key={history[0]?.id ?? 'new'}
      account={account} today={today} save={save} />}
    {history.length > 0 && <ErpSection title="سوابق پیگیری">
      {history.map((event, index) => <ErpCard key={event.id} className="space-y-2 break-words">
        <div className="flex flex-wrap gap-2">
          <strong>{event.ownerName}</strong> · {dateFa(event.createdAt)}
          {index === 0 && <ErpBadge tone="info">{event.reminderDate ? 'مسئول پیگیری' : 'پیگیری پایان یافته'}</ErpBadge>}
        </div>
        <p>{event.note}</p>
        {event.promiseDate && <p>وعده پرداخت {accountMoney(event.amountRials)} در {dateFa(event.promiseDate)}</p>}
        {event.reminderDate && <p>یادآوری {dateFa(event.reminderDate)}</p>}
      </ErpCard>)}
    </ErpSection>}
  </>;
}

function CollectionEditor({ account, today, save }: Props) {
  const active = account.collections?.[0];
  const [note, setNote] = useState('');
  const [reminder, setReminder] = useState(today);
  const [promise, setPromise] = useState(false);
  const [promiseDate, setPromiseDate] = useState(today);
  const [amount, setAmount] = useState('');
  const [close, setClose] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      await save({ previousId: active?.id ?? null, note: note.trim(), reminderDate: close ? null : reminder,
        promiseDate: !close && promise ? promiseDate : null, amountRials: !close && promise ? rialsInput(amount) : null });
    } catch (reason) {
      setError(accountingFailureMessage(reason, 'ثبت پیگیری انجام نشد. مبلغ و تاریخ‌ها را بررسی کنید.'));
    } finally { setPending(false); }
  };
  return <ErpSection title="ثبت پیگیری">
    <ErpField label="نتیجه پیگیری" required hint={close ? 'پایان پیگیری مانده حساب را تغییر نمی‌دهد.' : 'مسئول پیگیری شما خواهید بود. یادآوری و وعده جدید جایگزین برنامه قبلی می‌شوند.'}>
      <ErpTextarea value={note} maxLength={1000} required disabled={pending} onChange={event => setNote(event.target.value)} />
    </ErpField>
    {active?.reminderDate && <ErpCheckbox label="پایان پیگیری و توقف یادآوری" checked={close} disabled={pending} onChange={event => setClose(event.target.checked)} />}
    {!close && <>
      <ErpPersianDateField persianDigits label="یادآوری در پرونده" valueFormat="iso-date" required value={reminder} onChange={setReminder} disabled={pending} />
      <ErpCheckbox label="وعده پرداخت" checked={promise} disabled={pending} onChange={event => setPromise(event.target.checked)} />
      {promise && <div className="grid gap-3 md:grid-cols-2">
        <ErpPersianDateField persianDigits label="تاریخ وعده" valueFormat="iso-date" value={promiseDate} onChange={setPromiseDate} disabled={pending} required />
        <ErpField label="مبلغ وعده (تومان)" required>
          <ErpInput numberFormat="persian-money" value={amount} onChange={event => setAmount(event.target.value)} disabled={pending} required />
        </ErpField>
      </div>}
    </>}
    {error && <ErpInlineState kind="error" title={error} />}
    <ErpButton label={close ? 'ثبت پایان پیگیری' : 'ثبت پیگیری'} variant="solid" onClick={() => void submit()}
      disabled={pending || !note.trim() || (!close && (!reminder || (promise && (!promiseDate || !amount))))} />
  </ErpSection>;
}
