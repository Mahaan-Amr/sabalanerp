import React, { useState } from 'react';
import { ErpButton } from '@/components/erp';

export function CustomerReferences({ values }: { values: Record<string, string | undefined | null> }) {
  const [message,setMessage] = useState('');
  const entries = Object.entries(values).filter(([,id])=>id);
  if (!entries.length) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(entries.length === 1 ? entries[0][1]! : entries.map(([name,id])=>name+' '+id).join('\n'));
      setMessage('کپی شد');
    } catch { setMessage('دسترسی به کپی‌کردن در مرورگر بسته است.'); }
  };
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    <ErpButton size="compact" tone="neutral" label={entries.length===1 ? 'کپی شناسه '+entries[0][0] : 'کپی شناسه‌ها'} onClick={copy} />
    <span role="status">{message}</span>
  </div>;
}
