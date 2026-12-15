'use client';

import { useEffect, useRef, useState } from 'react';
import { ErpButton, ErpFieldView, ErpInlineState, ErpSection } from '@/components/erp';
import { dispatchCaseReference } from '@/features/dispatch-case/dispatchCasePresentation';
import api from '@/lib/api';
import { downloadBlobResponse } from '@/lib/downloadFile';

type Invoice = { id: string; number: string; loadingNumber: string };

export default function SellerDispatchInvoices({ contractId }: { contractId: string }) {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const base = `/sales/contracts/${encodeURIComponent(contractId)}/dispatch-invoices`;

  useEffect(() => {
    let current = true;
    setInvoices([]);
    setError('');
    api.get<{ data: Invoice[] }>(base).then(({ data }) => {
      if (current) setInvoices(data.data);
    }).catch(error => {
      if (current && error.response?.status !== 404) setError('فاکتورهای ارسالی دریافت نشد.');
    });
    return () => { current = false; };
  }, [base]);

  const open = async (invoice: Invoice, download: boolean) => {
    if (inFlight.current) return;
    const tab = download ? null : window.open('', '_blank');
    if (!download && !tab) {
      setError('مرورگر پنجرهٔ فاکتور را مسدود کرد.');
      return;
    }
    if (tab) tab.opener = null;
    inFlight.current = true;
    setPending(true);
    setError('');
    try {
      const response = await api.get<Blob>(`${base}/${invoice.id}/pdf`, { responseType: 'blob' });
      if (tab) {
        const url = URL.createObjectURL(response.data);
        tab.location.href = url;
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } else {
        downloadBlobResponse(response, `dispatch-invoice-${invoice.number}.pdf`);
      }
    } catch {
      tab?.close();
      setError('فایل فاکتور در دسترس نیست.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  if (!invoices.length && !error) return null;
  return <ErpSection title="فاکتورهای فروش ارسالی">
    {error && <ErpInlineState kind="error" title={error} />}
    <ul className="space-y-3">
      {invoices.map(invoice => <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-3">
        <ErpFieldView label={dispatchCaseReference(invoice.loadingNumber)} value={`فاکتور ${invoice.number}`} />
        <div className="flex flex-wrap gap-2">
          <ErpButton label="مشاهده فاکتور" variant="outline" disabled={pending} onClick={() => void open(invoice, false)} />
          <ErpButton label="دانلود فاکتور" disabled={pending} onClick={() => void open(invoice, true)} />
        </div>
      </li>)}
    </ul>
  </ErpSection>;
}
