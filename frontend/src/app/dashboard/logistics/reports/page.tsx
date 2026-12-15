'use client';

import { useEffect, useRef, useState } from 'react';
import { FaFilePdf, FaFilter } from 'react-icons/fa';
import {
  ErpBadge, ErpButton, ErpEmptyState, ErpField, ErpGlassDropdowns, ErpInlineState,
  ErpInput, ErpListContent, ErpLoading, ErpPage, ErpPagination, ErpPersianDateField, ErpSearchableSelect,
  ErpSection, ErpSegmentedControl, ErpSheet,
} from '@/components/erp';
import {
  logisticsReportsAPI, type ReportContract, type ReportFilters, type ReportPage, type ReportRow,
  type ReportTotal, type ReportView,
} from '@/features/logistics/logisticsReportsApi';
import { userFacingError } from '@/features/dispatch/userFacingError';
import { downloadBlobResponse } from '@/lib/downloadFile';
import { isAxiosError } from 'axios';

const date = (value: string, time = false) => new Date(value).toLocaleString('fa-IR', {
  timeZone: 'Asia/Tehran', dateStyle: 'medium', ...(time ? { timeStyle: 'short' } : {}),
});
const number = (value: string | number) => String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  .replace(/^(-?\d+)/, integer => integer.replace(/\B(?=(\d{3})+(?!\d))/g, '٬'))
  .replace('.', '٫').replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
const unit = (value: string) => ({
  squareMeter: 'مترمربع', 'm²': 'مترمربع', m2: 'مترمربع', meter: 'متر', m: 'متر', ton: 'تن', count: 'عدد',
  piece: 'عدد', cubicMeter: 'مترمکعب',
}[value] || value || 'واحد ثبت‌نشده');
const amount = (quantity: string | null, quantityUnit: string) => quantity == null ? '—' :
  [number(quantity), unit(quantityUnit)].join(' ');

const advancedFields = [
  ['stone', 'نوع سنگ'], ['mine', 'معدن'], ['product', 'شماره محصول'],
  ['contract', 'شماره قرارداد'], ['customer', 'مشتری یا همکار'], ['project', 'پروژه'],
] as const;
const shipmentStates = [
  ['remaining', 'دارای مانده'], ['none', 'بدون ارسال'], ['partial', 'ارسال ناقص'], ['complete', 'ارسال کامل'],
  ['closed', 'قراردادهای بسته'],
] as const;
const sorts = [
  ['date:desc', 'جدیدترین قرارداد'], ['date:asc', 'قدیمی‌ترین قرارداد'],
  ['remaining:desc', 'بیشترین مانده'], ['remaining:asc', 'کمترین مانده'],
  ['shipped:desc', 'بیشترین ارسال'], ['shipped:asc', 'کمترین ارسال'],
  ['contract:desc', 'شماره قرارداد، نزولی'], ['contract:asc', 'شماره قرارداد، صعودی'],
] as const;
const modes = [{ value: 'stone', label: 'خلاصه سنگ و معدن' }, { value: 'product', label: 'محصولات' },
  { value: 'contracts', label: 'قراردادها' }] as const;
const summarySorts = [['date:desc', 'نام سنگ و معدن'], ...sorts.filter(([value]) => value.startsWith('remaining:') || value.startsWith('shipped:'))] as const;
const detailModes = [{ value: 'items', label: 'اقلام قرارداد' }, { value: 'history', label: 'سوابق خروج و اصلاحات' }] as const;

function DateFields({ filters, onChange }: { filters: ReportFilters; onChange: (field: 'from' | 'to', value: string) => void }) {
  return <div className="grid gap-3 sm:grid-cols-2">
    {([['from', 'خروج از تاریخ'], ['to', 'خروج تا تاریخ']] as const).map(([field, label]) =>
      <ErpPersianDateField key={field} label={label} value={filters[field] || ''} onChange={value => onChange(field, value)}
        valueFormat="iso-date" clearable />)}
  </div>;
}

const invalidRange = (filters: ReportFilters) => Boolean(filters.from && filters.to && filters.from > filters.to);
const detailFilter = ({ from, to }: ReportFilters): ReportFilters => ({ from, to });

export default function LogisticsReportsPage() {
  const [filters, setFilters] = useState<ReportFilters>({});
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<ReportFilters>({});
  const [panelOpen, setPanelOpen] = useState(false);
  const panelTrigger = useRef<HTMLDivElement>(null);
  const [listView, setListView] = useState<'stone' | 'product' | 'contracts'>('stone');
  const [detailView, setDetailView] = useState<'items' | 'history'>('items');
  const [selected, setSelected] = useState<ReportRow['contract']>();
  const [detailDates, setDetailDates] = useState<ReportFilters>({});
  const [detailDraft, setDetailDraft] = useState<ReportFilters>({});
  const [page, setPage] = useState(1);
  const [report, setReport] = useState<ReportPage>();
  const [pending, setPending] = useState(true);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState('');
  const [revision, retry] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const view: ReportView = selected ? detailView : listView;
  const viewSorts = view === 'contracts' ? sorts : summarySorts;

  useEffect(() => {
    const controller = new AbortController();
    setPending(true);
    setError('');
    setDenied(false);
    setReport(undefined);
    logisticsReportsAPI.read(view, selected ? detailDates : filters, selected ? 1 : page, controller.signal, selected?.key)
      .then(({ data }) => { if (!controller.signal.aborted) setReport(data.data); })
      .catch(error => {
        if (controller.signal.aborted) return;
        setDenied(isAxiosError(error) && error.response?.status === 403);
        setError(userFacingError(error, 'دریافت گزارش لجستیک ناموفق بود.'));
      }).finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [selected, detailDates, filters, page, revision, view]);

  const apply = (next: ReportFilters) => {
    setFilters(next);
    setQuery(next.q || '');
    setPage(1);
    setReport(undefined);
  };
  const changeView = (value: typeof listView) => { setListView(value); setPage(1); setReport(undefined); };
  const openContract = (contract: ReportRow['contract']) => {
    setDetailDates(detailFilter(filters));
    setDetailDraft(detailFilter(filters));
    setDetailView('items');
    setReport(undefined);
    setExportError('');
    setSelected(contract);
  };
  const closeContract = () => { setReport(undefined); setExportError(''); setSelected(undefined); };
  const exportPdf = async () => {
    setExporting(true);
    setExportError('');
    try {
      const response = await logisticsReportsAPI.pdf(selected ? detailDates : filters, selected?.key);
      downloadBlobResponse(response, selected ? 'logistics-contract.pdf' : 'logistics-report.pdf');
    } catch (error) {
      setExportError(userFacingError(error, 'دریافت PDF ناموفق بود. دوباره تلاش کنید.'));
    } finally { setExporting(false); }
  };

  const drill = (row: ReportTotal) => {
    apply({ ...filters, stone: row.stoneName, stoneKey: row.stoneCode || row.stoneName,
      mine: row.mineName || undefined, mineKey: row.mineCode ? 'code:' + row.mineCode : 'name:' + row.mineName,
      product: row.productCode || undefined, unit: row.unit || undefined });
    changeView(view === 'stone' ? 'product' : 'contracts');
  };
  const editDraft = (field: keyof ReportFilters, value: string | undefined) => setDraft(current => ({
    ...current, [field]: value, ...(field === 'stone' ? { stoneKey: undefined } : {}), ...(field === 'mine' ? { mineKey: undefined } : {}),
  }));
  const activeFields = [
    ...advancedFields.map(([key, label]) => ({ label, value: filters[key] || (key === 'mine' && filters.mineKey === 'name:' ? 'ثبت‌نشده' : ''),
      clear: () => apply({ ...filters, [key]: undefined, ...(key === 'stone' ? { stoneKey: undefined } : {}),
        ...(key === 'mine' ? { mineKey: undefined } : {}) }) })),
    { label: 'واحد', value: filters.unit ? unit(filters.unit) : '', clear: () => apply({ ...filters, unit: undefined }) },
    { label: 'خروج', value: filters.from || filters.to ? [filters.from && date(filters.from), filters.to && date(filters.to)].filter(Boolean).join(' تا ') : '',
      clear: () => apply({ ...filters, from: undefined, to: undefined }) },
  ].filter(field => field.value);
  const period = Boolean((selected ? detailDates : filters).from || (selected ? detailDates : filters).to);
  const empty = <ErpEmptyState title={view === 'contracts' ? 'قرارداد منطبق پیدا نشد.' : 'قلم منطبق پیدا نشد.'} />;
  const detailRows = (report?.records || []) as ReportRow[];
  const movements = detailRows.flatMap(row => (row.movements || []).map(event => ({ ...event, key: row.id + event.id,
    unit: row.unit, product: [row.productCode, row.productName].filter(Boolean).join(' · ') })))
    .sort((a, b) => b.date.localeCompare(a.date));

  return <ErpGlassDropdowns><ErpPage appearance="glass" title={selected ? 'گزارش قرارداد ' + selected.number : 'گزارش‌های لجستیک'}
    backHref={selected ? undefined : '/dashboard/logistics'} onBack={selected ? closeContract : undefined}
    description={selected ? [selected.customer, selected.project, selected.partner].filter(Boolean).join(' · ') : undefined}
    actions={denied ? [] : [
      ...(!selected ? [{ label: 'تحلیل بارگیری فروشندگان', href: '/dashboard/logistics/reports/seller-loadings', variant: 'outline' as const }] : []),
      ...(report ? [{ label: selected ? 'PDF قرارداد' : 'PDF گزارش', icon: FaFilePdf, onClick: exportPdf, disabled: exporting }] : []),
    ]}>
    {exportError && <ErpInlineState kind="error" title={exportError} />}
    {!denied && (selected ? <>
      <ErpSegmentedControl value={detailView} onChange={value => { setDetailView(value); setReport(undefined); }} options={[...detailModes]} />
      {detailView === 'history' && <ErpSection title="بازه خروج">
        <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          if (!invalidRange(detailDraft)) setDetailDates(detailDraft);
        }}>
          <DateFields filters={detailDraft} onChange={(field, value) => setDetailDraft(current => ({ ...current, [field]: value }))} />
          {invalidRange(detailDraft) && <ErpInlineState kind="error" title="تاریخ شروع باید قبل از تاریخ پایان یا برابر آن باشد." />}
          <ErpButton label="اعمال بازه" type="submit" disabled={invalidRange(detailDraft)} />
        </form>
      </ErpSection>}
    </> : <>
      <ErpSegmentedControl value={listView} onChange={changeView} options={[...modes]} />
      <ErpSection>
        <form className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]" onSubmit={event => {
          event.preventDefault(); apply({ ...filters, q: query.trim() });
        }}>
          <ErpField label="جست‌وجو">
            <ErpInput value={query} maxLength={200} onChange={event => setQuery(event.target.value)} placeholder="سنگ، معدن، محصول یا قرارداد" />
          </ErpField>
          <ErpField label="وضعیت ارسال"><ErpSearchableSelect aria-label="وضعیت ارسال" searchable={false} value={filters.status || ''}
            onChange={event => apply({ ...filters, status: event.target.value })}>
            <option value="">همه وضعیت‌ها</option>
            {shipmentStates.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </ErpSearchableSelect></ErpField>
          <ErpField label="مرتب‌سازی"><ErpSearchableSelect aria-label="مرتب‌سازی" searchable={false}
            value={viewSorts.some(([value]) => value === `${filters.sort}:${filters.direction}`) ? `${filters.sort}:${filters.direction}` : 'date:desc'} onChange={event => {
              const [sort, direction] = event.target.value.split(':');
              apply({ ...filters, sort, direction });
            }}>
            {viewSorts.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </ErpSearchableSelect></ErpField>
          <div className="flex flex-wrap gap-2" ref={panelTrigger}>
            <ErpButton label="جست‌وجو" type="submit" />
            <ErpButton label="فیلترها" type="button" icon={FaFilter} variant="outline" onClick={() => {
              setDraft({ ...filters, q: query.trim() }); setPanelOpen(true);
            }} />
          </div>
        </form>
        {(activeFields.length > 0 || filters.q || filters.status) && <div className="mt-3 flex flex-wrap gap-2">
          {activeFields.map(({ label, value, clear }) => <ErpButton key={label} label={`حذف ${label} · ${value}`} onClick={clear} variant="soft" />)}
          <ErpButton label="پاک کردن فیلترها" onClick={() => apply({})} variant="ghost" />
        </div>}
      </ErpSection>
      <ErpSheet open={panelOpen} onClose={() => setPanelOpen(false)} title="فیلترهای گزارش" appearance="form"
        returnFocusElement={panelTrigger.current?.querySelector<HTMLButtonElement>('button:last-child') ?? null}>
        <form className="space-y-4" onSubmit={event => {
          event.preventDefault();
          if (!invalidRange(draft)) { apply(draft); setPanelOpen(false); }
        }}>
          <div className="grid gap-3 sm:grid-cols-2">
            {advancedFields.map(([field, label]) => <ErpField key={field} label={label}>
              <ErpInput value={draft[field] || ''} maxLength={200} onChange={event => editDraft(field, event.target.value)} />
            </ErpField>)}
            <ErpField label="واحد"><ErpSearchableSelect aria-label="واحد" searchable={false} value={draft.unit || ''}
              onChange={event => editDraft('unit', event.target.value)}>
              <option value="">همه واحدها</option>
              {Array.from(new Set(['meter', 'squareMeter', 'count', 'ton', 'cubicMeter', draft.unit || '']))
                .filter(Boolean).map(value => <option key={value} value={value}>{unit(value)}</option>)}
            </ErpSearchableSelect></ErpField>
          </div>
          <DateFields filters={draft} onChange={editDraft} />
          {invalidRange(draft) && <ErpInlineState kind="error" title="تاریخ شروع باید قبل از تاریخ پایان یا برابر آن باشد." />}
          <ErpButton label="اعمال فیلترها" type="submit" disabled={invalidRange(draft)} />
        </form>
      </ErpSheet>
    </>)}

    {error && <ErpInlineState kind={denied ? 'permission' : 'error'} title={error}
      action={denied ? undefined : { label: 'تلاش دوباره', onClick: () => retry(value => value + 1) }} />}
    {pending && <ErpLoading />}
    {report && <>
      {(view === 'stone' || view === 'product') && <ErpSection title="خلاصه تعهدها" description={`جمع مقادیر تأییدشده · ${date(report.at, true)}`}>
        <ErpListContent rows={report.records as ReportTotal[]} rowKey={row => row.key} density="compact" emptyState={empty} columns={[
          { id: 'name', header: view === 'stone' ? 'سنگ و معدن' : 'محصول', mobilePlacement: 'header',
            cell: row => <ErpButton label={view === 'stone' ? [row.stoneName, row.mineName || row.mineCode || 'معدن ثبت‌نشده'].join(' · ')
              : [row.productCode, row.productName].filter(Boolean).join(' · ') || row.stoneName}
              variant="ghost" onClick={() => drill(row)} /> },
          { id: 'unit', header: 'واحد', cell: row => unit(row.unit) },
          { id: 'remaining', header: 'مانده ارسال', cell: row => <strong>{row.remaining === null ? '—' : number(row.remaining)}</strong> },
          { id: 'committed', header: 'تعهد', cell: row => row.contracted === null ? '—' : number(row.contracted) },
          { id: 'shipped', header: 'ارسال‌شده', cell: row => row.shipped === null ? '—' : number(row.shipped) },
          { id: 'excess', header: 'ارسال مازاد', cell: row => row.excess === null ? '—' : number(row.excess) },
        ]} />
      </ErpSection>}
      {view === 'contracts' && <ErpSection title="قراردادها" description={`${number(report.contractCount)} قرارداد`}>
        {period && <p className="mb-3 text-sm sds-text-secondary">بازهٔ خروج فقط ستون «خروج در بازه» را محدود می‌کند.</p>}
        <ErpListContent rows={report.records as ReportContract[]} rowKey={row => row.contract.key} density="compact" emptyState={empty} columns={[
          { id: 'contract', header: 'قرارداد', mobilePlacement: 'header', cell: row => <>
            <ErpButton label={row.contract.number} variant="ghost" onClick={() => openContract(row.contract)} />
            <p className="font-semibold">{row.contract.customer}</p>
            <p className="text-sm sds-text-secondary">{[row.contract.project, row.contract.partner].filter(Boolean).join(' · ')}</p>
            <p className="text-sm sds-text-secondary">{date(row.contract.date)}</p>
            {row.contract.financialPending && <ErpBadge tone="warning">در انتظار تأیید مالی</ErpBadge>}
            {!row.contract.active && <ErpBadge>قرارداد بسته</ErpBadge>}
          </> },
          ...([['remaining', 'مانده ارسال'], ['contracted', 'تعهد'], ['shipped', 'ارسال‌شده'],
            ...(period ? [['periodShipped', 'خروج در بازه']] : [])] as const).map(([id, header]) => ({ id, header, cell: (row: ReportContract) =>
            <div className="space-y-1">{row.amounts.map(entry => <p key={entry.unit}>
              {amount(entry[id as keyof Omit<typeof entry, 'unit'>], entry.unit)}</p>)}</div> })),
        ]} />
      </ErpSection>}
      {view === 'items' && <ErpSection title="اقلام قرارداد">
        <ErpListContent rows={detailRows} rowKey={row => row.id} density="compact" emptyState={empty} columns={[
          { id: 'product', header: 'محصول', cell: row => <>{[row.productCode, row.productName].filter(Boolean).join(' · ') || '—'}
            {row.mineName && <p className="text-sm sds-text-secondary">{row.mineName}</p>}</> },
          { id: 'remaining', header: 'مانده ارسال', cell: row => amount(row.health === 'current' ? row.remaining : null, row.unit) },
          { id: 'contracted', header: 'تعهد', cell: row => amount(row.health === 'current' ? row.contracted : null, row.unit) },
          { id: 'shipped', header: 'ارسال‌شده', cell: row => amount(row.health === 'current' ? row.shipped : null, row.unit) },
          { id: 'reserved', header: 'بارگیری نهایی‌شده، بدون خروج', cell: row => amount(row.health === 'current' ? row.reserved : null, row.unit) },
          { id: 'unallocated', header: 'بدون بارگیری نهایی', cell: row => amount(row.health === 'current' ? row.unallocated : null, row.unit) },
          { id: 'excess', header: 'ارسال مازاد', cell: row => amount(row.health === 'current' ? row.excess : null, row.unit) },
        ]} />
      </ErpSection>}
      {view === 'history' && <ErpSection title="سوابق خروج و اصلاحات">
        <ErpListContent rows={movements} rowKey={event => event.key} density="compact"
          emptyState={<ErpEmptyState title="سابقه خروج یا اصلاح در این بازه ثبت نشده است." />} columns={[
            { id: 'date', header: 'تاریخ و رویداد', cell: event => <>{date(event.date, true)}<p>{event.kind}</p></> },
            { id: 'product', header: 'محصول', cell: event => event.product || '—' },
            { id: 'quantity', header: 'مقدار', cell: event => amount(event.quantity, event.unit) },
            { id: 'driver', header: 'راننده', cell: event => event.driver || '—' },
            { id: 'loading', header: 'بارگیری', cell: event => event.loading || '—' },
            { id: 'waybill', header: 'بارنامه', cell: event => event.waybill || '—' },
          ]} />
      </ErpSection>}
      {!selected && report.totalRows > report.pageSize && <ErpPagination currentPage={report.page}
        totalPages={Math.ceil(report.totalRows / report.pageSize)} totalItems={report.totalRows} itemsPerPage={report.pageSize}
        itemLabel={view === 'contracts' ? 'قرارداد' : 'ردیف'} onPageChange={value => { setPage(value); setReport(undefined); }} />}
    </>}
  </ErpPage></ErpGlassDropdowns>;
}
