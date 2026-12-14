'use client';

import { useState, type FormEvent } from 'react';
import { ErpButton, ErpCard, ErpField, ErpInlineState, ErpInput } from '@/components/erp';
import { publicDeliveryReceiptsAPI } from '@/lib/api';

const normalizeDigits = (value: string) => value
  .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 1776))
  .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 1632));

export default function DeliveryReceiptPage() {
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [failed, setFailed] = useState(false);
  const valid = /^\d{6}(?:\d{2})?$/.test(code);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !valid) return;
    setPending(true);
    setFailed(false);
    try {
      const { data } = await publicDeliveryReceiptsAPI.verifyCode(code);
      setConfirmed(data.confirmed);
      if (data.confirmed) setCode('');
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <main dir="rtl" className="min-h-screen px-4 py-8 sm:py-12">
      <ErpCard className="mx-auto max-w-md space-y-5 p-5 sm:p-6">
        <h1 className="sds-text-primary text-xl font-bold">رسید تحویل محموله</h1>
        {confirmed ? (
          <ErpInlineState kind="success" title="رسید تحویل ثبت شد." />
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            <ErpField label="کد تحویل" error={failed ? 'کد معتبر نیست. کد تحویل را بررسی کنید.' : undefined}>
              <ErpInput dir="ltr" inputMode="numeric" autoComplete="one-time-code"
                value={code} disabled={pending} onChange={event => {
                  setCode(normalizeDigits(event.target.value));
                  setFailed(false);
                }} />
            </ErpField>
            <ErpButton className="w-full" type="submit" label={pending ? "در حال ثبت رسید" : "ثبت رسید"} disabled={pending || !valid} />
          </form>
        )}
      </ErpCard>
    </main>
  );
}
