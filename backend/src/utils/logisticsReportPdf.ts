import type { LogisticsReport } from '../services/logisticsReport';
import { generatePdfBufferFromHtml } from './pdf';
import { renderReportPdfHeaderTemplate, renderYekanFontFaces } from './printTemplate';

const esc = (input: unknown) => String(input ?? '—').replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
const number = (input: string | null) => input == null ? '—' :
  input.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '').replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
const unit = (value: string) => ({
  squareMeter: 'مترمربع', 'm²': 'مترمربع', 'm2': 'مترمربع', meter: 'متر', m: 'متر',
  ton: 'تن', count: 'عدد', piece: 'عدد', cubicMeter: 'مترمکعب',
}[value] || value || 'ثبت‌نشده');
const date = (value: string) => new Date(value).toLocaleString('fa-IR', { timeZone: 'Asia/Tehran', dateStyle: 'medium' });
const timestamp = (value: string) => new Date(value).toLocaleString('fa-IR', { timeZone: 'Asia/Tehran', dateStyle: 'medium', timeStyle: 'short' });
const statusNames: Record<NonNullable<LogisticsReport['filters']['status']>, string> = {
  remaining: 'دارای مانده', none: 'بدون هیچ ارسال', partial: 'ارسال ناقص', complete: 'ارسال کامل',
  review: 'نیازمند بررسی سابقه ارسال', closed: 'سابقه قراردادهای بسته',
};
const reportTitle = (report: LogisticsReport, detail: boolean) => detail && report.rows[0]
  ? `گزارش لجستیک قرارداد ${report.rows[0].contract.number}` : 'گزارش‌های لجستیک';
const amount = (quantity: string | null, quantityUnit: string) => quantity == null ? '—' : number(quantity) + ' ' + unit(quantityUnit);
const table = (headers: string[], rows: Array<Array<string | number>>) => rows.length ? `<table>
  <thead><tr>${headers.map(cell => `<th>${esc(cell)}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${esc(cell || '—')}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  : '<p>موردی در این محدوده ثبت نشده است.</p>';

export function renderLogisticsReportPdf(report: LogisticsReport, detail: boolean) {
  const contract = detail ? report.rows[0]?.contract : undefined;
  const title = reportTitle(report, detail);
  const filtering = report.filters;
  const search = [filtering.q, filtering.stone, filtering.mine, filtering.product, filtering.contract, filtering.customer, filtering.project,
    filtering.status && statusNames[filtering.status], filtering.unit && unit(filtering.unit)].filter(Boolean).join(' · ');
  const range = filtering.from || filtering.to
    ? `<p>بازه سابقه خروج · ${filtering.from ? esc(date(filtering.from)) : 'ابتدا'} تا ${filtering.to ? esc(date(filtering.to)) : 'امروز'}</p>` : '';
  const summary = (items: LogisticsReport['byProduct'], showProducts: boolean) =>
    table([showProducts ? 'شماره محصول / نوع سنگ' : 'نوع سنگ', 'معدن', 'واحد', 'تعهد', 'ارسال‌شده', 'مانده', 'ارسال مازاد'],
      items.map(item => [showProducts ? [item.productCode, item.stoneName].filter(Boolean).join(' · ') : item.stoneName,
        item.mineName || item.mineCode || '—', unit(item.unit), number(item.contracted), number(item.shipped), number(item.remaining), number(item.excess)]));
  const period = Boolean(filtering.from || filtering.to);
  const items = table(['قرارداد / مشتری / پروژه', 'شماره محصول / سنگ', 'تعهد', 'ارسال‌شده', 'مانده', 'بارگیری نهایی‌شده، بدون خروج',
    'بدون بارگیری نهایی', 'ارسال مازاد', ...(period ? ['خروج در بازه'] : []), 'وضعیت'],
  report.rows.map(row => [[row.contract.number, row.contract.customer, row.contract.project, row.contract.partner].filter(Boolean).join(' · '),
    [row.productCode, row.productName].filter(Boolean).join(' · '), amount(row.health === 'current' ? row.contracted : null, row.unit), amount(row.health === 'current' ? row.shipped : null, row.unit),
    amount(row.health === 'current' ? row.remaining : null, row.unit), amount(row.health === 'current' ? row.reserved : null, row.unit), amount(row.health === 'current' ? row.unallocated : null, row.unit), amount(row.health === 'current' ? row.excess : null, row.unit),
    ...(period ? [amount(row.health === 'current' ? row.periodShipped : null, row.unit)] : []),
    !row.contract.active ? 'سابقه قرارداد بسته' : row.contract.financialPending ? 'در انتظار تأیید مالی' : '']));
  const history = detail ? table(['محصول', 'تاریخ', 'رویداد', 'مقدار', 'راننده', 'بارگیری', 'بارنامه'],
    report.rows.flatMap(row => (row.movements || []).map(event => [[row.productCode, row.productName].filter(Boolean).join(' · '),
      timestamp(event.date), event.kind, amount(event.quantity, row.unit), event.driver, event.loading, event.waybill]))) : '';
  return `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><style>${renderYekanFontFaces()}
  *{box-sizing:border-box}body{font-family:'Yekan Bakh',Tahoma,Arial,sans-serif;font-size:10px;color:#172033;margin:0}
  main{padding:3mm 6mm}header{border-bottom:2px solid #0f766e;padding-bottom:8px}
  h1{font-size:22px;color:#075252;margin:0 0 8px}h2{font-size:15px;color:#075252;margin:17px 0 6px;break-after:avoid}p{margin:4px 0}
  table{width:100%;border-collapse:collapse;table-layout:fixed}td,th{border:1px solid #c9d6d7;padding:5px;text-align:right;vertical-align:top;overflow-wrap:anywhere}
  th{background:#eef7f6;color:#075252}thead{display:table-header-group}tr{break-inside:avoid}
  </style><body><main><header><h1>${esc(title)}</h1><p>زمان تهیه و مبنای مانده جاری · ${esc(timestamp(report.at))}</p>
  ${contract ? `<p>${esc([contract.customer, contract.project, contract.partner].filter(Boolean).join(' · '))}</p>` : ''}
  ${search ? `<p>جست‌وجو و فیلتر · ${esc(search)}</p>` : ''}${range}
  ${report.reviewCount ? `<p>جمع مقادیر تأییدشده</p>` : ''}</header>
  ${detail ? '' : `<h2>خلاصه نوع سنگ</h2>${summary(report.byStone, false)}<h2>خلاصه شماره محصول</h2>${summary(report.byProduct, true)}`}
  <h2>اقلام قرارداد</h2>${items}${detail ? `<h2>سوابق خروج و اصلاحات</h2>${history}` : ''}</main></body></html>`;
}

export const logisticsReportPdfOptions = (report: LogisticsReport, detail: boolean) => {
  const { from, to } = report.filters;
  return {
    htmlContent: renderLogisticsReportPdf(report, detail),
    landscape: true,
    displayHeaderFooter: true,
    headerTemplate: renderReportPdfHeaderTemplate({
      title: reportTitle(report, detail),
      reportRange: from || to ? `خروج‌ها · ${from ? date(from) : 'ابتدا'} تا ${to ? date(to) : 'امروز'}` : 'مانده جاری و سابقه ارسال',
      scopeLabel: detail ? 'یک قرارداد' : `${number(String(report.contractCount))} قرارداد منطبق`,
      generatedAt: timestamp(report.at),
    }),
    footerTemplate: '<span></span>',
    margin: { top: '34mm', right: '5mm', bottom: '8mm', left: '5mm' },
  };
};

export const generateLogisticsReportPdf = (report: LogisticsReport, detail: boolean) =>
  generatePdfBufferFromHtml(logisticsReportPdfOptions(report, detail));
