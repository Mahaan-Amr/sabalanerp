'use client';

import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import { FaFilePdf } from 'react-icons/fa';
import { ErpButton, ErpEmptyState, ErpField, ErpGlassDropdowns, ErpInlineState, ErpInput,
  ErpListContent, ErpLoading, ErpPage, ErpSection, ErpSearchableSelect, ErpSegmentedControl } from '@/components/erp';
import PersianCalendar from '@/components/PersianCalendar';
import api from '@/lib/api';
import { downloadBlobResponse } from '@/lib/downloadFile';
import { userFacingError } from '@/features/dispatch/userFacingError';

type Amount = { unit: string; loaded: string; returned: string; corrections: string; net: string };
type Metrics = { loadingCount: number; exitCount: number; returnCount: number; reviewCount: number; amounts: Amount[] };
type Event = Metrics & { id: string; kind: string; loading: string; date: string; buyerOutcome?: string };
type Product = Metrics & { key: string; code: string; name: string; events: Event[] };
type Stone = Metrics & { name: string; products: Product[] };
type Seller = Metrics & { id: string; name: string; partner: boolean; stones: Stone[] };
type Filters = { from?: string; to?: string; mode: 'exit' | 'finalized'; state?: 'valid' | 'cancelled';
  seller?: string; stone?: string; product?: string; source?: string; sort?: string; unit?: string };
type Report = { filters: Filters; generatedAt: string; totals: Metrics; sellers: Seller[]; options: { id: string; name: string }[] };

const number = (value: string | number) => String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  .replace(/^(-?\d+)/, integer => integer.replace(/\B(?=(\d{3})+(?!\d))/g, '٬'))
  .replace('.', '٫').replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
const date = (value: string, time = false) => new Date(value).toLocaleString('fa-IR', {
  timeZone: 'Asia/Tehran', dateStyle: 'medium', ...(time ? { timeStyle: 'short' } : {}),
});
const units: Record<string, string> = { squareMeter: 'مترمربع', meter: 'متر', count: 'عدد', ton: 'تن', cubicMeter: 'مترمکعب' };
const amount = (row: Metrics, key: keyof Omit<Amount, 'unit'>) =>
  row.amounts.map(item => `${number(item[key])} ${units[item.unit] || item.unit}`.trim()).join(' · ') || '—';
const eventName: Record<string, string> = { exit: 'خروج واقعی', finalized: 'نهایی‌سازی', return: 'مرجوعی قطعی', correction: 'اصلاح مقدار', review: 'نیازمند بررسی' };

function metricsColumns<T extends Metrics>(exit: boolean) {
  return [
    { id: 'loadings', header: 'بارگیری یکتا', cell: (row: T) => number(row.loadingCount) },
    ...(exit ? [{ id: 'exits', header: 'خروج خودرو', cell: (row: T) => number(row.exitCount) }] : []),
    { id: 'quantity', header: exit ? 'مقدار خروج' : 'مقدار نهایی‌شده', cell: (row: T) => amount(row, 'loaded') },
    ...(exit ? [
      { id: 'returns', header: 'تعداد مرجوعی', cell: (row: T) => number(row.returnCount) },
      { id: 'returned', header: 'مقدار مرجوعی', cell: (row: T) => amount(row, 'returned') },
      { id: 'correction', header: 'اصلاح مقدار', cell: (row: T) => amount(row, 'corrections') },
      { id: 'net', header: 'ارسال خالص', cell: (row: T) => amount(row, 'net') },
    ] : []),
    { id: 'review', header: 'نیازمند بررسی', cell: (row: T) => number(row.reviewCount) },
  ];
}

const buyerOutcome: Record<string, string> = { confirmed: 'تأیید خریدار', historical: 'تأیید تاریخی به اعلام مدیریت', returned: 'برگشت خورده' };

const defaultFilters: Filters = { mode: 'exit' };

export default function SellerLoadingAnalysis({ workspace }: { workspace: 'logistics' | 'sales' }) {
  const endpoint = `/${workspace}/reports/seller-loadings`;
  const [filters, setFilters] = useState<Filters>(defaultFilters);
  const [draft, setDraft] = useState<Filters>(defaultFilters);
  const [report, setReport] = useState<Report>();
  const [pending, setPending] = useState(true);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [sellerId, setSellerId] = useState<string>();
  const [stoneName, setStoneName] = useState<string>();
  const [productKey, setProductKey] = useState<string>();

  useEffect(() => {
    const abort = new AbortController();
    setPending(true);
    setError('');
    setDenied(false);
    setReport(undefined);
    api.get<{ data: Report }>(endpoint, { params: filters, signal: abort.signal })
      .then(({ data }) => {
        if (abort.signal.aborted) return;
        setReport(data.data);
        setDraft(current => ({ ...current, from: current.from ?? data.data.filters.from, to: current.to ?? data.data.filters.to }));
      })
      .catch(error => {
        if (abort.signal.aborted) return;
        setDenied(isAxiosError(error) && error.response?.status === 403);
        setError(userFacingError(error, 'دریافت تحلیل بارگیری ناموفق بود.'));
      })
      .finally(() => { if (!abort.signal.aborted) setPending(false); });
    return () => abort.abort();
  }, [endpoint, filters, retry]);

  const invalidDateRange = Boolean(draft.from && draft.to && draft.from > draft.to);
  const apply = (value: Filters) => {
    setFilters(value);
    setDraft(value);
    setSellerId(undefined);
    setStoneName(undefined);
    setProductKey(undefined);
  };
  const pdf = async () => {
    setExporting(true);
    setDownloadError('');
    try {
      const result = await api.get<Blob>(endpoint + '/export.pdf', { params: report?.filters, responseType: 'blob' });
      downloadBlobResponse(result, 'seller-loading-analysis.pdf');
    } catch (error) {
      setDownloadError(userFacingError(error, 'دریافت PDF تحلیل ناموفق بود.'));
    } finally { setExporting(false); }
  };

  const seller = report?.sellers.find(item => item.id === sellerId);
  const stone = seller?.stones.find(item => item.name === stoneName);
  const product = stone?.products.find(item => item.key === productKey);
  const exit = report?.filters.mode !== 'finalized';
  const empty = <ErpEmptyState title="بارگیری منطبق با فیلترها پیدا نشد." />;

  if (denied) return <ErpPage appearance="glass" title="تحلیل بارگیری فروشندگان" backHref={`/dashboard/${workspace}/reports`}>
    <ErpInlineState kind="permission" title={error} />
  </ErpPage>;

  return <ErpGlassDropdowns><ErpPage appearance="glass" title="تحلیل بارگیری فروشندگان"
    backHref={`/dashboard/${workspace}/reports`}
    actions={report ? [{ label: 'PDF تحلیل', onClick: pdf, disabled: exporting }] : []}>
    <ErpSection title="فیلترهای تحلیل">
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        if (!invalidDateRange) apply({ ...draft });
      }}>
        <ErpSegmentedControl value={draft.mode} onChange={mode => apply({ ...filters, from: report?.filters.from ?? filters.from,
          to: report?.filters.to ?? filters.to, mode, state: 'valid', ...(mode === 'finalized' && filters.sort === 'returns' ? { sort: 'count' } : {}) })}
          options={[{ value: 'exit', label: 'خروج ثبت‌شده' }, { value: 'finalized', label: 'بارگیری نهایی‌شده' }]} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {(['from', 'to'] as const).map(field => <ErpField key={field} label={field === 'from' ? 'از تاریخ' : 'تا تاریخ'}>
            <PersianCalendar value={draft[field]} valueFormat="gregorian"
              onChange={value => setDraft(current => ({ ...current, [field]: value }))} />
          </ErpField>)}
          <ErpField label="فروشنده"><ErpSearchableSelect aria-label="فروشنده" value={draft.seller || ''}
            onChange={event => setDraft(current => ({ ...current, seller: event.target.value }))}>
            <option value="">همه فروشنده‌های مجاز</option>
            {report?.options.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
          </ErpSearchableSelect></ErpField>
          <ErpField label="مسیر فروش"><ErpSearchableSelect aria-label="مسیر فروش" searchable={false} value={draft.source || ''}
            onChange={event => setDraft(current => ({ ...current, source: event.target.value }))}>
            <option value="">همه مسیرها</option><option value="ordinary">فروش داخلی</option><option value="partner">فروش همکار</option>
          </ErpSearchableSelect></ErpField>
          {([{ id: 'stone', label: 'نوع سنگ' }, { id: 'product', label: 'شماره یا نام محصول' }] as const).map(field =>
            <ErpField key={field.id} label={field.label}><ErpInput value={draft[field.id] || ''} maxLength={200}
              onChange={event => setDraft(current => ({ ...current, [field.id]: event.target.value }))} /></ErpField>)}
          <ErpField label="واحد"><ErpSearchableSelect aria-label="واحد" searchable={false} value={draft.unit || ''}
            onChange={event => setDraft(current => ({ ...current, unit: event.target.value }))}>
            <option value="">همه واحدها</option>{Object.entries(units).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </ErpSearchableSelect></ErpField>
          <ErpField label="مرتب‌سازی"><ErpSearchableSelect aria-label="مرتب‌سازی" searchable={false} value={draft.sort || 'count'}
            onChange={event => setDraft(current => ({ ...current, sort: event.target.value }))}>
            <option value="count">تعداد بارگیری</option><option value="quantity">مقدار به تفکیک واحد</option>
            {draft.mode === 'exit' && <option value="returns">تعداد مرجوعی</option>}
          </ErpSearchableSelect></ErpField>
          {draft.mode === 'finalized' && <ErpField label="وضعیت بارگیری">
            <ErpSearchableSelect aria-label="وضعیت بارگیری" searchable={false} value={draft.state || 'valid'}
              onChange={event => setDraft(current => ({ ...current, state: event.target.value as Filters['state'] }))}>
              <option value="valid">معتبر</option><option value="cancelled">لغوشده</option>
            </ErpSearchableSelect>
          </ErpField>}
        </div>
        {invalidDateRange && <ErpInlineState kind="error" title="تاریخ شروع باید قبل از تاریخ پایان یا برابر آن باشد." />}
        <div className="flex flex-wrap gap-2">
          <ErpButton label="اعمال فیلتر" type="submit" disabled={invalidDateRange || pending} />
          <ErpButton label="پاک کردن فیلترها" type="button" variant="ghost" onClick={() => apply({ mode: draft.mode })} />
        </div>
      </form>
    </ErpSection>
    {downloadError && <ErpInlineState kind="error" title={downloadError} />}
    {error && <ErpInlineState kind="error" title={error} action={{ label: 'تلاش دوباره', onClick: () => setRetry(value => value + 1) }} />}
    {pending && <ErpLoading />}
    {report && <>
      {report.totals.reviewCount > 0 && <ErpInlineState kind="stale"
        title={`جمع بر اساس مقادیر قطعی است. ${number(report.totals.reviewCount)} قلم نیازمند بررسی سابقه‌اند.`} />}
      <ErpSection title="فروشنده‌ها" description={`${date(report.filters.from!)} تا ${date(report.filters.to!)}`}>
        <ErpListContent rows={[...report.sellers, { ...report.totals, id: 'total', name: 'جمع یکتای کل', partner: false, stones: [] }]} rowKey={row => row.id}
          columns={[{ id: 'seller', header: 'فروشنده', cell: (row: Seller) => row.id === 'total' ? row.name :
            <ErpButton label={row.partner ? row.name + ' · همکار' : row.name} variant={sellerId === row.id ? 'soft' : 'ghost'} onClick={() => {
              setSellerId(row.id); setStoneName(undefined); setProductKey(undefined);
            }} /> }, ...metricsColumns<Seller>(exit)]} density="compact" />
      </ErpSection>
      {seller && <ErpSection title={`نوع سنگ · ${seller.name}`}>
        <ErpListContent rows={seller.stones} rowKey={row => row.name} density="compact" emptyState={empty}
          columns={[{ id: 'stone', header: 'نوع سنگ', cell: (row: Stone) =>
            <ErpButton label={row.name} variant={stoneName === row.name ? 'soft' : 'ghost'} onClick={() => {
              setStoneName(row.name); setProductKey(undefined);
            }} /> }, ...metricsColumns<Stone>(exit)]} />
      </ErpSection>}
      {stone && <ErpSection title={`محصولات · ${stone.name}`}>
        <ErpListContent rows={stone.products} rowKey={row => row.key} density="compact" emptyState={empty}
          columns={[{ id: 'product', header: 'شماره محصول', cell: (row: Product) =>
            <ErpButton label={[row.code, row.name].filter(Boolean).join(' · ') || 'محصول ثبت‌نشده'}
              variant={productKey === row.key ? 'soft' : 'ghost'} onClick={() => setProductKey(row.key)} /> }, ...metricsColumns<Product>(exit)]} />
      </ErpSection>}
      {product && <ErpSection title={`سوابق · ${product.code || product.name}`}>
        <ErpListContent rows={product.events} rowKey={row => row.id} density="compact" emptyState={empty} columns={[
          { id: 'loading', header: 'شماره بارگیری', cell: (row: Event) => row.loading || '—' },
          { id: 'date', header: 'تاریخ رویداد', cell: (row: Event) => date(row.date, true) },
          { id: 'event', header: 'رویداد', cell: (row: Event) => eventName[row.kind] },
          ...(exit ? [{ id: 'buyer', header: 'وضعیت تحویل', cell: (row: Event) => buyerOutcome[row.buyerOutcome ?? ''] || '—' }] : []),
          { id: 'volume', header: 'مقدار', cell: (row: Event) => row.kind === 'review' ? '—' :
            amount(row, row.kind === 'return' ? 'returned' : row.kind === 'correction' ? 'corrections' : 'loaded') },
        ]} />
      </ErpSection>}
    </>}
  </ErpPage></ErpGlassDropdowns>;
}
