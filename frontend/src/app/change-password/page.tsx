'use client';

import { useRef, useState, type FormEvent } from 'react';
import { isAxiosError } from 'axios';
import { useRouter } from 'next/navigation';
import { FaKey, FaSignOutAlt } from 'react-icons/fa';
import { authAPI } from '@/lib/api';
import { ErpButton, ErpCard, ErpField, ErpInlineState, ErpInput } from '@/components/erp';

export default function ChangePasswordPage() {
  const router = useRouter();
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const [attempted, setAttempted] = useState(false);
  const pending = useRef(false);

  const errors = {
    currentPassword: !form.currentPassword ? 'رمز فعلی یا موقت را وارد کنید.' : undefined,
    newPassword: form.newPassword.length < 8 ? 'رمز جدید باید حداقل ۸ نویسه باشد.' : undefined,
    confirmPassword: !form.confirmPassword ? 'رمز جدید را تکرار کنید.'
      : form.confirmPassword !== form.newPassword ? 'تکرار رمز جدید مطابقت ندارد.' : undefined,
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending.current) return;
    setAttempted(true);
    setError('');
    const invalid = Object.entries(errors).find(([, message]) => message);
    if (invalid) {
      event.currentTarget.querySelector<HTMLInputElement>(`[name="${invalid[0]}"]`)?.focus();
      return;
    }
    pending.current = true;
    setSaving(true);
    try {
      const response = await authAPI.changePassword({ currentPassword: form.currentPassword, newPassword: form.newPassword });
      if (response.data?.success !== true) throw new Error('Password change not confirmed');
      router.push('/dashboard');
    } catch (requestError) {
      setError((isAxiosError(requestError) && requestError.response?.data?.error) || 'تغییر رمز عبور تأیید نشد.');
      pending.current = false;
      setSaving(false);
    }
  };

  const logout = async () => { await authAPI.logout().catch(() => undefined); router.push('/login'); };

  return (
    <main className="sds-workspace grid min-h-screen place-items-center bg-[var(--sds-surface-canvas)] p-4" dir="rtl">
      <ErpCard className="min-w-0 w-full max-w-md p-4 sm:p-6">
        <div className="flex flex-wrap items-center gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[var(--sds-accent-soft)] text-[var(--sds-accent)] shadow-[var(--sds-shadow-raised)]"><FaKey /></span>
          <div className="min-w-0 flex-[1_1_12rem]">
            <h1 className="text-xl font-black sds-text-primary">تغییر رمز عبور</h1>
            <p className="mt-1 text-xs sds-text-muted">نشست فعلی حفظ و نشست‌های دیگر قطع می‌شوند.</p>
          </div>
        </div>
        {error && <div className="mt-4"><ErpInlineState kind="error" title={error} /></div>}
        <form className="mt-5 space-y-4" onSubmit={submit}
          onInvalid={event => {
            setAttempted(true);
            setError('');
            event.preventDefault();
            event.currentTarget.querySelector<HTMLInputElement>('input:invalid')?.focus();
          }}>
          <ErpField label="رمز فعلی یا موقت" error={attempted && errors.currentPassword}>
            <ErpInput name="currentPassword" type="password" autoComplete="current-password" required disabled={saving}
              value={form.currentPassword} onChange={event => setForm({ ...form, currentPassword: event.target.value })} />
          </ErpField>
          <ErpField label="رمز جدید" error={attempted && errors.newPassword}>
            <ErpInput name="newPassword" type="password" autoComplete="new-password" minLength={8} required disabled={saving}
              value={form.newPassword} onChange={event => setForm({ ...form, newPassword: event.target.value })} />
          </ErpField>
          <ErpField label="تکرار رمز جدید" error={attempted && errors.confirmPassword}>
            <ErpInput name="confirmPassword" type="password" autoComplete="new-password" minLength={8} required disabled={saving}
              value={form.confirmPassword} onChange={event => setForm({ ...form, confirmPassword: event.target.value })} />
          </ErpField>
          <ErpButton type="submit" label={saving ? 'در حال ثبت…' : 'ثبت رمز جدید'} icon={FaKey} className="w-full" disabled={saving} />
          <ErpButton type="button" label="خروج از حساب" icon={FaSignOutAlt} tone="neutral" variant="ghost" className="w-full" disabled={saving} onClick={() => void logout()} />
        </form>
      </ErpCard>
    </main>
  );
}
