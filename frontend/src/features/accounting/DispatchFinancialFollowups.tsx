'use client';

import { useEffect, useState } from 'react';
import { ErpButton, ErpCard, ErpEmptyState, ErpInlineState, ErpLoading } from '@/components/erp';
import api from '@/lib/api';

type Followup = { discrepancy: boolean; contractId: string; contractNumber: string; href: string; loadings: Array<{ id: string; number: string }> };

export default function DispatchFinancialFollowups({ refreshKey }: { refreshKey: number }) {
  const [rows, setRows] = useState<Followup[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    const request = new AbortController();
    setRows(undefined);
    setError('');
    api.get<{ data: Followup[] }>('/accounting/dispatch-financial-followups', { signal: request.signal })
      .then(({ data }) => { if (!request.signal.aborted) setRows(data.data); })
      .catch(() => { if (!request.signal.aborted) setError('فهرست ثبت‌های مالی در انتظار دریافت نشد.'); });
    return () => request.abort();
  }, [refreshKey]);

  if (error) return <ErpInlineState kind="error" title={error} />;
  if (!rows) return <ErpLoading />;
  if (!rows.length) return <ErpEmptyState title="ثبت مالی معوق برای ارسال‌های حالت نبود حسابدار وجود ندارد." />;
  return <ul className="space-y-3">
    {rows.map(row => <li key={row.contractId}>
      <ErpCard className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <h2 className="font-semibold">قرارداد {row.contractNumber}</h2>
          <p className="text-sm sds-text-secondary">بارگیری‌ها {row.loadings.map(item => item.number).join('، ')}</p>
          {row.discrepancy && <ErpInlineState kind="stale" title="مبلغ یا ارز ثبت مالی با نسخهٔ قطعی قرارداد در زمان ارسال مغایرت دارد." />}
        </div>
        <ErpButton label={row.discrepancy ? "بررسی مغایرت مالی" : "پیگیری ثبت مالی"} href={row.href} />
      </ErpCard>
    </li>)}
  </ul>;
}
