'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ErpButton, ErpField, ErpInlineState, ErpInput, ErpLoading, ErpPagination, ErpSearchableSelect, ErpSection } from '@/components/erp';
import type { createSalesReportsAPI } from '@/lib/api';
import { normalizeDigits } from '@/lib/numberFormat';
import { getSalesOperationalErrorMessage } from '@/features/sales/salesOperationalError';
import { RtlHorizontalBarChart } from './RtlCharts';

type Product = { id: string; code: string; name: string };
type Bounds = { minRate: string; maxRate: string };
type PriceHistory = {
  total: number; totalPages: number; page: number; pageSize: number; grouped: boolean;
  distribution: { minRate: string; maxRate: string; count: number }[];
  rows: { id: string; contractId: string; contractNumber: string; customer: string; sellerName: string;
    soldAt: string; baseRateToman: string; canOpenSource: boolean }[];
};

const emptyBounds = { minRate: '', maxRate: '' };
const dateFormat = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Tehran',
});
const faNumber = new Intl.NumberFormat('fa-IR');
const normalizePrice = (text: string) => normalizeDigits(text).replace(/[,\s]/g, '');
const validPrice = (value: string) => value === '' || /^[0-9]{1,40}([.][0-9]{1,30})?$/.test(value);

function formatRate(rate: string) {
  const [whole, fraction] = rate.split('.');
  const integer = faNumber.format(BigInt(whole));
  return fraction ? integer + '٫' + fraction.replace(/[0-9]/g, digit => faNumber.format(Number(digit))) : integer;
}

export default function SalesProductPriceHistory({ api, filters }: {
  api: ReturnType<typeof createSalesReportsAPI>;
  filters?: Record<string, string>;
}) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Product>();
  const [options, setOptions] = useState<{ products: Product[]; hasMore: boolean }>();
  const [optionError, setOptionError] = useState('');
  const [draft, setDraft] = useState<Bounds>(emptyBounds);
  const [bounds, setBounds] = useState<Bounds>(emptyBounds);
  const [page, setPage] = useState(1);
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ key: string; page: number; data?: PriceHistory; error?: string }>();
  const minRate = normalizePrice(draft.minRate);
  const maxRate = normalizePrice(draft.maxRate);
  const validBounds = validPrice(minRate) && validPrice(maxRate);
  const productId = selected?.id;
  const query = useMemo(() => filters && productId && { ...filters, productId, ...bounds }, [bounds, filters, productId]);
  const queryKey = JSON.stringify(query);

  useEffect(() => {
    setOptions(undefined);
    setOptionError('');
    if (!filters) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.getProductPriceOptions({ ...filters, search }, controller.signal).then(({ data }) => {
        if (!controller.signal.aborted) setOptions(data.data);
      }).catch(error => {
        if (!controller.signal.aborted) setOptionError(getSalesOperationalErrorMessage(error, {
          failedAction: 'دریافت محصولات', nextStep: 'دوباره تلاش کنید.',
        }));
      });
    }, search ? 250 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [api, attempt, filters, search]);

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    api.getProductPriceHistory({ ...query, page }, controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setResult({ key: queryKey, page, data: data.data });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ key: queryKey, page, error: getSalesOperationalErrorMessage(error, {
        failedAction: 'دریافت سابقه قیمت پایه', nextStep: 'بازه قیمت را بررسی کنید و دوباره تلاش کنید.',
      }) });
    });
    return () => controller.abort();
  }, [api, attempt, page, query, queryKey]);

  const products = options?.products ?? [];
  const visible = selected && !products.some(item => item.id === selected.id) ? [selected, ...products] : products;
  const current = result?.key === queryKey ? result : undefined;
  const data = current?.data;
  const updateProduct = (id: string) => {
    setSelected(visible.find(product => product.id === id));
    setPage(1);
  };

  return <ErpSection title="سابقه قیمت پایه"
    description="نرخ پایه ثبت‌شده در ردیف فعلی قرارداد فروش قطعی، به تومان بر متر مربع">
    <form className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_1fr_1fr_auto]" onSubmit={event => {
      event.preventDefault();
      if (!validBounds) return;
      setPage(1);
      setBounds({ minRate, maxRate });
    }}>
      <ErpField label="محصول" className="min-w-0 sm:col-span-2 lg:col-span-1"
        hint={options?.hasMore ? 'برای یافتن محصول، نام یا کد آن را جست‌وجو کنید.' : undefined}>
        <ErpSearchableSelect aria-label="محصول" value={productId || ''} disabled={!filters}
          loading={!options && !optionError} onSearchChange={setSearch} filterLocally={false}
          onChange={event => updateProduct(event.target.value)}>
          <option value="">انتخاب محصول</option>
          {visible.map(product => <option key={product.id} value={product.id}>{product.name} · {product.code}</option>)}
        </ErpSearchableSelect>
      </ErpField>
      <ErpField label="کمترین قیمت" error={validPrice(minRate) ? undefined : 'قیمت معتبر وارد کنید.'}>
        <ErpInput inputMode="decimal" value={draft.minRate} onChange={event => setDraft(value => ({ ...value, minRate: event.target.value }))} />
      </ErpField>
      <ErpField label="بیشترین قیمت" error={validPrice(maxRate) ? undefined : 'قیمت معتبر وارد کنید.'}>
        <ErpInput inputMode="decimal" value={draft.maxRate} onChange={event => setDraft(value => ({ ...value, maxRate: event.target.value }))} />
      </ErpField>
      <ErpButton className="lg:mt-7" type="submit" label="اعمال بازه قیمت" variant="outline" disabled={!selected || !validBounds || !filters} />
    </form>
    {optionError && <ErpInlineState kind="error" title={optionError}
      action={{ label: 'تلاش دوباره', onClick: () => retry(value => value + 1) }} />}
    {query && current?.page === page && current.error && <ErpInlineState kind="error" title={current.error}
      action={{ label: 'تلاش دوباره', onClick: () => { setResult(undefined); retry(value => value + 1); } }} />}
    {data && data.total > 0 && <div className="space-y-2">
      <h3 className="font-bold">{data.grouped ? 'تعداد ردیف‌ها در بازه‌های قیمت پایه' : 'تعداد ردیف‌ها به تفکیک قیمت پایه'}</h3>
      <RtlHorizontalBarChart label="توزیع قیمت پایه فروش‌ها به تومان بر متر مربع"
        data={data.distribution.map(band => ({
          label: band.minRate === band.maxRate ? formatRate(band.minRate) : formatRate(band.minRate) + ' تا ' + formatRate(band.maxRate),
          value: band.count,
        }))} />
    </div>}
    {query && current?.page !== page && <div role="status" aria-label="در حال دریافت سابقه قیمت پایه"><ErpLoading /></div>}
    {data && current?.page === page && (data.total > 0 ? <>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[35rem] text-right text-sm">
          <thead><tr className="border-b sds-text-secondary">
            {['قرارداد', 'مشتری', 'فروشنده قطعی', 'تاریخ فروش', 'قیمت پایه (تومان بر متر مربع)'].map(label =>
              <th key={label} scope="col" className="px-3 py-3">{label}</th>)}
          </tr></thead>
          <tbody>{data.rows.map(row => <tr key={row.id} className="border-b">
            <td className="px-3 py-3">{row.canOpenSource
              ? <Link className="font-bold text-[var(--sds-accent)] underline" href={'/dashboard/sales/contracts/' + row.contractId}>{row.contractNumber}</Link>
              : row.contractNumber}</td>
            <td className="px-3 py-3">{row.customer}</td>
            <td className="px-3 py-3">{row.sellerName}</td>
            <td className="px-3 py-3"><bdi>{dateFormat.format(new Date(row.soldAt))}</bdi></td>
            <td className="px-3 py-3"><bdi>{formatRate(row.baseRateToman)}</bdi></td>
          </tr>)}</tbody>
        </table>
      </div>
      {data.totalPages > 1 && <ErpPagination currentPage={data.page} totalPages={data.totalPages}
        totalItems={data.total} itemsPerPage={data.pageSize} onPageChange={setPage} itemLabel="ردیف فروش" />}
    </> : <ErpInlineState kind="empty" title="ردیف فروشی با نرخ پایه ثبت‌شده در این دامنه یافت نشد." />)}
  </ErpSection>;
}
