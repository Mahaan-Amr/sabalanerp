'use client';

import { useRef, useState, type FormEvent } from 'react';
import { isAxiosError } from 'axios';
import { ErpButton, ErpCard, ErpField, ErpInlineState, ErpInput } from '@/components/erp';
import { ErpPublicPage } from '@/components/erp/ErpPublicPage';
import { publicDeliveryReceiptsAPI } from '@/lib/api';

const normalizeDigits = (value: string) => value
  .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 1776))
  .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 1632));

type ReceiptState = 'idle' | 'pending' | 'confirmed' | 'rejected' | 'unknown';

export default function DeliveryReceiptPage() {
  const [code, setCode] = useState('');
  const [state, setState] = useState<ReceiptState>('idle');
  const submitting = useRef(false);
  const pending = state === 'pending';
  const valid = /^\d{6}(?:\d{2})?$/.test(code);
  const hint = !code || valid ? 'کد تحویل باید ۶ یا ۸ رقم باشد.'
    : /\D/.test(code) ? 'فقط عدد وارد کنید. کد باید ۶ یا ۸ رقم باشد.'
    : `کد واردشده ${code.length.toLocaleString('fa-IR')} رقم دارد. برای ثبت، ۶ یا ۸ رقم وارد کنید.`;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !valid) return;
    submitting.current = true;
    setState('pending');
    try {
      const { status, data } = await publicDeliveryReceiptsAPI.verifyCode(code);
      if (status === 200 && data?.confirmed === true) {
        setCode('');
        setState('confirmed');
      } else {
        setState('unknown');
      }
    } catch (error) {
      // The service also returns confirmed=false when verification is unavailable (503).
      const rejected = isAxiosError(error) && error.response?.status === 400 && error.response.data?.confirmed === false;
      setState(rejected ? 'rejected' : 'unknown');
    } finally {
      submitting.current = false;
    }
  }

  return (
    <ErpPublicPage title="رسید تحویل محموله" compact>
      <ErpCard className="space-y-5 p-5 sm:p-6">
        {state === 'confirmed' ? (
          <ErpInlineState kind="success" title="رسید تحویل ثبت شد." />
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            <ErpField label="کد تحویل" hint={<span aria-live="polite">{hint}</span>}
              error={state === 'rejected' ? 'کد معتبر نیست. کد تحویل را بررسی کنید.' : undefined}>
              <ErpInput dir="ltr" inputMode="numeric" autoComplete="one-time-code"
                value={code} disabled={pending} onChange={event => {
                  setCode(normalizeDigits(event.target.value));
                  setState('idle');
                }} />
            </ErpField>
            {state === 'unknown' && (
              <ErpInlineState kind="stale" title="نتیجهٔ ثبت رسید مشخص نیست. پیش از ارسال دوباره، وضعیت تحویل را با نگهبانی بررسی کنید." />
            )}
            <ErpButton className="w-full" type="submit" label={pending ? 'در حال ثبت رسید' : 'ثبت رسید'} disabled={pending || !valid} />
          </form>
        )}
      </ErpCard>
    </ErpPublicPage>
  );
}
