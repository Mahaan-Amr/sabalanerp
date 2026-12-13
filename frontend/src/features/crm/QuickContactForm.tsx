'use client';

import { isAxiosError } from 'axios';
import { useRef, useState, type FormEvent } from 'react';
import { ErpButton, ErpField, ErpInlineState, ErpInput, ErpSheet } from '@/components/erp';
import { crmAPI } from '@/lib/api';
import { crmPersonName } from '@/lib/crmPipeline';

type DuplicateMatch = NonNullable<Parameters<typeof crmPersonName>[0]> & { id: string };
type ContactFailure = { code?: string; error?: string; field?: 'name' | 'phone'; data?: { matches?: DuplicateMatch[] } };

export function QuickContactForm({ onClose, onOpenContact }: {
  onClose: () => void;
  onOpenContact: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [duplicate, setDuplicate] = useState<DuplicateMatch[]>();
  const [error, setError] = useState<{ message: string; field?: 'name' | 'phone' }>();
  const submitting = useRef(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current || duplicate || !name.trim() || !phone.trim()) return;
    submitting.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const { data } = await crmAPI.createProspectiveContact({ name: name.trim(), phone: phone.trim() });
      if (data.success && data.data?.id) {
        onOpenContact(data.data.id);
        return;
      }
      setError({ message: 'ثبت مخاطب انجام نشد. دوباره تلاش کنید.' });
    } catch (failure) {
      const response = isAxiosError<ContactFailure>(failure) ? failure.response : undefined;
      if (response?.status === 409 && response.data.code === 'DUPLICATE_CUSTOMER') {
        setDuplicate(response.data.data?.matches ?? []);
      } else if (response?.status === 400 && response.data.error) {
        setError({ message: response.data.error, field: response.data.field ?? 'phone' });
      } else {
        setError({ message: 'ثبت مخاطب انجام نشد. دوباره تلاش کنید.' });
      }
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  return (
    <ErpSheet open title="مخاطب جدید" presentation="modal" pending={saving} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <ErpField label="نام" required error={error?.field === 'name' ? error.message : undefined}>
          <ErpInput value={name} onChange={(event) => {
            setName(event.target.value);
            if (error?.field === 'name') setError(undefined);
          }} autoComplete="off" required disabled={saving} />
        </ErpField>
        <ErpField label="شماره تلفن" required error={duplicate
          ? 'این شماره تلفن قبلاً ثبت شده است.'
          : error?.field === 'phone' ? error.message : undefined}>
          <ErpInput type="tel" dir="ltr" value={phone} onChange={(event) => {
            setPhone(event.target.value);
            setDuplicate(undefined);
            setError(undefined);
          }} autoComplete="off" required disabled={saving} />
        </ErpField>
        {Boolean(duplicate?.length) && (
          <div className="space-y-2">
            {duplicate?.filter(match => match.id).map(match => (
              <ErpButton key={match.id} label={`پیگیری ${crmPersonName(match)}`} variant="outline"
                onClick={() => onOpenContact(match.id)} />
            ))}
          </div>
        )}
        {error && !error.field && <ErpInlineState kind="error" title={error.message} />}
        <div className="flex flex-wrap justify-end gap-2">
          <ErpButton label="انصراف" variant="ghost" onClick={onClose} disabled={saving} />
          <ErpButton label={saving ? 'در حال ثبت…' : 'ثبت مخاطب'} type="submit" variant="solid" disabled={saving || Boolean(duplicate) || !name.trim() || !phone.trim()} />
        </div>
      </form>
    </ErpSheet>
  );
}
