'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { FaDownload } from 'react-icons/fa';
import { ErpButton, ErpCard, ErpField, ErpInlineState, ErpInput, ErpLoading, ErpTextarea } from '@/components/erp';
import { ThemeToggle } from '@/components/ThemeToggle';
import { publicSalesInvoicesAPI, type BuyerInvoiceConfirmationView, type BuyerInvoicePresentation } from '@/lib/api';
import BuyerInvoiceDetails from './BuyerInvoiceDetails';
import { downloadBlobResponse } from '@/lib/downloadFile';

const normalizeCode = (value: string) => value
  .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 1776))
  .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 1632))
  .replace(/[^0-9]/g, '').slice(0, 6);

export default function BuyerInvoiceConfirmationPage() {
  const { token } = useParams<{ token: string }>();
  return <BuyerInvoiceConfirmation key={token} token={token} />;
}

function BuyerInvoiceConfirmation({ token }: { token: string }) {
  const [confirmation, setConfirmation] = useState<BuyerInvoiceConfirmationView>();
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [ticket, setTicket] = useState<string>();
  const [invoice, setInvoice] = useState<BuyerInvoicePresentation>();
  const [reporting, setReporting] = useState(false);
  const [discrepancy, setDiscrepancy] = useState('');
  const [now, setNow] = useState(0);

  useEffect(() => {
    let mounted = true;
    publicSalesInvoicesAPI.getConfirmation(token).then(({ data }) => {
      if (mounted) setConfirmation(data);
    }).catch(() => {
      if (mounted) setError('لینک تأیید فاکتور در دسترس نیست.');
    }).finally(() => {
      if (mounted) setLoading(false);
    });
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, [token]);

  const perform = async (operation: () => Promise<void>, fallback: string) => {
    if (working) return;
    setWorking(true);
    setNotice('');
    setError('');
    try { await operation(); }
    catch { setError(fallback); }
    finally { setWorking(false); }
  };

  const loadInvoice = async (reviewTicket: string) => {
    const { data } = await publicSalesInvoicesAPI.getDetails(token, reviewTicket);
    setInvoice(data);
  };

  const verify = (event: React.FormEvent) => {
    event.preventDefault();
    if (code.length !== 6) return;
    void perform(async () => {
      const { data: { ticket } } = await publicSalesInvoicesAPI.verifyCode(token, code);
      setTicket(ticket);
      setCode('');
      await loadInvoice(ticket);
    }, 'کد معتبر نیست یا فاکتور در دسترس نیست. دوباره تلاش کنید یا کد جدید بگیرید.');
  };

  const resend = () => void perform(async () => {
    await publicSalesInvoicesAPI.resendCode(token);
    setCode('');
    setConfirmation(current => current && { ...current, resendAt: new Date(Date.now() + 60_000).toISOString() });
    setNotice('درخواست ارسال کد تازه به شماره ثبت‌شده ثبت شد.');
  }, 'ارسال مجدد انجام نشد. کمی صبر کنید و دوباره تلاش کنید.');

  const decide = (decision: 'CONFIRM' | 'DISCREPANCY') => {
    if (!ticket || !invoice) return;
    void perform(async () => {
      await publicSalesInvoicesAPI.decide(token, ticket, decision, discrepancy);
      setConfirmation(current => current && { ...current, status: decision === 'CONFIRM' ? 'CONFIRMED' : 'DISCREPANCY' });
      setReporting(false);
      window.scrollTo({ top: 0 });
    }, 'تصمیم ثبت نشد. اگر مهلت مشاهده تمام شده، دوباره کد بگیرید.');
  };

  const returnToCode = () => {
    setInvoice(undefined);
    setTicket(undefined);
    setReporting(false);
    setError('');
  };
  const pending = confirmation?.status === 'PENDING';

  return (
    <main dir="rtl" className="min-h-screen px-4 py-8 sm:py-10">
      <div className="mx-auto max-w-6xl space-y-5">
        <ErpCard className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="sds-text-primary text-xl font-bold sm:text-2xl">
              {confirmation ? `فاکتور فروش ${confirmation.invoiceNumber.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)])}` : 'تأیید فاکتور فروش'}
            </h1>
            <ThemeToggle />
          </div>
          {loading && <div role="status" aria-label="در حال دریافت فاکتور"><ErpLoading /></div>}
          {error && (!invoice || !pending) && <ErpInlineState kind="error" title={error} />}
          {notice && <p role="status" className="sds-text-primary">{notice}</p>}
          {confirmation?.status === 'CONFIRMED' && <p role="status">تأیید فاکتور ثبت شد.</p>}
          {confirmation?.status === 'DISCREPANCY' && <p role="status">مغایرت فاکتور ثبت شد.</p>}
          {pending && !ticket && (
            <form className="space-y-4" onSubmit={verify}>
              <ErpField label="کد پیامکی" hint={`کد ارسال‌شده به ${confirmation.maskedPhone} را وارد کنید.`}>
                <ErpInput dir="ltr" value={code} onChange={event => setCode(normalizeCode(event.target.value))}
                  inputMode="numeric" autoComplete="one-time-code" disabled={working} />
              </ErpField>
              <div className="flex flex-wrap gap-2">
                <ErpButton type="submit" label="مشاهده فاکتور" disabled={working || code.length !== 6} />
                <ErpButton type="button" variant="outline" disabled={working || now < Date.parse(confirmation.resendAt)}
                  onClick={resend} label="ارسال مجدد کد" />
              </div>
            </form>
          )}
          {ticket && !invoice && (working ? <ErpLoading /> : (
            <div className="flex flex-wrap gap-2">
              <ErpButton label="دریافت دوباره جزئیات" onClick={() => void perform(() => loadInvoice(ticket), 'جزئیات فاکتور در دسترس نیست.')} />
              <ErpButton label="بازگشت به دریافت کد" variant="ghost" onClick={returnToCode} />
            </div>
          ))}
        </ErpCard>
        {invoice && confirmation && <BuyerInvoiceDetails invoice={invoice} status={confirmation.status} download={ticket && !invoice.historicalNotice ? {
          label: 'دانلود PDF فاکتور', variant: 'outline', disabled: working, icon: FaDownload,
          onClick: () => void perform(async () => {
            const response = await publicSalesInvoicesAPI.getPdf(token, ticket);
            downloadBlobResponse(response, `dispatch-invoice-${invoice.invoiceNumber}.pdf`);
          }, 'دانلود فاکتور انجام نشد. مهلت مشاهده را بررسی کنید.'),
        } : undefined} />}
        {invoice && pending && (
          <ErpCard className="space-y-4 p-5">
            {error && <ErpInlineState kind="error" title={error} />}
            <h2 className="text-base font-semibold">نتیجهٔ بررسی فاکتور</h2>
            <div className="flex flex-wrap gap-2">
              <ErpButton label="تأیید فاکتور" disabled={working} onClick={() => decide('CONFIRM')} />
              <ErpButton label="اعلام مغایرت" disabled={working} variant="outline" onClick={() => setReporting(true)} />
              {error && <ErpButton label="بازگشت به دریافت کد" disabled={working} variant="ghost" onClick={returnToCode} />}
            </div>
            {reporting && (
              <div className="space-y-3">
                <ErpField label="شرح مغایرت" required>
                  <ErpTextarea maxLength={1000} value={discrepancy} onChange={event => setDiscrepancy(event.target.value)} />
                </ErpField>
                <ErpButton label="ثبت مغایرت" disabled={working || !discrepancy.trim()} onClick={() => decide('DISCREPANCY')} />
              </div>
            )}
          </ErpCard>
        )}
      </div>
    </main>
  );
}
