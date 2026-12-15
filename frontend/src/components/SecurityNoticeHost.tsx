'use client';

import { ErpButton, ErpField, ErpSearchableSelect, ErpSheet, ErpTextarea } from '@/components/erp';
import { useEffect, useState } from 'react';

type Notice = { message: string; tone?: 'success' | 'error' };
type Dialog = {
  title: string;
  description?: string;
  inputLabel?: string;
  defaultValue?: string;
  options?: string[];
  resolve: (value: string | null) => void;
};

export const notifySecurity = (message: string, tone: Notice['tone'] = 'success') =>
  window.dispatchEvent(new CustomEvent<Notice>('security-notice', { detail: { message, tone } }));

export const askSecurityAction = (dialog: Omit<Dialog, 'resolve'>) => new Promise<string | null>((resolve) =>
  window.dispatchEvent(new CustomEvent<Dialog>('security-action', { detail: { ...dialog, resolve } }))
);

export function SecurityNoticeHost() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [value, setValue] = useState('');

  useEffect(() => {
    const listener = (event: Event) => {
      const next = (event as CustomEvent<Notice>).detail;
      setNotice(next);
      window.setTimeout(() => setNotice(null), 4200);
    };
    const actionListener = (event: Event) => {
      const next = (event as CustomEvent<Dialog>).detail;
      setValue(next.defaultValue || next.options?.[0] || '');
      setDialog(next);
    };

    window.addEventListener('security-notice', listener);
    window.addEventListener('security-action', actionListener);

    return () => {
      window.removeEventListener('security-notice', listener);
      window.removeEventListener('security-action', actionListener);
    };
  }, []);

  const completeAction = (result: string | null) => {
    dialog?.resolve(result);
    setDialog(null);
  };

  return (
    <>
      {notice && (
        <div role="status" className={`fixed left-5 top-5 z-[100] max-w-sm rounded-xl border px-4 py-3 text-sm font-semibold shadow-xl ${notice.tone === 'error' ? 'border-[var(--sds-danger)] bg-[var(--sds-danger-soft)] text-[var(--sds-danger)]' : 'border-[var(--sds-success)] bg-[var(--sds-success-soft)] text-[var(--sds-success)]'}`}>
          {notice.message}
        </div>
      )}

      <ErpSheet
        open={Boolean(dialog)}
        presentation="modal"
        title={dialog?.title}
        onClose={() => completeAction(null)}
        footer={dialog && (
          <div className="flex flex-wrap justify-end gap-2">
            <ErpButton label="انصراف" variant="ghost" onClick={() => completeAction(null)} />
            <ErpButton label="تأیید" variant="solid"
              onClick={() => completeAction(dialog.inputLabel || dialog.options ? value.trim() || null : 'confirmed')} />
          </div>
        )}
      >
        <div className="space-y-4">
          {dialog?.description && <p className="break-words text-sm sds-text-secondary">{dialog.description}</p>}
          {dialog?.options ? (
            <ErpField label={dialog.inputLabel || 'گزینه'}>
              <ErpSearchableSelect aria-label={dialog.inputLabel || 'گزینه'} value={value} onChange={(event) => setValue(event.target.value)}>
                {dialog.options.map((option) => <option key={option} value={option}>{option}</option>)}
              </ErpSearchableSelect>
            </ErpField>
          ) : dialog?.inputLabel && (
            <ErpField label={dialog.inputLabel}>
              <ErpTextarea className="min-h-24" value={value} onChange={(event) => setValue(event.target.value)} />
            </ErpField>
          )}
        </div>
      </ErpSheet>
    </>
  );
}
