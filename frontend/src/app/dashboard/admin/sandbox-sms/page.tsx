'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ErpButton, ErpCard, ErpEmptyState, ErpInlineState, ErpLoading, ErpPage, ErpSection, ErpSummaryGrid } from '@/components/erp';
import api from '@/lib/api';

type Message = {
  id: string;
  kind: 'DRIVER' | 'BUYER' | 'DELIVERY_RECEIPT';
  reference: string;
  recipient: string;
  code: string;
  buyerPath?: string;
  receivedAt: number;
  expiresAt: number;
};

const inboxSections = [
  { kind: 'DELIVERY_RECEIPT', title: 'کد تحویل محموله', referenceLabel: 'شناسه خروج' },
  { kind: 'DRIVER', title: 'پیامک راننده', referenceLabel: 'بارنامه' },
  { kind: 'BUYER', title: 'پیامک تأیید فاکتور خریدار', referenceLabel: 'فاکتور فروش' },
] as const;

const formatTime = new Intl.DateTimeFormat('fa-IR', { timeStyle: 'short', timeZone: 'Asia/Tehran' });

export default function SandboxSmsPage() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    setPending(true);
    setError('');
    try {
      const { data } = await api.get<{ data: Message[] }>('/dispatch-confirmation/sandbox/sms-inbox', { signal: current.signal });
      if (!current.signal.aborted) setMessages(data.data);
    } catch {
      if (!current.signal.aborted) {
        setMessages([]);
        setError('صندوق پیامک آزمایشی در دسترس نیست.');
      }
    } finally {
      if (!current.signal.aborted) setPending(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    return () => request.current?.abort();
  }, [refresh]);

  return <ErpPage title="صندوق پیامک آزمایشی"
    description="پس از درخواست کد راننده یا ثبت خروج بار، فهرست را به‌روز کنید."
    actions={[{ label: 'به‌روزرسانی', onClick: () => void refresh(), disabled: pending }]}>
    {error && <ErpInlineState kind="error" title={error} />}
    {pending && <ErpLoading />}
    {!pending && !error && inboxSections.map(({ kind, title, referenceLabel }) => {
      const group = messages.filter(message => message.kind === kind && message.expiresAt > Date.now());
      return <ErpSection key={kind} title={title}>
        {group.length === 0 ? <ErpEmptyState title="پیامک فعالی در صندوق نیست." /> : (
          <ul className="space-y-3">
            {group.map(message => (
              <li key={message.id}>
                <ErpCard className="space-y-3 p-4">
                  <ErpSummaryGrid columns={4} items={[
                    { label: referenceLabel, value: <bdi className="[overflow-wrap:anywhere]">{message.reference}</bdi> },
                    { label: 'گیرنده', value: <bdi dir="ltr">{message.recipient}</bdi> },
                    { label: 'کد یک‌بارمصرف', value: <bdi dir="ltr">{message.code}</bdi> },
                    { label: 'زمان دریافت', value: formatTime.format(message.receivedAt) },
                  ]} />
                  {message.buyerPath && <ErpButton variant="outline" label="باز کردن لینک تأیید فاکتور" href={message.buyerPath} />}
                </ErpCard>
              </li>
            ))}
          </ul>
        )}
      </ErpSection>;
    })}
  </ErpPage>;
}
