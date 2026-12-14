import type { SellerLoadingAnalysis } from '../services/sellerLoadingAnalysis';
import { generatePdfBufferFromHtml } from './pdf';
import { renderReportPdfHeaderTemplate, renderYekanFontFaces } from './printTemplate';

const esc = (value: string | number) => String(value).replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const civilDate = (date: string) => new Date(date).toLocaleDateString('fa-IR', { timeZone: 'Asia/Tehran' });
const quantity = (value: string) => value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  .replace('.', '٫').replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
const unit = (value: string) => ({ squareMeter: 'مترمربع', meter: 'متر', count: 'عدد', ton: 'تن', cubicMeter: 'مترمکعب' }[value] || value);
const amountText = (values: SellerLoadingAnalysis['totals']['amounts'], kind: 'loaded' | 'returned' | 'net' | 'corrections') =>
  values.map(row => [quantity(row[kind]), unit(row.unit)].filter(Boolean).join(' ')).join(' · ') || '—';
const row = (cells: Array<string | number>) => '<tr>' + cells.map(cell => '<td>' + esc(cell) + '</td>').join('') + '</tr>';
const table = (labels: string[], rows: string) => '<table><thead><tr>' + labels.map(label => '<th>' + esc(label) + '</th>').join('') +
  '</tr></thead><tbody>' + rows + '</tbody></table>';
const eventLabels: Record<string, string> = { exit: 'خروج واقعی', finalized: 'نهایی‌سازی', return: 'مرجوعی قطعی', correction: 'اصلاح مقدار', review: 'نیازمند بررسی' };

const buyerLabels = { confirmed: 'تأیید خریدار', historical: 'تأیید تاریخی به اعلام مدیریت', returned: 'برگشت خورده' };

export function generateSellerLoadingAnalysisPdf(report: SellerLoadingAnalysis) {
  const title = 'تحلیل بارگیری فروشندگان';
  const exit = report.filters.mode === 'exit';
  const headers = ['بارگیری یکتا', ...(exit ? ['خروج خودرو', 'مقدار خروج', 'تعداد مرجوعی', 'مقدار مرجوعی',
    'اصلاح مقدار', 'ارسال خالص'] : ['مقدار نهایی‌شده']), 'نیازمند بررسی'];
  const metrics = (m: SellerLoadingAnalysis['totals']) => [m.loadingCount, ...(exit ? [m.exitCount] : []),
    amountText(m.amounts, 'loaded'), ...(exit ? [m.returnCount, amountText(m.amounts, 'returned'),
      amountText(m.amounts, 'corrections'), amountText(m.amounts, 'net')] : []), m.reviewCount];
  const dateRange = civilDate(report.filters.from) + ' تا ' + civilDate(report.filters.to);
  const mode = report.filters.mode === 'exit' ? 'خروج ثبت‌شده' :
    report.filters.state === 'cancelled' ? 'بارگیری لغوشده' : 'بارگیری نهایی‌شده';
  const seller = report.options.find(item => item.id === report.filters.seller)?.name;
  const scope = [mode, seller, report.filters.stone, report.filters.product,
    report.filters.source === 'partner' ? 'فروش همکار' : report.filters.source === 'ordinary' ? 'فروش داخلی' : '',
    report.filters.unit && unit(report.filters.unit)].filter(Boolean).join(' · ');
  const content = report.sellers.map(seller => '<h2>' + esc(seller.name) + '</h2>' +
    seller.stones.map(stone => '<h3>' + esc(stone.name) + '</h3>' +
      table(['شماره و نام محصول', ...headers], stone.products.map(product => row([[product.code, product.name].filter(Boolean).join(' · '), ...metrics(product)])).join('')) +
      table(['محصول', 'تاریخ', 'رویداد', 'شماره بارگیری', ...(exit ? ['وضعیت تحویل'] : []), 'مقدار'], stone.products.flatMap(product => product.events.map(event => row([
        product.code || product.name, civilDate(event.date), eventLabels[event.kind], event.loading || '—', ...(exit ? [event.buyerOutcome ? buyerLabels[event.buyerOutcome] : '—'] : []),
        event.kind === 'review' ? '—' : amountText(event.amounts, event.kind === 'correction' ? 'corrections' : event.kind === 'return' ? 'returned' : 'loaded'),
      ]))).join(''))).join('')).join('');
  return generatePdfBufferFromHtml({
    htmlContent: `<!doctype html><html dir="rtl" lang="fa"><meta charset="utf-8"><style>${renderYekanFontFaces()}
      *{box-sizing:border-box}body{font-family:'Yekan Bakh',Tahoma,sans-serif;color:#172033;font-size:10px;margin:0;padding:3mm 6mm}
      h1,h2,h3{color:#075252;break-after:avoid}h1{font-size:22px}h2{font-size:15px}h3{font-size:12px}
      table{border-collapse:collapse;table-layout:fixed;width:100%;margin-bottom:7px}th,td{border:1px solid #d7dee5;padding:4px;text-align:right;overflow-wrap:anywhere}
      th{background:#eef7f6;color:#075252}thead{display:table-header-group}tr{break-inside:avoid}
    </style><body><h1>${title}</h1><p>${esc(dateRange)} · ${esc(scope)}</p>
     ${table(['فروشنده', ...headers], row(['جمع کل', ...metrics(report.totals)]) + report.sellers.map(item => row([item.partner ? item.name + ' · همکار' : item.name, ...metrics(item)])).join(''))}
     ${content}</body></html>`,
    landscape: true, displayHeaderFooter: true, headerTemplate: renderReportPdfHeaderTemplate({
      title, reportRange: dateRange, scopeLabel: mode,
      generatedAt: new Date(report.generatedAt).toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' }),
    }), footerTemplate: '<span></span>', margin: { top: '34mm', right: '5mm', bottom: '8mm', left: '5mm' },
  });
}
