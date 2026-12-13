'use client';

import { useEffect, useState } from 'react';
import { FaFilePdf, FaSearch } from 'react-icons/fa';
import {
  ErpBadge, ErpButton, ErpDisclosure, ErpEmptyState, ErpField, ErpGlassDropdowns, ErpInlineState,
  ErpInput, ErpListContent, ErpLoading, ErpPage, ErpPagination, ErpPersianDateField, ErpSearchableSelect, ErpSection, ErpSegmentedControl,
} from '@/components/erp';
import { logisticsReportsAPI, type Report, type ReportFilters, type ReportRow, type ReportTotal } from '@/features/logistics/logisticsReportsApi';
import { userFacingError } from '@/features/dispatch/userFacingError';
import { downloadBlobResponse } from '@/lib/downloadFile';

const date = (value: string, time = false) => new Date(value).toLocaleString('fa-IR', {
  timeZone: 'Asia/Tehran', dateStyle: 'medium', ...(time ? { timeStyle: 'short' } : {}),
});
const number = (value: string | number) => String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  .replace(/^(-?\d+)/, integer => integer.replace(/\B(?=(\d{3})+(?!\d))/g, '٬'))
  .replace('.', '٫').replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
const unit = (value: string) => ({
  squareMeter: 'مترمربع', 'm²': 'مترمربع', 'm2': 'مترمربع', meter: 'متر', m: 'متر', ton: 'تن', count: 'عدد',
  piece: 'عدد', cubicMeter: 'مترمکعب',
}[value] || value);
const amount = (quantity: string | null, quantityUnit: string) => quantity == null ? '—' :
  [number(quantity), unit(quantityUnit)].filter(Boolean).join(' ');
const searchFields = [
  ['stone', 'نوع سنگ'], ['product', 'شماره محصول'], ['contract', 'شماره قرارداد'], ['customer', 'مشتری یا همکار'], ['project', 'پروژه'],
] as const;
const shipmentStates = [
  ['remaining', 'دارای مانده'], ['none', 'بدون هیچ ارسال'], ['partial', 'ارسال ناقص'], ['complete', 'ارسال کامل'],
  ['review', 'نیازمند بررسی سابقه ارسال'], ['closed', 'سابقه قراردادهای بسته'],
] as const;
const sortFields = [['date', 'تاریخ قرارداد'], ['remaining', 'مقدار مانده'], ['shipped', 'مقدار ارسال‌شده'], ['contract', 'شماره قرارداد']] as const;

export default function LogisticsReportsPage() {
  const [draft, setDraft] = useState<ReportFilters>({});
  const [filters, setFilters] = useState<ReportFilters>({});
  const [page, setPage] = useState(1);
  const [contractKey, setContractKey] = useState<string>();
  const [detailDates, setDetailDates] = useState<ReportFilters>({});
  const [detailDraft, setDetailDraft] = useState<ReportFilters>({});
  const [grouping, setGrouping] = useState<'stone' | 'product'>('stone');
  const [report, setReport] = useState<Report>();
  const [revision, retry] = useState(0);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setPending(true);
    setError('');
    setReport(undefined);
    logisticsReportsAPI.read(contractKey ? detailDates : filters, contractKey ? 1 : page, controller.signal, contractKey)
      .then(response => { if (!controller.signal.aborted) setReport(response.data.data); })
      .catch(error => { if (!controller.signal.aborted) setError(userFacingError(error, 'دریافت گزارش لجستیک ناموفق بود.')); })
      .finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [contractKey, detailDates, filters, page, revision]);

  const update = (key: keyof ReportFilters, value: string) => setDraft(current => ({ ...current, [key]: value }));
  const apply = (next: ReportFilters) => { setDraft(next); setFilters({ ...next }); setPage(1); setReport(undefined); };
  const openContract = (key: string) => {
    setReport(undefined);
    setExportError('');
    const dates = { from: filters.from, to: filters.to };
    setDetailDates(dates);
    setDetailDraft(dates);
    setContractKey(key);
  };
  const closeContract = () => { setReport(undefined); setExportError(''); setContractKey(undefined); };
  const exportPdf = async () => {
    setExporting(true);
    setExportError('');
    try {
      const response = await logisticsReportsAPI.pdf(contractKey ? detailDates : filters, contractKey);
      downloadBlobResponse(response, contractKey ? 'logistics-contract.pdf' : 'logistics-report.pdf');
    } catch (error) {
      setExportError(userFacingError(error, 'دریافت PDF ناموفق بود. دوباره تلاش کنید.'));
    } finally { setExporting(false); }
  };

  const totalColumns = [
    { id: 'stone', header: grouping === 'stone' ? 'نوع سنگ' : 'شماره محصول', cell: (row: ReportTotal) => {
      const label = grouping === 'stone' ? row.stoneName : row.productCode || row.productName;
      if (grouping === 'product' && !row.productCode) return label || '—';
      return label ? <ErpButton label={label} variant="ghost" onClick={() => {
        if (grouping === 'stone') {
          apply({ ...filters, stone: row.stoneCode || row.stoneName, product: '', unit: row.unit });
          setGrouping('product');
        } else {
          apply({ ...filters, product: row.productCode, stone: row.stoneCode || row.stoneName, unit: row.unit });
        }
      }} /> : '—';
    } },
    { id: 'committed', header: 'تعهد', cell: (row: ReportTotal) => amount(row.contracted, row.unit) },
    { id: 'shipped', header: 'ارسال‌شده', cell: (row: ReportTotal) => amount(row.shipped, row.unit) },
    { id: 'remaining', header: 'مانده', cell: (row: ReportTotal) => amount(row.remaining, row.unit) },
    { id: 'excess', header: 'ارسال مازاد', cell: (row: ReportTotal) => amount(row.excess, row.unit) },
    { id: 'review', header: 'نیازمند بررسی', cell: (row: ReportTotal) => number(row.reviewCount) },
  ];
  const dates = contractKey ? detailDraft : draft;
  const hasPeriod = Boolean((contractKey ? detailDates : filters).from || (contractKey ? detailDates : filters).to);
  const invalidDateRange = Boolean(dates.from && dates.to && dates.from > dates.to);
  const head = contractKey ? report?.rows[0]?.contract : undefined;
  const rowColumns = [
    ...(!contractKey ? [{ id: 'contract', header: 'قرارداد', cell: (row: ReportRow) => <>
      <ErpButton label={row.contract.number} variant="ghost" onClick={() => openContract(row.contract.key)} />
      <p className="font-bold">{row.contract.customer}</p>
      <p className="text-sm sds-text-secondary">{[row.contract.project, row.contract.partner].filter(Boolean).join(' · ')}</p>
      <p className="text-xs sds-text-secondary">{date(row.contract.date)}</p>
    </> }] : []),
    { id: 'product', header: 'محصول', cell: (row: ReportRow) => <>
      <p className="font-bold">{[row.productCode, row.productName].filter(Boolean).join(' · ') || '—'}</p>
      <p className="text-sm sds-text-secondary">{row.stoneName}</p>
    </> },
    { id: 'committed', header: 'تعهد', cell: (row: ReportRow) => amount(row.contracted, row.unit) },
    { id: 'shipped', header: 'ارسال‌شده', cell: (row: ReportRow) => amount(row.shipped, row.unit) },
    { id: 'remaining', header: 'مانده', cell: (row: ReportRow) => <>
      <p className="font-bold">{amount(row.remaining, row.unit)}</p>
      {row.reserved !== null && <p className="text-xs sds-text-secondary">بارگیری نهایی‌شده، بدون خروج · {amount(row.reserved, row.unit)}</p>}
      {row.unallocated !== null && <p className="text-xs sds-text-secondary">بدون بارگیری نهایی · {amount(row.unallocated, row.unit)}</p>}
      {row.excess !== null && Number(row.excess) > 0 && <p className="text-xs">ارسال مازاد · {amount(row.excess, row.unit)}</p>}
    </> },
    ...(hasPeriod ? [{ id: 'period', header: 'خروج در بازه', cell: (row: ReportRow) => amount(row.periodShipped, row.unit) }] : []),
    { id: 'state', header: 'وضعیت', cell: (row: ReportRow) => <div className="flex flex-wrap gap-1">
      {row.health === 'review' && <ErpBadge tone="warning">نیازمند بررسی سابقه ارسال</ErpBadge>}
      {row.health === 'review' && row.verifiedAt && <span className="text-xs sds-text-secondary">آخرین بررسی · {date(row.verifiedAt)}</span>}
      {row.contract.financialPending && <ErpBadge tone="warning">در انتظار تأیید مالی</ErpBadge>}
      {!row.contract.active && <ErpBadge tone="neutral">سابقه قرارداد بسته</ErpBadge>}
    </div> },
  ];
  const movements = (contractKey ? report?.rows ?? [] : []).flatMap(row => (row.movements || []).map(event => ({
    ...event, key: row.id + event.id, unit: row.unit, product: [row.productCode, row.productName].filter(Boolean).join(' · '),
  }))).sort((a, b) => b.date.localeCompare(a.date));
  type Move = typeof movements[number];
  const dateFields = <div className="grid gap-3 sm:grid-cols-2">
    {([['from', 'خروج از تاریخ'], ['to', 'خروج تا تاریخ']] as const).map(([field, label]) => <ErpPersianDateField key={field} label={label} value={dates[field] ?? ""} onChange={value => {
        if (contractKey) setDetailDraft(current => ({ ...current, [field]: value }));
        else update(field, value);
      }} valueFormat="iso-date" clearable />)}
  </div>;

  return <ErpGlassDropdowns><ErpPage appearance="glass" title={head ? 'گزارش قرارداد ' + head.number : 'گزارش‌های لجستیک'}
    backHref="/dashboard/logistics"
    description={head ? [head.customer, head.project, head.partner].filter(Boolean).join(' · ') : undefined}
    actions={report ? [{ label: contractKey ? 'PDF قرارداد' : 'PDF گزارش', icon: FaFilePdf,
      onClick: exportPdf, disabled: exporting || invalidDateRange }] : []}
    secondaryActions={contractKey ? [{ label: 'بازگشت به گزارش‌ها', onClick: closeContract }] : []}>
    {exportError && <ErpInlineState kind="error" title={exportError} />}
    {!contractKey ? <ErpSection title="جست‌وجو و فیلتر">
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (!invalidDateRange) apply({ ...draft }); }}>
        <ErpField label="جست‌وجو"><ErpInput value={draft.q || ''} maxLength={200} onChange={event => update('q', event.target.value)}
          placeholder="نوع سنگ، محصول، قرارداد، مشتری یا پروژه" /></ErpField>
        <ErpDisclosure title="فیلترهای بیشتر" density="compact">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {searchFields.map(([field, label]) => <ErpField key={field} label={label}>
              <ErpInput value={draft[field] || ''} maxLength={200} onChange={event => setDraft(current => ({
                ...current, [field]: event.target.value, ...(field === 'stone' || field === 'product' ? { unit: undefined } : {}),
              }))} />
            </ErpField>)}
            <ErpField label="وضعیت ارسال"><ErpSearchableSelect aria-label="وضعیت ارسال" searchable={false} value={draft.status || ''} onChange={event => update('status', event.target.value)}>
              <option value="">همه وضعیت‌ها</option>{shipmentStates.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </ErpSearchableSelect></ErpField>
            <ErpField label="مرتب‌سازی"><ErpSearchableSelect aria-label="مرتب‌سازی" searchable={false} value={draft.sort || 'date'} onChange={event => update('sort', event.target.value)}>
              {sortFields.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </ErpSearchableSelect></ErpField>
            <ErpField label="جهت مرتب‌سازی"><ErpSearchableSelect aria-label="جهت مرتب‌سازی" searchable={false} value={draft.direction || 'desc'} onChange={event => update('direction', event.target.value)}>
              <option value="desc">نزولی</option><option value="asc">صعودی</option>
            </ErpSearchableSelect></ErpField>
          </div>
          <div className="mt-4">{dateFields}</div>
        </ErpDisclosure>
        {invalidDateRange && <ErpInlineState kind="error" title="تاریخ شروع باید قبل از تاریخ پایان یا برابر آن باشد." />}
        <div className="flex flex-wrap gap-2">
          <ErpButton type="submit" label="اعمال فیلتر" icon={FaSearch} disabled={invalidDateRange} />
          <ErpButton type="button" label="پاک کردن فیلترها" variant="ghost" onClick={() => apply({})} />
          {filters.unit && <ErpButton type="button" label={`حذف فیلتر واحد ${unit(filters.unit)}`}
            variant="soft" onClick={() => apply({ ...filters, unit: undefined })} />}
        </div>
      </form>
    </ErpSection> : <ErpSection title="بازه تاریخ خروج">
      <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        if (!invalidDateRange) setDetailDates({ ...detailDraft });
      }}>
        {dateFields}
        <ErpButton label="اعمال بازه" type="submit" disabled={invalidDateRange} />
      </form>
      {invalidDateRange && <ErpInlineState kind="error" title="تاریخ شروع باید قبل از تاریخ پایان یا برابر آن باشد." />}
    </ErpSection>}
    {error && <ErpInlineState kind="error" title={error} action={{ label: 'تلاش دوباره', onClick: () => retry(value => value + 1) }} />}
    {pending && <ErpLoading />}
    {report && <>
      {report.reviewCount > 0 && <ErpInlineState kind="stale"
        title={`جمع‌ها بر اساس اقلام قطعی‌اند. ${number(report.reviewCount)} قلم نیازمند بررسی سابقه ارسال است.`} />}
      {!contractKey && <ErpSection title="خلاصه تعهدها" description={`مانده جاری تا ${date(report.at, true)}`}>
        <ErpSegmentedControl value={grouping} onChange={setGrouping} options={[
          { value: 'stone', label: 'نوع سنگ' }, { value: 'product', label: 'شماره محصول' },
        ]} />
        <ErpListContent rows={grouping === 'stone' ? report.byStone : report.byProduct} rowKey={row => row.key} columns={totalColumns}
          density="compact" emptyState={<ErpEmptyState title="تعهدی در این محدوده ثبت نشده است." />} />
      </ErpSection>}
      <ErpSection title={contractKey ? 'اقلام قرارداد' : 'اقلام قراردادها'}
        description={contractKey ? `مانده جاری تا ${date(report.at, true)}` : `${number(report.contractCount)} قرارداد · ${number(report.totalRows)} قلم`}>
        {hasPeriod && <p className="mb-3 text-sm sds-text-secondary">بازه تاریخ برای سابقه خروج است. تعهد و مانده برای روز گزارش نمایش داده می‌شوند.</p>}
        <ErpListContent rows={report.rows} rowKey={row => row.id} columns={rowColumns} density="compact"
          emptyState={<ErpEmptyState title="قلم منطبق پیدا نشد." />} />
        {!contractKey && report.totalRows > report.pageSize && <ErpPagination currentPage={report.page}
          totalPages={Math.ceil(report.totalRows / report.pageSize)} totalItems={report.totalRows} itemsPerPage={report.pageSize}
          itemLabel="قلم" onPageChange={setPage} />}
      </ErpSection>
      {contractKey && <ErpSection title="سوابق خروج و اصلاحات">
        <ErpListContent rows={movements} rowKey={event => event.key} density="compact" columns={[
          { id: 'date', header: 'تاریخ و رویداد', cell: (event: Move) => <>{date(event.date, true)}<p>{event.kind}</p></> },
          { id: 'product', header: 'محصول', cell: (event: Move) => event.product || '—' },
          { id: 'quantity', header: 'مقدار', cell: (event: Move) => amount(event.quantity, event.unit) },
          { id: 'driver', header: 'راننده', cell: (event: Move) => event.driver || '—' },
          { id: 'loading', header: 'بارگیری', cell: (event: Move) => event.loading || '—' },
          { id: 'waybill', header: 'بارنامه', cell: (event: Move) => event.waybill || '—' },
        ]} emptyState={<ErpEmptyState title="سابقه خروج یا اصلاح در این بازه ثبت نشده است." />} />
      </ErpSection>}
    </>}
  </ErpPage></ErpGlassDropdowns>;
}
